// Your own folders (Texturelabs downloads, packs, anything) as a searchable site.
// Files are found by file and folder names. Nothing is copied: Add to timeline and drag use
// the file where it is. The library folder itself is skipped (that's the Library tab).
const fs = require('fs');
const { writeFileAtomic } = require('../jsonfile');
const path = require('path');
const crypto = require('crypto');
const { assetKey } = require('./common');
const { discOfFolder, dividersOf } = require('../groupnames');
const { videoIdFromName } = require('../ytdlp');
const { tagKey } = require('../tagnames');
const { countsOf } = require('../libraryview');
const { pool } = require('../selection');

const NAME = 'folders';
const KINDS = ['video', 'image', 'audio', 'music', 'texture', 'illustration', 'gif']; // your sounds show under Sound and Music
const EXT_KIND = {
    video: /\.(mp4|mov|m4v|mkv|webm|avi|mxf)$/i,
    image: /\.(jpe?g|png|tiff?|webp|bmp|exr|psd)$/i,
    audio: /\.(wav|mp3|flac|aiff?|m4a|ogg|opus)$/i,
};
const MAX_FILES = 200000;
const SKIP_DIRS = new Set(['node_modules', '__pycache__', 'AppData', '$RECYCLE.BIN', 'System Volume Information']);
const STALE_MS = 10 * 60 * 1000;
const STAT_LIMIT = 24; // in-flight fs.stat calls: thousands in parallel stall a network drive

// Development diagnostics (main.js points this at the dev log): one line per index read/write,
// so a slow Library open shows which stage paid for it. Silent when nothing is listening.
let tracer = null;
// A folder added inside another added folder is walked once, from itself: its files take its own
// type (the nearest folder wins) instead of the parent's, and are not listed twice.
const rootSet = folders => new Set(folders.map(normPath));

function setTrace(fn) { tracer = fn || null; }
function trace(event, data) { if (tracer) { try { tracer(event, data); } catch { /* diagnostics never change behavior */ } } }

// Stat a list of file facts with a bounded number of in-flight stats. Each file's mtime is set in
// place (0 on failure), exactly as the previous Promise.all did, so the results and the newest-first
// sort below are unchanged.
async function statFiles(files) {
    let next = 0;
    const run = async () => {
        while (next < files.length) {
            const f = files[next++];
            try { f.mtime = (await fs.promises.stat(f.path)).mtimeMs; } catch { f.mtime = 0; }
        }
    };
    await Promise.all(Array.from({ length: Math.min(STAT_LIMIT, files.length) }, run));
}

function kindOf(name) {
    for (const [k, re] of Object.entries(EXT_KIND)) if (re.test(name)) return k;
    return null;
}

function words(s) {
    return String(s).toLowerCase().replace(/[_\-.[\]()]+/g, ' ');
}

// "Do not include" list (Settings → Library): an entry with a slash is a folder path (it and everything
// below it is skipped), one without is a folder name or pattern (* and ?) matched anywhere, ignoring case.
const normPath = p => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
function makeExcluder(list) {
    const paths = [], names = [];
    for (const raw of list || []) {
        const e = String(raw || '').trim();
        if (!e) continue;
        if (/[\\/]/.test(e)) paths.push(normPath(e));
        else names.push(new RegExp('^' + e.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i'));
    }
    if (!paths.length && !names.length) return () => false;
    return (dir, name) => {
        if (names.some(r => r.test(name))) return true;
        const d = normPath(dir);
        return paths.some(p => d === p || d.startsWith(p + path.sep));
    };
}

// Folder-level helpers for the per-directory cache: the readdir entry list is the
// directory stamp; dotfiles and OS noise never take part in it.
const entfilter = entries => entries.filter(e => !e.name.startsWith('.') && !SKIP_DIRS.has(e.name));
const readEntrySig = entries => entries.map(e => (e.isDirectory() ? 'd' : 'f') + ':' + e.name).join('|');

// opts: maxDepth (folders below the start folder), withTimes (newest-first sorting needs a
// stat per file), keep(name) (only index matching files, e.g. names with a YouTube ID).
// Facts are cached per directory: on a dirty flag or staleness the index revalidates with one
// readdir per directory and only re-reads files of directories that changed.
class FolderIndex {
    // name: tells the indexes apart in traces. warmAcrossLists: revalidate the cached directories
    // also when the folder list changed (links are added one at a time).
    constructor({ maxDepth = Infinity, withTimes = true, keep = null, cacheFile = null, name = '', warmAcrossLists = false } = {}) {
        this.name = name;
        this.warmAcrossLists = warmAcrossLists;
        this.maxDepth = maxDepth;
        this.withTimes = withTimes;
        this.keep = keep;
        this.cacheFile = cacheFile; // where the directory facts are kept between launches (opt-in)
        this.loaded = false;
        this.sig = '';
        this.files = [];
        this.at = 0;
        this.scanning = null;
        this.watchers = [];
        this.dirty = false;
        this.dirs = new Map(); // dir path -> { root, top, sig, files: [{ path, rel, root, top, name, kind, mtime? }] }
        this.capped = false; // a walk stopped at MAX_FILES: rebuild fully next time
    }

    // Where to keep the directory facts between launches (main.js points this at userData).
    setCacheFile(file) { this.cacheFile = file || null; }

    trace(event, data) { trace(event, { index: this.name, ...data }); }

    // folders: absolute paths; skip: folder to leave out (the library).
    async get(folders, skip, exclude = []) {
        const sig = JSON.stringify([folders, skip, exclude]);
        if (!this.sig && this.dirs.size === 0) this.load(sig);
        const fresh = sig === this.sig && !this.dirty && Date.now() - this.at < STALE_MS;
        if (fresh) { this.trace('index.fresh', { files: this.files.length, dirs: this.dirs.size }); return this.files; }
        // A scan for another folder list cannot answer this call: scan again once it is done.
        if (this.scanning && this.scanSig !== sig) { await this.scanning.catch(() => {}); return this.get(folders, skip, exclude); }
        if (!this.scanning) {
            // Same folder list and cached directory facts: revalidate per directory, not from zero.
            const warm = (sig === this.sig || this.warmAcrossLists) && !this.capped && this.dirs.size > 0;
            this.trace('index.get', { warm, dirty: this.dirty, stale: Date.now() - this.at >= STALE_MS, sigMatch: sig === this.sig, dirs: this.dirs.size, files: this.files.length });
            const started = Date.now();
            const before = this.files;
            this.dirty = false; // a watcher event during the scan marks the next get for a rescan
            this.scanSig = sig;
            this.scanning = (warm ? this.revalidate(folders, skip, exclude) : this.scan(folders, skip, exclude)).then(files => {
                const unchanged = files === before;
                this.files = files; this.sig = sig; this.at = Date.now();
                this.watch(folders);
                if (!unchanged) this.save(); else this.trace('index.save', { skipped: true });
                this.trace('index.done', { mode: warm ? 'revalidate' : 'scan', files: files.length, dirs: this.dirs.size, unchanged, ms: Date.now() - started });
                return files;
            }).finally(() => { this.scanning = null; });
        }
        return this.scanning;
    }

    // All files of the cached directory facts, newest first (like a scan with dates).
    flatten() {
        const out = [];
        for (const cache of this.dirs.values()) for (const f of cache.files) out.push(f);
        if (this.withTimes) out.sort((a, b) => b.mtime - a.mtime);
        return out;
    }

    // Read the directory facts of a previous launch when they belong to this folder list: the
    // ordinary get() then revalidates per directory instead of walking everything again.
    load(sig) {
        if (!this.cacheFile || this.loaded) return;
        this.loaded = true;
        const started = Date.now();
        let data;
        try { data = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')); } catch { this.trace('index.load', { ok: false, reason: 'missing', ms: Date.now() - started }); return; } // no cache yet
        if (!data || (data.sig !== sig && !this.warmAcrossLists) || !Array.isArray(data.dirs)) { this.trace('index.load', { ok: false, reason: 'other-folder-list', ms: Date.now() - started }); return; } // another folder list: scan
        const dirs = new Map();
        for (const entry of data.dirs) {
            const [dir, cache] = Array.isArray(entry) ? entry : [];
            if (typeof dir !== 'string' || !cache || !Array.isArray(cache.files)) continue;
            dirs.set(dir, { root: cache.root, top: cache.top, sig: cache.sig, files: cache.files });
        }
        if (!dirs.size) { this.trace('index.load', { ok: false, reason: 'empty', ms: Date.now() - started }); return; }
        this.dirs = dirs;
        this.files = this.flatten();
        this.sig = data.sig;
        this.trace('index.load', { ok: true, files: this.files.length, dirs: dirs.size, ms: Date.now() - started });
    }

    // Writes are debounced 2 s (a watched folder can dirty the index often) and flush() forces one.
    save() {
        if (!this.cacheFile || this.capped) return; // a capped walk is rebuilt fully next time
        this.saveDirty = true;
        if (this.saveTimer) return;
        this.saveTimer = setTimeout(() => { this.saveTimer = null; this.writeNow(); }, 2000);
        this.saveTimer.unref?.();
    }

    flush() {
        clearTimeout(this.saveTimer); this.saveTimer = null;
        if (this.saveDirty) this.writeNow();
    }

    // Write the directory facts atomically (temp file + rename), like the preview cache.
    writeNow() {
        this.saveDirty = false;
        if (!this.cacheFile || this.capped) return;
        const started = Date.now();
        try {
            const dirs = [...this.dirs].map(([dir, c]) => [dir, { root: c.root, top: c.top, sig: c.sig, files: c.files }]);
            fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
            const text = JSON.stringify({ sig: this.sig, dirs });
            writeFileAtomic(this.cacheFile, text);
            this.trace('index.save', { bytes: Buffer.byteLength(text), files: this.files.length, dirs: dirs.length, ms: Date.now() - started });
        } catch { /* a cache that cannot be written only costs the next cold scan */ }
    }

    async scan(folders, skip, exclude = []) {
        const roots = rootSet(folders);
        const isExcluded = makeExcluder(exclude);
        const skipNorm = skip ? path.resolve(skip).toLowerCase() : null;
        this.capped = false;
        const dirs = new Map();
        const out = [];
        const started = Date.now();
        let readdirs = 0;
        const full = () => out.length >= MAX_FILES;
        const walk = async (dir, root, top, depth = 0) => {
            if (full()) { this.capped = true; return; }
            if (depth > this.maxDepth) return;
            if (skipNorm && path.resolve(dir).toLowerCase() === skipNorm) return;
            if (depth > 0 && isExcluded(dir, path.basename(dir))) return;
            let entries;
            try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
            readdirs += 1;
            const live = entfilter(entries);
            const cache = { root, top, sig: readEntrySig(live), files: [] };
            for (const e of live) {
                if (!e.isFile()) continue;
                const kind = kindOf(e.name);
                if (!kind || (this.keep && !this.keep(e.name))) continue;
                if (full()) { this.capped = true; break; }
                cache.files.push({ path: path.join(dir, e.name), rel: path.relative(root, path.join(dir, e.name)), root, top, kind, name: e.name });
            }
            dirs.set(dir, cache);
            for (const f of cache.files) out.push(f);
            for (const e of live) {
                if (full()) { this.capped = true; break; }
                if (e.isDirectory() && !roots.has(normPath(path.join(dir, e.name)))) await walk(path.join(dir, e.name), root, top, depth + 1);
            }
        };
        for (const f of folders) await walk(f, path.dirname(f), f);
        this.dirs = dirs;
        if (!this.withTimes) { this.trace('index.scan', { files: out.length, dirs: dirs.size, readdirs, ms: Date.now() - started }); return out; }
        // Newest first for an empty search.
        await statFiles(out);
        out.sort((a, b) => b.mtime - a.mtime);
        this.trace('index.scan', { files: out.length, dirs: dirs.size, readdirs, stats: out.length, capped: this.capped, ms: Date.now() - started });
        return out;
    }

    // A dirty flag or staleness: one readdir per directory, cached file facts reused for
    // directories whose entries did not change, only changed directories re-read their files.
    async revalidate(folders, skip, exclude = []) {
        const roots = rootSet(folders);
        const isExcluded = makeExcluder(exclude);
        const skipNorm = skip ? path.resolve(skip).toLowerCase() : null;
        const next = new Map();
        const out = [];
        let changed = false;
        let changedDirs = 0, stats = 0, readdirs = 0;
        const started = Date.now();
        const full = () => out.length >= MAX_FILES;
        // The folders known from last time are listed several at a time; the walk below still decides everything, in order.
        const ahead = new Map(), list = dir => fs.promises.readdir(dir, { withFileTypes: true }).then(entries => ({ entries }), error => ({ error }));
        const names = this.dirs.keys();
        const pump = () => { const n = names.next(); if (n.done) return; const p = list(n.value); ahead.set(n.value, p); p.then(pump); };
        for (let i = 0; i < 16; i++) pump();
        const walk = async (dir, root, top, depth = 0) => {
            if (full()) { this.capped = true; return; }
            if (depth > this.maxDepth) return;
            if (skipNorm && path.resolve(dir).toLowerCase() === skipNorm) return;
            if (depth > 0 && isExcluded(dir, path.basename(dir))) return;
            let entries;
            try { const r = await (ahead.get(dir) || list(dir)); ahead.delete(dir); if (r.error) throw r.error; entries = r.entries; } catch (err) {
                // An unplugged drive or a briefly busy folder: keep its cached facts (and its subfolders') and do not
                // persist a smaller cache. A subfolder that is not found was really deleted.
                if (depth === 0 || (err.code !== 'ENOENT' && err.code !== 'ENOTDIR')) {
                    const base = normPath(dir), owner = normPath(top);
                    for (const [d, c] of this.dirs) {
                        const at = normPath(d);
                        if (normPath(c.top) !== owner || (at !== base && !at.startsWith(base + path.sep))) continue;
                        next.set(d, c);
                        for (const f of c.files) out.push(f);
                    }
                }
                return;
            }
            readdirs += 1;
            const live = entfilter(entries);
            const sig = readEntrySig(live);
            const cached = next.get(dir) || this.dirs.get(dir);
            // Same entries and same vantage point (root/top come with a nested folder): reuse facts.
            if (cached && cached.sig === sig && cached.root === root && cached.top === top) {
                next.set(dir, cached);
                for (const f of cached.files) out.push(f);
            } else {
                changed = true;
                changedDirs += 1;
                const cache = { root, top, sig, files: [] };
                for (const e of live) {
                    if (!e.isFile()) continue;
                    const kind = kindOf(e.name);
                    if (!kind || (this.keep && !this.keep(e.name))) continue;
                    if (full()) { this.capped = true; break; }
                    cache.files.push({ path: path.join(dir, e.name), rel: path.relative(root, path.join(dir, e.name)), root, top, kind, name: e.name });
                }
                if (this.withTimes) { await statFiles(cache.files); stats += cache.files.length; }
                next.set(dir, cache);
                for (const f of cache.files) out.push(f);
            }
            for (const e of live) {
                if (full()) { this.capped = true; break; }
                if (e.isDirectory() && !roots.has(normPath(path.join(dir, e.name)))) await walk(path.join(dir, e.name), root, top, depth + 1);
            }
        };
        for (const f of folders) await walk(f, path.dirname(f), f);
        // Unchanged everywhere: hand back the previous array (identity kept for group caches).
        const unchanged = !changed && !this.capped && next.size === this.dirs.size;
        this.dirs = next;
        this.trace('index.revalidate', { files: out.length, dirs: next.size, readdirs, changedDirs, stats, unchanged, capped: this.capped, ms: Date.now() - started });
        if (unchanged) return this.files;
        if (this.withTimes) out.sort((a, b) => b.mtime - a.mtime);
        return out;
    }

    // A change anywhere in a folder marks the index for a rescan on the next search.
    watch(folders) {
        for (const w of this.watchers) w.close();
        this.watchers = [];
        for (const f of folders) {
            try {
                // A deleted or unplugged folder floods events until its watcher is closed; the next rescan watches it again.
                const w = fs.watch(f, { recursive: true }, () => { this.dirty = true; if (!fs.existsSync(f)) w.close(); });
                w.on('error', () => { this.dirty = true; w.close(); });
                w.unref(); // never keep the app (or the tests) running just for this
                this.watchers.push(w);
            } catch { /* folder gone or not watchable; the timed rescan still covers it */ }
        }
    }
}

let index = new FolderIndex({ name: 'own' });
// Linked folders (dropped from File Explorer) have their own index: linking never rescans Your folders.
const linkIndex = new FolderIndex({ name: 'links', warmAcrossLists: true });
function __setIndex(i) { index = i; } // tests only

// Point the shared "your folders" index at its cache file (main.js: userData). Left unset in
// tests and for the youtube index, which then never persists.
function setCacheFile(file) {
    index.setCacheFile(file);
    linkIndex.setCacheFile(file ? path.join(path.dirname(file), 'link-index.json') : null);
}

// Music tags of a file if they were read before: set by main.js (localMedia.cachedTags). The
// background reader below fills them in for loose tracks of Music folders.
let tagsReader = null;
function setTagsReader(fn) { tagsReader = fn; grouped.sourceFiles = null; }

// The "YouTube" folder the panel creates inside its save folders is the Library's business, not
// "your folders": it stays out of this tab (a folder you chose yourself is never hidden).
const visibleMemo = new WeakMap();
// Copies the panel made from a file (normalized WAV, Resolve-ready copy, "Convert to"): the original is listed, not these.
const MADE_COPY = /(_norm-[^\\/]*\.wav|_resolve\.\w+|_converted(?:_\w+)?\.\w+)$/i;
function visible(files) {
    if (!visibleMemo.has(files)) {
        visibleMemo.set(files, files.filter(f => !MADE_COPY.test(f.path) && !path.relative(f.top, path.dirname(f.path)).split(/[\\/]/).some(seg => seg.toLowerCase() === 'youtube')));
    }
    return visibleMemo.get(files);
}

// What a folder holds (Settings → Your folders): everything in it is that type.
const TYPES = ['auto', 'sound', 'music', 'video', 'image', 'texture', 'illustration', 'gif'];
const TYPE_KIND = { sound: 'audio', music: 'audio', video: 'video', image: 'image', texture: 'image', illustration: 'image', gif: 'video' };
const CATEGORY = { sound: 'sfx', music: 'music', texture: 'texture', illustration: 'illustration', gif: 'gif' };

function typeFor(settings) {
    const types = settings.get('folderTypes') || {};
    return f => (TYPES.includes(types[f.top]) ? types[f.top] : 'auto');
}

// Whether a file's own kind fits its nearest registered root, including roots set to Auto.
// The same rule hides files in browse and in `allFiles`, so both agree (chunk 198).
function typeAllows(settings) {
    const types = settings.get('folderTypes') || {};
    const roots = [...(settings.get('localFolders') || []), ...(settings.get('linkedPaths') || [])].filter(Boolean)
        .map(r => [path.resolve(r), TYPE_KIND[types[r]]]).sort((a, b) => b[0].length - a[0].length);
    return f => {
        const hit = roots.find(([r]) => { const rel = path.relative(r, f.path || ''); return !!f.path && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel); });
        return !hit?.[1] || hit[1] === f.kind;
    };
}

const idOf = s => crypto.createHash('sha1').update(String(s).toLowerCase()).digest('hex').slice(0, 16);

let freesoundFromName; // looked up once, on first use: freesound.js needs this file
// A file that yt-dlp downloaded from YouTube (the video ID is in its name) knows its original page.
function sourcePage(f) {
    if (f.kind === 'image') return '';
    const id = videoIdFromName(f.name);
    if (id) return `https://www.youtube.com/watch?v=${id}`;
    if (f.kind !== 'audio') return '';
    freesoundFromName ||= require('./freesound').freesoundFromName;
    const snd = freesoundFromName(f.name);
    return snd ? `https://freesound.org/s/${snd.id}/` : '';
}

function asset(f, type = 'auto') {
    if (f.asset) return { ...f.asset };
    const id = idOf(f.path);
    const title = f.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ');
    const meta = f.kind === 'audio' && tagsReader ? tagsReader(f.path) : null;
    return {
        ...(meta && meta.genre ? { genre: meta.genre } : {}),
        ...(meta && meta.album ? { album: meta.album } : {}),
        ...(meta && meta.disc ? { disc: meta.disc } : {}),
        ...(meta && meta.track ? { track: meta.track } : {}),
        ...(meta && (meta.date || meta.year) ? { year: String(meta.date || meta.year).slice(0, 4) } : {}),
        key: assetKey(NAME, f.kind, id), source: NAME, id, kind: f.kind,
        ...(f.kind === 'audio' && CATEGORY[type] ? { category: CATEGORY[type] } : {}),
        ...(type === 'texture' ? { texture: true } : type === 'illustration' ? { illustration: true } : type === 'gif' ? { gif: true } : {}),
        title, tags: words(path.dirname(f.rel)), author: (meta && (meta.artist || meta.album_artist)) || path.basename(path.dirname(f.path)), authorUrl: '', pageUrl: sourcePage(f),
        thumb: '', localThumb: null, localFile: f.path, localQuality: 'original', // thumbnails are made small in the background
        preview: '', previewLarge: '', duration: 0, width: 0, height: 0,
        license: 'Your file', licenseUrl: '', credit: false, nc: false,
        variants: [],
    };
}

// An album, series or season as a card that opens like a playlist.
const UNIT = { album: 'track', series: 'season', season: 'video', pack: 'sound', franchise: 'album' };
const franchiseOf = g => { const s = g.type === 'season' && g.series ? g.series : g; return { franchise: !!s.franchise, tag: s.tag || '', music: s.music || 0 }; };
const countOf = g => (g.type === 'collection' ? g.children.length : g.type === 'series' ? g.seasons.length : g.type === 'franchise' ? g.albums.length : g.files.length);
// Just what counting and the filters read, so page 1 can total the whole list without building every card.
// shortcut: an exclude word that only matches an embedded artist tag still counts the file, until counts need it.
const groupStub = g => ({ kind: g.kind, title: g.title, tags: words(path.relative(path.dirname(g.top), g.dir)), author: g.artist || '',
    ...(g.type === 'album' || g.type === 'franchise' ? { category: 'music' } : g.type === 'pack' ? { category: 'sfx' } : {}),
    playlist: { count: countOf(g), folder: g.type }, group: { ...franchiseOf(g), ...(g.stable ? { role: g.role } : {}), ...(g.hidden ? { hidden: true } : {}) } });
const fileStub = f => (f.asset ? { ...f.asset, path: f.path } : { path: f.path, kind: f.kind, title: f.name, tags: words(path.dirname(f.rel)), author: path.basename(path.dirname(f.path)) });
function groupAsset(g) {
    const id = g.id || `g${idOf(`${g.type}|${g.dir}${g.virtual ? `|${g.type === 'season' ? `${g.series.title}|` : ''}${g.title}` : ''}`)}`;
    const count = countOf(g);
    return {
        key: assetKey(NAME, g.kind, id), source: NAME, id, kind: g.kind,
        ...(g.type === 'album' || g.type === 'franchise' ? { category: 'music' } : g.type === 'pack' ? { category: 'sfx' } : {}),
        title: g.type === 'season' ? `${g.series.title} · ${g.title}` : g.title,
        tags: words(path.relative(path.dirname(g.top), g.dir)),
        ...(g.stable ? { division: g.division, revision: g.revision, sectionId: g.sectionId || null } : {}),
        author: g.type === 'album' ? g.artist : g.type === 'series' ? `${g.files.length} videos` : g.type === 'franchise' ? `${g.files.length} tracks` : '',
        authorUrl: '', pageUrl: '', thumb: '', localThumb: null, preview: '', previewLarge: '',
        duration: 0, width: 0, height: 0, license: 'Your file', licenseUrl: '', credit: false, nc: false, variants: [],
        playlist: { count, unit: UNIT[g.type] || (g.type === 'collection' ? 'group' : 'file'), folder: g.type, ...(g.type === 'series' ? { parts: { seasons: g.seasons.length, videos: g.seasons.reduce((n, s) => n + s.files.length, 0) } } : {}) },
        ...(g.type === 'season' ? { section: g.section || '', show: g.series.title } : {}), // the divider a season is listed under
        group: { ...franchiseOf(g), id, stable: !!g.stable, ...(g.stable ? { role: g.role } : {}), division: g.division, revision: g.revision, virtual: !!g.virtual && g.type !== 'franchise', type: g.type, dir: g.dir, first: g.files[0] ? g.files[0].path : null, album: g.type === 'franchise' ? g.albums[0]?.title || g.title : g.title, artist: (g.type === 'franchise' ? g.albums[0]?.artist : g.artist) || '', ...(g.type === 'franchise' && g.albums[0] ? { firstAlbumId: groupAsset(g.albums[0]).id, albums: g.albums.map(a => groupAsset(a).group) } : {}), seriesDir: g.series ? (g.series.coverDir || g.series.dir) : (g.coverDir || null), clip: !!g.clip, ...(g.color ? { color: g.color } : {}), ...(g.hidden ? { hidden: true } : {}), ...(g.collage ? { collage: g.collage } : {}), ai: !!(g.ai || (g.series && g.series.ai)), mine: !!(g.mine || (g.series && g.series.mine)) },
    };
}

// Groups for the current index and folder types, worked out once per scan.
let tagEpoch = 0;
let grouped = { files: null, sig: '', groups: [], member: new Map(), byId: new Map(), tagByKey: new Map() };
let organization = null;
function setOrganization(value) { clearAlbums(); organization = value; grouped.sourceFiles = null; grouped.files = null; }
const indexStamp = settings => { try { return fileStamp(path.join(require('../appdirs').libraryDataDir(settings), 'library.json')); } catch { return ''; } };
const fileStamp = file => {
    try { const stat = fs.statSync(file, { bigint: true }); return `${stat.mtimeNs}:${stat.size}`; }
    catch { return ''; }
};
// Groups come only from the stored organization: nothing is grouped automatically.
function groupsOf(files, settings) {
    if (!organization) return grouped;
    const signature = () => JSON.stringify([
        // Folder type edits stay cheap when all tracks already match the stored organization.
        settings.get('folderTypes') || {}, settings.get('libraryDir'), settings.get('groupOverrides') || {}, settings.get('coverOverrides') || {}, tagEpoch,
        organization.version ? organization.version() : indexStamp(settings),
        fileStamp(organization.store.file), organization.doc?.revision,
    ]);
    const before = signature();
    if (grouped.sourceFiles === files && grouped.sig === before) { trace('groups.cached', { files: files.length }); return grouped; }
    const started = Date.now();
    const typeOf = typeFor(settings);
    clearAlbums();
    const divisionOf = f => f.asset?.division || f.asset?.category || CATEGORY[typeOf(f)] || (f.kind === 'audio' ? 'sfx' : f.kind);
    grouped = organization.refresh(files, settings, f => ({ ...asset(f, typeOf(f)), division: divisionOf(f) }), divisionOf);
    grouped.sourceFiles = files;
    grouped.sig = signature(); // read after the refresh: a refresh may rewrite the store
    trace('groups.refresh', { files: files.length, groups: grouped.groups.length, ms: Date.now() - started });
    return grouped;
}

const listOf = (settings, key) => (settings.get(key) || []).filter(Boolean);
const noPaths = settings => !listOf(settings, 'localFolders').length && !listOf(settings, 'linkedPaths').length;

// Linked paths sorted into folders (walked by linkIndex) and loose files (read here), until
// rescan() or STALE_MS. A missing path counts as a folder, so an unplugged one keeps its cards.
const EMPTY = [];
let links = { sig: '', at: 0, folders: EMPTY, loose: EMPTY };
async function readLinks(paths) {
    const sig = JSON.stringify(paths);
    if (links.sig === sig && Date.now() - links.at < STALE_MS) return links;
    const stats = new Array(paths.length);
    let next = 0;
    const run = async () => { while (next < paths.length) { const i = next++; stats[i] = await fs.promises.stat(paths[i]).catch(() => null); } };
    await Promise.all(Array.from({ length: Math.min(STAT_LIMIT, paths.length) }, run));
    const folders = [], loose = [];
    paths.forEach((p, i) => {
        if (!stats[i]?.isFile()) { folders.push(p); return; }
        const name = path.basename(p), kind = kindOf(name);
        if (kind) loose.push({ path: p, rel: name, root: path.dirname(p), top: p, kind, name, mtime: stats[i].mtimeMs });
    });
    // Same facts, same array: the caches downstream go by identity.
    const same = JSON.stringify(loose) === JSON.stringify(links.loose.map(({ path: p, rel, root, top, kind, name, mtime }) => ({ path: p, rel, root, top, kind, name, mtime })));
    links = { sig, at: Date.now(), folders, loose: same ? links.loose : loose };
    return links;
}

// Every file the Library lists from your disk: Your folders plus the linked paths, newest first.
// One file, one entry: the most specific one (longest top) wins.
let merged = { own: null, linked: null, loose: null, skip: '', files: EMPTY };
async function libraryFiles(settings, { ownOnly = false, listedOnly = false } = {}) {
    if (listedOnly) {
        const files = await libraryFiles(settings, { ownOnly });
        const twins = organization?.twins?.();
        return twins?.size ? files.filter(f => !twins.has(fileKey(f))) : files;
    }
    const libraryDir = settings.get('libraryDir'), exclude = settings.get('scanExclude');
    const own = visible(await index.get(listOf(settings, 'localFolders'), libraryDir, exclude));
    const paths = listOf(settings, 'linkedPaths');
    if (ownOnly || !paths.length) return own;
    const { folders, loose: links } = await readLinks(paths);
    const loose = visible(links);
    const linked = folders.length ? visible(await linkIndex.get(folders, libraryDir, exclude)) : EMPTY;
    if (!linked.length && !loose.length) return own;
    const skipList = listOf(settings, 'linkSkip'), skip = skipList.join('\n');
    if (merged.own === own && merged.linked === linked && merged.loose === loose && merged.skip === skip) return merged.files;
    const skipped = new Set(skipList);
    const byPath = new Map();
    // shortcut: a file inside one of the own folders cannot be left out of a drop, only linked ones.
    for (const list of [own, ...[linked, loose].map(l => l.filter(f => !skipped.has(f.path.toLowerCase())))]) {
        for (const f of list) {
            const key = f.path.toLowerCase(), had = byPath.get(key);
            if (!had || f.top.length > had.top.length) byPath.set(key, f);
        }
    }
    merged = { own, linked, loose, skip, files: [...byPath.values()].sort((a, b) => b.mtime - a.mtime) };
    return merged.files;
}

// groups: on the Folders tab, albums and series show as cards; the files in them only show
// by themselves when the search names them.
// tagsOf(key) (optional): the file's tag names (AI and own), searched like its name;
// tag: only files (and albums / series with a file) that have this tag.
// Rebuilt only when the organization document changes revision, not on every search.
let divisions = { doc: null, rev: -1, map: null };
function divisionMap() {
    const doc = organization.doc;
    if (divisions.doc !== doc || divisions.rev !== doc.revision) divisions = { doc, rev: doc.revision, map: new Map(doc.state.assets.map(a => [a.key, a.division])) };
    return divisions.map;
}

const NATURAL = new Intl.Collator(undefined, { numeric: true });

async function search({ query, kind, division, page, perPage, sample = 0, groups = false, groupsOnly = false, tag = '', keep = null, filters = null, rateFits = null }, { settings, tagsOf = null, readTags = null }) {
    if (noPaths(settings) && !organization) return { items: [], total: 0, hasMore: false, noFolders: true };
    const files = await libraryFiles(settings);
    const want = ['texture', 'illustration'].includes(kind) ? 'image' : kind === 'gif' ? 'video' : kind; // GIF folders hold video clips (see TYPE_KIND)
    const q = words(query || '').split(/\s+/).filter(Boolean);
    const typeOf = typeFor(settings);
    const current = organization ? groupsOf(files, settings) : null;
    // The persisted division per asset key, looked up once: `eligible` used to scan every asset for
    // every file (and recompute the file's SHA1 key inside that scan), which froze Library searches.
    const divisionOf = organization ? divisionMap() : null;
    // Without a migrated document (legacy library, or boot before setOrganization) fall back to the
    // folder type and the file's own kind; the persisted division simply isn't available yet.
    const ownDivision = f => (divisionOf ? divisionOf.get(fileKey(f)) : '') || CATEGORY[typeOf(f)] || (f.kind === 'audio' ? 'sfx' : f.kind);
    const eligible = f => !division || ownDivision(f) === (division === 'audio' ? 'sfx' : division);
    const twins = organization?.twins?.(); // files already shown as the download they belong to
    const fits = f => f.kind === want && !twins?.has(fileKey(f)) && (!TYPE_KIND[typeOf(f)] || TYPE_KIND[typeOf(f)] === f.kind) && eligible(f);
    const tagText = f => (tagsOf ? tagsOf(fileKey(f)).join(' ') : '');
    const matches = (text, f) => { const own = words(text); let extra; return q.every(w => own.includes(w) || (f && (extra ||= words(`${tagText(f)} ${organization?.context(fileKey(f)) || ''}`)).includes(w))) || !!(f && q.length && tagsOf && tagsOf(fileKey(f)).some(t => tagKey(t) === tagKey(query))); };
    const low = tagKey(tag);
    const tagged = f => !low || (tagsOf && tagsOf(fileKey(f)).some(t => tagKey(t) === low));
    let list, stubs = null, others = [];
    if (groups) {
        if (want === 'audio') readLooseTags(files, settings, readTags);
        const g = current || groupsOf(files, settings);
        // A group card has no frame rate: with that filter on, list the files themselves.
        const flat = !!filters?.fps;
        const shownGroups = g.groups.filter(x => listed(x) && !q.length && !low && !flat && (!division || x.division === (division === 'audio' ? 'sfx' : division) || (!organization && kind !== 'gif' && x.kind === want)) && (x.kind === want || x.kind === kind));
        list = shownGroups.map((x, n) => [x.role === 'umbrella' || x.type === 'franchise' ? 0 : 1, n, x]).sort((a, b) => a[0] - b[0] || (a[0] ? NATURAL.compare(a[2].title, b[2].title) : 0) || a[1] - b[1]) // franchises first (so page 1 holds them), then by name
            .map(([, , x]) => () => groupAsset(withoutEmpty(x)));
        // Downloads lie outside your folders (only the organization lists them), so they join the loose files here.
        const downloads = (g.files || []).filter(f => f.asset && f.asset.source !== NAME);
        const loose = f => (q.length || low || flat || !g.member.has(f.path)) && matches(organization ? f.name : f.rel, f) && tagged(f);
        const rest = groupsOnly ? [] : [...downloads.filter(f => f.kind === want && eligible(f)), ...files.filter(fits)].filter(loose);
        const card = f => () => organization ? organization.asset(asset(f, typeOf(f))) : asset(f, typeOf(f));
        // Frame-rate filter: pages run over the matching files only; the rest all come with page 1, as "hidden".
        // Paging through everything would fetch page after page for a rare rate.
        const fitting = flat && rateFits ? new Set(rest.filter(f => rateFits(fileStub(f)))) : null;
        if (fitting && page === 1 && !sample) others = rest.filter(f => !fitting.has(f)).map(card);
        list.push(...rest.filter(f => !fitting || fitting.has(f)).map(card));
        if (page === 1 && !sample) stubs = [...shownGroups.map(x => groupStub(withoutEmpty(x))), ...rest.map(fileStub)];
    } else {
        list = files.filter(f => fits(f) && matches(f.rel, f) && tagged(f)).map(f => () => organization ? organization.asset(asset(f, typeOf(f))) : asset(f, typeOf(f)));
    }
    const start = (page - 1) * perPage;
    const chosen = sample ? sampleThunks(list, Math.min(list.length, sample)) : list.slice(start, start + perPage);
    return { items: [...chosen, ...others].map(make => make()), total: list.length, hasMore: sample ? false : start + perPage < list.length,
        ...(stubs ? { counts: countsOf(keep ? stubs.filter(keep) : stubs) } : {}) };
}

// A partial Fisher-Yates over the (already lazy) thunk list: only the sample is materialized.
function sampleThunks(list, n) {
    const a = list.slice();
    for (let i = 0; i < n; i++) {
        const j = i + Math.floor(Math.random() * (a.length - i));
        [a[i], a[j]] = [a[j], a[i]];
    }
    return a.slice(0, n);
}

// What an album, series or season card holds: { title, group, items } (items are cards too:
// tracks, seasons or episodes, in order). readTags(file) (optional): the file's tags, for
// track titles and order.
// A group or file card by key without a prior search: the organisation review shows cards the panel never listed.
async function assetByKey(key, { settings }) {
    const files = await libraryFiles(settings);
    const g = groupsOf(files, settings).byId.get(String(key).split(':').pop());
    if (g) return groupAsset(g);
    const f = files.find(x => fileKey(x) === key); // shortcut: one scan per call, only for cards the panel never listed
    return f ? asset(f, 'auto') : null;
}

// A group with nothing in it is listed only in Edit library.
const listed = g => !!organization?.showEmpty || !g.memberKeys || g.memberKeys.length > 0;
// The same group without the empty groups under it.
const withoutEmpty = g => ({ ...g, ...Object.fromEntries(['albums', 'seasons', 'children'].filter(k => Array.isArray(g[k])).map(k => [k, g[k].filter(listed)])) });

// One Music visit. Keep plain source metadata only, never covers, playback or project status.
// The grouped index is replaced on a rescan or organization edit. Drop late replies with it.
const MAX_ALBUMS = 160, MAX_TRACKS = 4096;
let albumLists = new Map(), albumTracks = 0, albumOverrides, detailRequest = 0;
function cancelAlbumDetails() { ++detailRequest; }
function clearAlbums() {
    cancelAlbumDetails();
    albumLists = new Map();
    albumTracks = 0;
    albumOverrides = null;
}
async function prepareAlbum(key, settings) {
    const g = grouped.byId.get(String(key).split(':').pop());
    if (!grouped.sourceFiles || g?.type !== 'album' || groupAsset(g).key !== key) return false;
    if (albumLists.has(key)) return true;
    if (albumLists.size >= MAX_ALBUMS || g.files.length > 256 || albumTracks + g.files.length > MAX_TRACKS) return false;
    await albumList(key, g, settings);
    return true;
}

async function albumList(key, g, settings, readTags = null) {
    const cache = albumLists;
    if (!readTags && cache.has(key)) return cache.get(key);
    // Only the open album can probe missing tags. Stop dispatching probes when it closes.
    const request = detailRequest;
    const extra = new Map();
    if (readTags) {
        await pool(g.files, 2, async f => {
            if (request !== detailRequest || tagsReader?.(f.path)) return;
            extra.set(f.path, await readTags(f.path).catch(() => null));
        });
        if (request !== detailRequest) return null;
    }
    let needsTags = false;
    const read = async file => {
        const tags = extra.get(file) || tagsReader?.(file);
        if (!tags) needsTags = true;
        return tags;
    };
    // Legacy disc and divider overrides are a projection of the entire organization.
    if (organization) albumOverrides ??= organization.legacyMetadata();
    const list = await groupContents(g, settings, read, albumOverrides);
    list.needsTags = needsTags;
    if (cache === albumLists && list.items.length <= MAX_TRACKS) {
        const drop = k => { albumTracks -= cache.get(k).items.length; cache.delete(k); };
        if (cache.has(key)) drop(key);
        while (cache.size >= MAX_ALBUMS || albumTracks + list.items.length > MAX_TRACKS) drop(cache.keys().next().value);
        cache.set(key, list);
        albumTracks += list.items.length;
    }
    return list;
}

async function openGroup(key, { settings, readTags = null, sidebar = false }) {
    const request = detailRequest;
    const files = await libraryFiles(settings);
    if (sidebar && request !== detailRequest) return null;
    const found = groupsOf(files, settings).byId.get(String(key).split(':').pop());
    if (!found) throw new Error('That folder has changed. Search again.');
    if (sidebar && found.type === 'album') {
        return albumList(key, found, settings, sidebar === 'details' ? readTags : null);
    }
    return groupContents(found, settings, readTags);
}

async function groupContents(found, settings, readTags, overrides) {
    const g = withoutEmpty(found);
    if (g.type === 'collection') return { title: g.title, group: groupAsset(g), items: g.children.map(groupAsset), sections: g.sections || [] };
    if (g.type === 'series') return { title: g.title, group: groupAsset(g), items: g.seasons.map(groupAsset), sections: g.sections || [], showName: g.title };
    if (g.type === 'franchise') {
        const items = g.albums.map(groupAsset);
        const sections = g.sections || [];
        // Sections of a music franchise (panel only, never bins): albums without one fall under "Albums".
        if (sections.length) items.forEach((it, i) => { it.section = g.albums[i].section || 'Albums'; });
        return { title: g.title, group: groupAsset(g), items, sections };
    }
    const typeOf = typeFor(settings);
    // An album's tracks open as music, also a game OST that lies in a Sound folder.
    const items = g.files.map(f => organization ? organization.asset(asset(f, g.type === 'album' ? 'music' : typeOf(f))) : asset(f, g.type === 'album' ? 'music' : typeOf(f)));
    let title = g.title;
    // Manual dividers work in every group; only albums also derive them from discs.
    const over = overrides || (organization ? organization.legacyMetadata() : settings.get('groupOverrides') || {});
    if (g.type === 'album') {
        // Disc per track when the tags have none: the Organize answer, else a "CD 2" folder.
        const fallback = g.files.map(f => {
            const o = Number(((over.albums || {})[String(f.path).toLowerCase()] || {}).disc);
            return o > 0 ? o : (path.dirname(f.path) !== g.dir ? discOfFolder(path.basename(path.dirname(f.path))) : 0);
        });
        if (readTags) { const enriched = await tagTracks(g, items, readTags, fallback); if (!g.stable) title = enriched || title; }
        else if (fallback.some(Boolean)) {
            const idx = new Map(items.map((a, i) => [a, i]));
            items.forEach((a, i) => { a.disc = fallback[i]; });
            items.sort((a, b) => a.disc - b.disc || idx.get(a) - idx.get(b));
        }
    }
    if (g.type === 'season') items.forEach(a => { a.author = g.series.title; });
    if (g.stable) {
        const rank = new Map(g.files.map((f, i) => [fileKey(f), i]));
        const placed = organization.index().placements;
        const manualOrder = g.files.some(f => placed.get(fileKey(f))?.order?.origin === 'manual');
        if (g.type !== 'album' || manualOrder) items.sort((a, b) => rank.get(a.key) - rank.get(b.key));
        const sections = new Map((g.sections || []).map(s => [s.id, s.label]));
        for (const item of items) {
            const placement = placed.get(item.key);
            item.sectionId = placement?.section?.value || null;
            item.section = sections.get(item.sectionId) || '';
        }
        if (g.sections?.length) items.sort((a, b) => (a.sectionId ? g.sections.findIndex(s => s.id === a.sectionId) : g.sections.length) - (b.sectionId ? g.sections.findIndex(s => s.id === b.sectionId) : g.sections.length));
    }
    const labels = dividersOf(items.map(a => ({ disc: a.disc || 0, path: a.localFile })), over.dividers || {});
    items.forEach((a, i) => { if (labels[i]) a.divider = labels[i]; });
    return { title, group: groupAsset(g), items, sections: g.sections || [], ...(g.type === 'season' && (g.group || 'Episodes') === 'Episodes' && !g.loose ? { showName: g.series.title, seasonNumber: g.number } : {}) };
}

// Track titles, artists and order from the files' tags (file names stay the fallback).
// Returns the album name from the tags, if any.
async function tagTracks(g, items, readTags, fallback = []) {
    const tags = await Promise.all(g.files.map(f => readTags(f.path).catch(() => null)));
    const num = v => parseInt(String(v || ''), 10) || 0;
    const order = new Map();
    items.forEach((a, i) => {
        const t = tags[i] || {};
        a.disc = num(t.disc) || fallback[i] || 0;
        order.set(a, [a.disc, num(t.track) || 1e6, i]);
        if (t.title) a.title = num(t.track) ? `${num(t.track)}. ${t.title}` : t.title;
        a.author = t.artist || t.album_artist || g.artist || a.author;
    });
    items.sort((a, b) => { const x = order.get(a), y = order.get(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
    return (tags.find(t => t && t.album) || {}).album || '';
}

// Tags of an album's first track: the card's album and artist names, folder names as fallback.
function withTags(item, t) {
    if (!t || !item.group || item.group.stable || item.group.type !== 'album') return item;
    return { ...item, title: t.album || item.title, author: t.album_artist || t.artist || item.author };
}

// which = 'links': only the linked paths changed.
function rescan(which) {
    clearAlbums();
    if (which !== 'links') index.dirty = true;
    linkIndex.dirty = true;
    links.at = 0;
}

// Loose tracks of Music folders (no album folder around them) get their tags read in the background,
// two at a time, so albums can be told from the tags. Groups are rebuilt when it finishes.
let tagging = null;
function readLooseTags(files, settings, readTags) {
    if (tagging || !readTags) return;
    const typeOf = typeFor(settings);
    const known = new Map(), norm = p => known.get(p) || known.set(p, path.resolve(p).toLowerCase()).get(p); // one entry per folder
    const todo = files.filter(f => f.kind === 'audio' && typeOf(f) === 'music' && (norm(path.dirname(f.path)) === norm(f.top) || f.path.length <= f.top.length + 1 && path.resolve(f.path).toLowerCase() === norm(f.top))
        && !(tagsReader && tagsReader(f.path)));
    if (!todo.length) return;
    tagging = (async () => {
        let n = 0;
        const worker = async () => { for (let f = todo.shift(); f; f = todo.shift()) { await readTags(f.path).catch(() => null); n += 1; } };
        await Promise.all([worker(), worker()]);
        if (n) tagEpoch += 1;
    })().finally(() => { tagging = null; });
}

// Hashed once per file object (a WeakMap, so the key never reaches the persisted cache file).
const keyMemo = new WeakMap();
function fileKey(f) {
    if (f.key || f.asset?.key) return f.key || f.asset.key;
    let k = keyMemo.get(f);
    if (!k) { k = assetKey(NAME, f.kind, idOf(f.path)); keyMemo.set(f, k); }
    return k;
}

// Every file in your folders as a card, newest first, with its date.
async function allFiles(settings) {
    if (noPaths(settings) && !organization) return [];
    const files = await libraryFiles(settings);
    const typeOf = typeFor(settings);
    return files.filter(f => !TYPE_KIND[typeOf(f)] || TYPE_KIND[typeOf(f)] === f.kind)
        .map(f => ({ asset: asset(f, typeOf(f)), mtime: f.mtime || 0 }));
}

// The Folders scope (chunk 218): one folder of your disk, from a second index (the Library folder included, no
// dates needed). Same scanner as above; the listing itself is core/diskview.js.
const diskIndex = new FolderIndex({ withTimes: false });
async function diskView(settings, dir, kind = '', query = '') {
    const lib = settings.get('libraryDir');
    const roots = [lib, ...(settings.get('localFolders') || [])].filter(Boolean)
        .filter((r, i, all) => all.findIndex(x => path.resolve(x).toLowerCase() === path.resolve(r).toLowerCase()) === i)
        .map(r => ({ path: r, name: r === lib ? 'Stock Library' : r }));
    if (!roots.length) return { path: '', up: null, crumb: [], tree: [], subs: [], files: [], total: 0, searched: false, matches: 0 };
    await diskIndex.get(roots.map(r => r.path), null, settings.get('scanExclude'));
    // Up or a crumb part above the roots: that folder is not indexed, so read just it (its files, its subfolders unscanned).
    let dirs = diskIndex.dirs;
    const under = d => roots.some(r => { const rel = path.relative(normPath(r.path), normPath(d)); return !rel.startsWith('..') && !path.isAbsolute(rel); });
    if (dir && path.isAbsolute(dir) && !under(dir)) {
        try {
            const live = entfilter(await fs.promises.readdir(dir, { withFileTypes: true }));
            dirs = new Map(dirs);
            dirs.set(dir, { files: live.filter(e => e.isFile() && kindOf(e.name)).map(e => ({ path: path.join(dir, e.name), rel: e.name, root: dir, top: dir, kind: kindOf(e.name), name: e.name })) });
            const known = new Set([...dirs.keys()].map(normPath));
            for (const e of live) if (e.isDirectory() && !known.has(normPath(path.join(dir, e.name)))) dirs.set(path.join(dir, e.name), { files: [], unknown: true });
        } catch { /* unreadable: the view opens the first root */ }
    }
    const v = require('../diskview').view(dirs, roots, dir, { kind, query });
    // Read modified dates and file sizes only for the current listing. The index keeps neither.
    const subs = v.subs.map(s => ({ ...s })), files = v.files.map(f => ({ ...asset(f) }));
    const todo = [...subs.map(s => [s, s.path]), ...files.map((f, i) => [f, v.files[i].path])];
    let next = 0;
    const run = async () => {
        while (next < todo.length) {
            const [o, p] = todo[next++];
            try {
                const stat = await fs.promises.stat(p);
                o.mtime = stat.mtimeMs;
                if (stat.isFile()) o.bytes = stat.size;
            } catch { o.mtime = 0; }
        }
    };
    await Promise.all(Array.from({ length: Math.min(STAT_LIMIT, todo.length) }, run));
    return { ...v, subs, files };
}

// Per library folder: files it shows and files its type skips, from the index (a scan only if stale or dirty).
async function folderCounts(settings) {
    const linked = listOf(settings, 'linkedPaths');
    const roots = [...listOf(settings, 'localFolders'), ...linked];
    const counts = Object.fromEntries(roots.map(r => [r, { shown: 0, skipped: 0 }]));
    if (!roots.length) return counts;
    // A linked path that is gone shows as Missing; an offline network path must not hold up the counts.
    await Promise.all(linked.map(async p => {
        let timer;
        const gone = await Promise.race([fs.promises.stat(p).then(() => false, () => true), new Promise(resolve => { timer = setTimeout(resolve, 2000, true); })]);
        clearTimeout(timer);
        if (gone) counts[p].missing = true;
    }));
    const typeOf = typeFor(settings);
    for (const f of await libraryFiles(settings)) {
        const c = counts[f.top];
        if (c) c[!TYPE_KIND[typeOf(f)] || TYPE_KIND[typeOf(f)] === f.kind ? 'shown' : 'skipped'] += 1;
    }
    return counts;
}

// Every group on the Folders tab, flat: [{ id, type, name, artist, show?, section?, franchise?, count, examples }].
// Refresh the scan before listing current groups for editing and discovery.
async function groupList(settings) {
    if (noPaths(settings) && !organization) return [];
    const files = await libraryFiles(settings);
    const out = [];
    const entry = (x, extra) => ({ id: groupAsset(x).id, division: x.division, revision: x.revision, parentId: x.parentId, type: x.type, name: x.title, artist: x.artist || '', ...extra, count: x.files.length, examples: x.files.slice(0, 3).map(f => path.basename(f.path).replace(/\.[^.]+$/, '').slice(0, 60)) });
    for (const g of groupsOf(files, settings).groups) {
        out.push(entry(g, {}));
        for (const s of Array.isArray(g.seasons) ? g.seasons : []) out.push(entry(s, { show: g.title, section: s.section || '' }));
        for (const a of Array.isArray(g.albums) ? g.albums : []) out.push(entry(a, { franchise: g.title }));
    }
    return out;
}

// Keys of the files inside an album, series or season card (from the last scan).
function memberKeys(key) {
    const g = grouped.byId.get(String(key).split(':').pop());
    return g ? g.memberKeys || g.files.map(fileKey) : [];
}

module.exports = { typeAllows, setOrganization, setCacheFile, setTrace, groupsOf, NAME, KINDS, TYPES, setTagsReader, visible, search, asset, assetByKey, openGroup, withTags, rescan, allFiles, folderCounts, diskView, memberKeys, groupList, FolderIndex, makeExcluder, groupAsset, fileKey, __setIndex, libraryFiles, entfilter, flush: () => { index.flush(); linkIndex.flush(); }, label: 'Your folders', keyUrl: '' };
module.exports.prepareAlbum = prepareAlbum;
module.exports.clearAlbums = clearAlbums;
module.exports.cancelAlbumDetails = cancelAlbumDetails;
