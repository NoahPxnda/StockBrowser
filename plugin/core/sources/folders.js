// Your own folders (Texturelabs downloads, packs, anything) as a searchable site.
// Files are found by file and folder names. Nothing is copied: Add to timeline and drag use
// the file where it is. The library folder itself is skipped (that's the Library tab).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assetKey } = require('./common');
const { groupFiles, discOfFolder, dividersOf, seriesKey, showKey, franchiseInfo, seasonDirsOf } = require('../foldergroups');
const { videoIdFromName } = require('../ytdlp');
const { tagKey } = require('../aivocab');

const NAME = 'folders';
const KINDS = ['video', 'image', 'audio', 'music', 'texture']; // your sounds show under Sound and Music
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
    constructor({ maxDepth = Infinity, withTimes = true, keep = null, cacheFile = null } = {}) {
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

    // folders: absolute paths; skip: folder to leave out (the library).
    async get(folders, skip, exclude = []) {
        const sig = JSON.stringify([folders, skip, exclude]);
        if (!this.sig && this.dirs.size === 0) this.load(sig);
        const fresh = sig === this.sig && !this.dirty && Date.now() - this.at < STALE_MS;
        if (fresh) { trace('index.fresh', { files: this.files.length, dirs: this.dirs.size }); return this.files; }
        if (!this.scanning) {
            // Same folder list and cached directory facts: revalidate per directory, not from zero.
            const warm = sig === this.sig && !this.capped && this.dirs.size > 0;
            trace('index.get', { warm, dirty: this.dirty, stale: Date.now() - this.at >= STALE_MS, sigMatch: sig === this.sig, dirs: this.dirs.size, files: this.files.length });
            const started = Date.now();
            const before = this.files;
            this.scanning = (warm ? this.revalidate(folders, skip, exclude) : this.scan(folders, skip, exclude)).then(files => {
                const unchanged = files === before;
                this.files = files; this.sig = sig; this.at = Date.now(); this.dirty = false;
                this.watch(folders);
                if (!unchanged) this.save(); else trace('index.save', { skipped: true });
                trace('index.done', { mode: warm ? 'revalidate' : 'scan', files: files.length, dirs: this.dirs.size, unchanged, ms: Date.now() - started });
                return files;
            }).finally(() => { this.scanning = null; });
        }
        return this.scanning;
    }

    // All files of the cached directory facts, newest first (like a scan with dates).
    flatten() {
        const out = [];
        for (const cache of this.dirs.values()) out.push(...cache.files);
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
        try { data = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')); } catch { trace('index.load', { ok: false, reason: 'missing', ms: Date.now() - started }); return; } // no cache yet
        if (!data || data.sig !== sig || !Array.isArray(data.dirs)) { trace('index.load', { ok: false, reason: 'other-folder-list', ms: Date.now() - started }); return; } // another folder list: scan
        const dirs = new Map();
        for (const entry of data.dirs) {
            const [dir, cache] = Array.isArray(entry) ? entry : [];
            if (typeof dir !== 'string' || !cache || !Array.isArray(cache.files)) continue;
            dirs.set(dir, { root: cache.root, top: cache.top, sig: cache.sig, files: cache.files });
        }
        if (!dirs.size) { trace('index.load', { ok: false, reason: 'empty', ms: Date.now() - started }); return; }
        this.dirs = dirs;
        this.files = this.flatten();
        this.sig = sig;
        trace('index.load', { ok: true, files: this.files.length, dirs: dirs.size, ms: Date.now() - started });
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
            const tmp = `${this.cacheFile}.${process.pid}.part`;
            const text = JSON.stringify({ sig: this.sig, dirs });
            fs.writeFileSync(tmp, text);
            fs.renameSync(tmp, this.cacheFile);
            trace('index.save', { bytes: Buffer.byteLength(text), files: this.files.length, dirs: dirs.length, ms: Date.now() - started });
        } catch { /* a cache that cannot be written only costs the next cold scan */ }
    }

    async scan(folders, skip, exclude = []) {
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
            out.push(...cache.files);
            for (const e of live) {
                if (full()) { this.capped = true; break; }
                if (e.isDirectory()) await walk(path.join(dir, e.name), root, top, depth + 1);
            }
        };
        for (const f of folders) await walk(f, path.dirname(f), f);
        this.dirs = dirs;
        if (!this.withTimes) { trace('index.scan', { files: out.length, dirs: dirs.size, readdirs, ms: Date.now() - started }); return out; }
        // Newest first for an empty search.
        await statFiles(out);
        out.sort((a, b) => b.mtime - a.mtime);
        trace('index.scan', { files: out.length, dirs: dirs.size, readdirs, stats: out.length, capped: this.capped, ms: Date.now() - started });
        return out;
    }

    // A dirty flag or staleness: one readdir per directory, cached file facts reused for
    // directories whose entries did not change, only changed directories re-read their files.
    async revalidate(folders, skip, exclude = []) {
        const isExcluded = makeExcluder(exclude);
        const skipNorm = skip ? path.resolve(skip).toLowerCase() : null;
        const next = new Map();
        const out = [];
        let changed = false;
        let changedDirs = 0, stats = 0, readdirs = 0;
        const started = Date.now();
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
            const sig = readEntrySig(live);
            const cached = next.get(dir) || this.dirs.get(dir);
            // Same entries and same vantage point (root/top come with a nested folder): reuse facts.
            if (cached && cached.sig === sig && cached.root === root && cached.top === top) {
                next.set(dir, cached);
                out.push(...cached.files);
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
                out.push(...cache.files);
            }
            for (const e of live) {
                if (full()) { this.capped = true; break; }
                if (e.isDirectory()) await walk(path.join(dir, e.name), root, top, depth + 1);
            }
        };
        for (const f of folders) await walk(f, path.dirname(f), f);
        // Unchanged everywhere: hand back the previous array (identity kept for group caches).
        const unchanged = !changed && !this.capped && next.size === this.dirs.size;
        this.dirs = next;
        trace('index.revalidate', { files: out.length, dirs: next.size, readdirs, changedDirs, stats, unchanged, capped: this.capped, ms: Date.now() - started });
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
                const w = fs.watch(f, { recursive: true }, () => { this.dirty = true; });
                w.unref(); // never keep the app (or the tests) running just for this
                this.watchers.push(w);
            } catch { /* folder gone or not watchable; the timed rescan still covers it */ }
        }
    }
}

let index = new FolderIndex();
function __setIndex(i) { index = i; } // tests only

// Point the shared "your folders" index at its cache file (main.js: userData). Left unset in
// tests and for the youtube index, which then never persists.
function setCacheFile(file) { index.setCacheFile(file); }

// Music tags of a file if they were read before: set by main.js (localMedia.cachedTags). The
// background reader below fills them in for loose tracks of Music folders.
let tagsReader = null;
function setTagsReader(fn) { tagsReader = fn; grouped.sourceFiles = null; }

// The "YouTube" folder the panel creates inside its save folders is the Library's business, not
// "your folders": it stays out of this tab (a folder you chose yourself is never hidden).
const visibleMemo = new WeakMap();
function visible(files) {
    if (!visibleMemo.has(files)) {
        visibleMemo.set(files, files.filter(f => !path.relative(f.top, path.dirname(f.path)).split(/[\\/]/).some(seg => seg.toLowerCase() === 'youtube')));
    }
    return visibleMemo.get(files);
}

// What a folder holds (Settings → Your folders): everything in it is that type.
const TYPES = ['auto', 'sound', 'music', 'video', 'image'];
const TYPE_KIND = { sound: 'audio', music: 'audio', video: 'video', image: 'image' };
const CATEGORY = { sound: 'sfx', music: 'music' };

function typeFor(settings) {
    const types = settings.get('folderTypes') || {};
    return f => (TYPES.includes(types[f.top]) ? types[f.top] : 'auto');
}

const idOf = s => crypto.createHash('sha1').update(String(s).toLowerCase()).digest('hex').slice(0, 16);

// A file that yt-dlp downloaded from YouTube (the video ID is in its name) knows its original page.
function sourcePage(f) {
    if (f.kind === 'image') return '';
    const id = videoIdFromName(f.name);
    if (id) return `https://www.youtube.com/watch?v=${id}`;
    const snd = f.kind === 'audio' && require('./freesound').freesoundFromName(f.name); // lazy: freesound.js needs this file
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
        title, tags: words(path.dirname(f.rel)), author: (meta && (meta.artist || meta.album_artist)) || path.basename(path.dirname(f.path)), authorUrl: '', pageUrl: sourcePage(f),
        thumb: '', localThumb: null, localFile: f.path, localQuality: 'original', // thumbnails are made small in the background
        preview: '', previewLarge: '', duration: 0, width: 0, height: 0,
        license: 'Your file', licenseUrl: '', credit: false, nc: false,
        variants: [],
    };
}

// An album, series or season as a card that opens like a playlist.
const UNIT = { album: 'track', series: 'season', season: 'episode', pack: 'sound', franchise: 'album' };
const SEASON_UNIT = { Episodes: 'episode', 'OVA & Movies': 'video', Clips: 'clip' }; // what a season folder holds, by sub-group
// A franchise's contents counted per sub-group: real seasons and their episodes, OVA / movie videos, clips.
function seriesParts(g) {
    const parts = { seasons: 0, episodes: 0, extras: 0, clips: 0 };
    for (const s of g.seasons) {
        if (s.group === 'Clips') parts.clips += s.files.length;
        else if (s.group === 'OVA & Movies') parts.extras += s.files.length;
        else { parts.seasons += 1; parts.episodes += s.files.length; }
    }
    return parts;
}
const franchiseOf = g => { const s = g.type === 'season' && g.series ? g.series : g; return { franchise: !!s.franchise, tag: s.tag || '', music: s.music || 0 }; };
function groupAsset(g) {
    const id = g.id || `g${idOf(`${g.type}|${g.dir}${g.virtual ? `|${g.type === 'season' ? `${g.series.title}|` : ''}${g.title}` : ''}`)}`;
    const count = g.type === 'series' ? g.seasons.length : g.type === 'franchise' ? g.albums.length : g.files.length;
    return {
        key: assetKey(NAME, g.kind, id), source: NAME, id, kind: g.kind,
        ...(g.type === 'album' || g.type === 'franchise' ? { category: 'music' } : g.type === 'pack' ? { category: 'sfx' } : {}),
        title: g.type === 'season' ? `${g.series.title} · ${g.title}` : g.title,
        tags: words(path.relative(path.dirname(g.top), g.dir)),
        ...(g.stable ? { division: g.division, revision: g.revision, sectionId: g.sectionId || null } : {}),
        author: g.type === 'album' ? g.artist : g.type === 'series' ? `${g.files.length} videos` : g.type === 'franchise' ? `${g.files.length} tracks` : '',
        authorUrl: '', pageUrl: '', thumb: '', localThumb: null, preview: '', previewLarge: '',
        duration: 0, width: 0, height: 0, license: 'Your file', licenseUrl: '', credit: false, nc: false, variants: [],
        playlist: { count, unit: g.type === 'season' ? SEASON_UNIT[g.group || 'Episodes'] || 'episode' : UNIT[g.type], folder: g.type, ...(g.type === 'series' ? { parts: seriesParts(g) } : {}) },
        ...(g.type === 'season' ? { section: g.stable ? g.section : g.group || 'Episodes', show: g.series.title } : {}), // the sub-group a season is listed under
        group: { ...franchiseOf(g), id, stable: !!g.stable, division: g.division, revision: g.revision, virtual: !!g.virtual && g.type !== 'franchise', type: g.type, dir: g.dir, first: g.files[0] ? g.files[0].path : null, album: g.type === 'franchise' ? g.albums[0]?.title || g.title : g.title, artist: (g.type === 'franchise' ? g.albums[0]?.artist : g.artist) || '', ...(g.type === 'franchise' && g.albums[0] ? { firstAlbumId: groupAsset(g.albums[0]).id } : {}), seriesDir: g.series ? (g.series.coverDir || g.series.dir) : (g.coverDir || null), clip: !!g.clip, ai: !!(g.ai || (g.series && g.series.ai)), mine: !!(g.mine || (g.series && g.series.mine)) },
    };
}

// Groups for the current index and folder types, worked out once per scan.
let tagEpoch = 0;
let grouped = { files: null, sig: '', groups: [], member: new Map(), byId: new Map(), tagByKey: new Map() };
let organization = null;
function setOrganization(value) { organization = value; grouped.sourceFiles = null; grouped.files = null; }
const fileStamp = file => {
    try { const stat = fs.statSync(file, { bigint: true }); return `${stat.mtimeNs}:${stat.size}`; }
    catch { return ''; }
};
function groupsOf(files, settings) {
    if (organization) {
        const signature = () => JSON.stringify([
            settings.get('libraryDir'), settings.get('folderTypes') || {}, settings.get('groupOverrides') || {}, settings.get('coverOverrides') || {}, tagEpoch,
            organization.version ? organization.version() : fileStamp(path.join(settings.get('libraryDir') || '', 'library.json')),
            fileStamp(organization.store.file), organization.doc?.revision,
        ]);
        if (grouped.sourceFiles === files && grouped.sig === signature()) { trace('groups.cached', { files: files.length }); return grouped; }
        const over = settings.get('groupOverrides') || {};
        const started = Date.now();
        const legacy = groupFiles(files, typeFor(settings), tagsReader && (p => tagsReader(p)), over);
        const groupMs = Date.now() - started;
        const refreshAt = Date.now();
        grouped = organization.refresh(files, settings, legacy.groups, f => asset(f, typeFor(settings)(f)));
        grouped.sourceFiles = files;
        grouped.sig = signature();
        trace('groups.refresh', { files: files.length, groups: grouped.groups.length, groupFilesMs: groupMs, refreshMs: Date.now() - refreshAt, ms: Date.now() - started });
        return grouped;
    }
    const sig = JSON.stringify([settings.get('folderTypes') || {}, settings.get('groupOverrides') || {}, tagEpoch]);
    if (grouped.files === files && grouped.sig === sig) return grouped;
    const over = settings.get('groupOverrides') || {};
    const albums = over.albums || {};
    const tagsOf = tagsReader && (p => { const o = albums[p.toLowerCase()]; const t = tagsReader(p); return o ? { ...(t || {}), album: o.album, ...(o.artist ? { album_artist: o.artist } : {}) } : t; });
    const { groups, member } = groupFiles(files, typeFor(settings), tagsOf, over);
    const byId = new Map();
    const low = p => String(p).toLowerCase();
    const { tagByPath } = franchiseInfo(groups, over);
    const tagByKey = new Map();
    for (const f of files) { const t = tagByPath.get(low(f.path)); if (t) tagByKey.set(fileKey(f), t); }
    // Made by "Organize with AI" (so the card offers "Ungroup this"): the AI named its series, or placed one of its files.
    // `mine`: the same for answers you gave by hand (over.mine).
    const flag = g => {
        const keys = g.type === 'series' ? (g.parts || [seriesKey(g)]).filter(k => over.shows && over.shows[k]) : [];
        const ids = keys.map(k => ({ mine: over.mine && over.mine[k] }));
        for (const f of g.files) {
            const p = low(f.path);
            if ((over.clips && over.clips[p]) || (over.albums && over.albums[p]) || (over.packs && over.packs[p]) || (over.franchise && over.franchise[p])) ids.push({ mine: over.mine && over.mine[p] });
        }
        g.ai = ids.some(x => !x.mine);
        g.mine = ids.some(x => x.mine);
    };
    for (const g of groups) {
        flag(g);
        byId.set(groupAsset(g).id, g);
        if (g.seasons) for (const s of g.seasons) byId.set(groupAsset(s).id, s);
        if (g.albums) for (const a of g.albums) { flag(a); byId.set(groupAsset(a).id, a); }
    }
    grouped = { files, sig, groups, member, byId, tagByKey };
    return grouped;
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

async function search({ query, kind, division, page, perPage, sample = 0, groups = false, tag = '' }, { settings, tagsOf = null, readTags = null }) {
    const folders = (settings.get('localFolders') || []).filter(Boolean);
    if (!folders.length && !organization) return { items: [], total: 0, hasMore: false, noFolders: true };
    const files = visible(await index.get(folders, settings.get('libraryDir'), settings.get('scanExclude')));
    const want = kind === 'texture' ? 'image' : kind;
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
    const fits = f => f.kind === want && (!TYPE_KIND[typeOf(f)] || TYPE_KIND[typeOf(f)] === f.kind) && eligible(f);
    const tagText = f => (tagsOf ? tagsOf(fileKey(f)).join(' ') : '');
    const matches = (text, f) => { const own = words(text); let extra; return q.every(w => own.includes(w) || (f && (extra ||= words(`${tagText(f)} ${organization?.context(fileKey(f)) || ''}`)).includes(w))) || !!(f && q.length && tagsOf && tagsOf(fileKey(f)).some(t => tagKey(t) === tagKey(query))); };
    const low = tagKey(tag);
    const tagged = f => !low || (tagsOf && tagsOf(fileKey(f)).some(t => tagKey(t) === low));
    let list;
    if (groups) {
        if (want === 'audio') readLooseTags(files, settings, readTags);
        const g = current || groupsOf(files, settings);
        list = g.groups.filter(x => !q.length && !low && (!division || x.division === (division === 'audio' ? 'sfx' : division) || (!organization && x.kind === want)) && x.kind === want)
            .map(x => () => groupAsset(x));
        list.push(...files.filter(f => fits(f) && (q.length || low || !g.member.has(f.path)) && matches(organization ? f.name : f.rel, f) && tagged(f)).map(f => () => organization ? organization.asset(asset(f, typeOf(f))) : asset(f, typeOf(f))));
    } else {
        list = files.filter(f => fits(f) && matches(f.rel, f) && tagged(f)).map(f => () => organization ? organization.asset(asset(f, typeOf(f))) : asset(f, typeOf(f)));
    }
    const start = (page - 1) * perPage;
    const chosen = sample ? sampleThunks(list, Math.min(list.length, sample)) : list.slice(start, start + perPage);
    return { items: chosen.map(make => make()), total: list.length, hasMore: sample ? false : start + perPage < list.length };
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
async function openGroup(key, { settings, readTags = null }) {
    const folders = (settings.get('localFolders') || []).filter(Boolean);
    const files = visible(await index.get(folders, settings.get('libraryDir'), settings.get('scanExclude')));
    const g = groupsOf(files, settings).byId.get(String(key).split(':').pop());
    if (!g) throw new Error('That folder has changed. Search again.');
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
    if (g.type === 'album') {
        // Disc per track when the tags have none: the Organize answer, else a "CD 2" folder.
        const over = organization ? organization.legacyMetadata() : settings.get('groupOverrides') || {};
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
        const labels = dividersOf(items.map(a => ({ disc: a.disc || 0, path: a.localFile })), over.dividers || {});
        items.forEach((a, i) => { if (labels[i]) a.divider = labels[i]; });
    }
    if (g.type === 'season') items.forEach(a => { a.author = g.series.title; });
    if (g.stable) {
        const rank = new Map(g.files.map((f, i) => [fileKey(f), i]));
        const manualOrder = g.files.some(f => organization.doc.state.placements.find(p => p.assetKey === fileKey(f))?.order?.origin === 'manual');
        if (g.type !== 'album' || manualOrder) items.sort((a, b) => rank.get(a.key) - rank.get(b.key));
        const sections = new Map((g.sections || []).map(s => [s.id, s.label]));
        for (const item of items) {
            const placement = organization.doc.state.placements.find(p => p.assetKey === item.key);
            item.sectionId = placement?.section?.value || null;
            item.section = sections.get(item.sectionId) || '';
        }
        if (g.sections?.length) items.sort((a, b) => (a.sectionId ? g.sections.findIndex(s => s.id === a.sectionId) : g.sections.length) - (b.sectionId ? g.sections.findIndex(s => s.id === b.sectionId) : g.sections.length));
    }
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

function rescan() { index.dirty = true; }

// Loose tracks of Music folders (no album folder around them) get their tags read in the background,
// two at a time, so albums can be told from the tags. Groups are rebuilt when it finishes.
let tagging = null;
function readLooseTags(files, settings, readTags) {
    if (tagging || !readTags) return;
    const typeOf = typeFor(settings);
    const todo = files.filter(f => f.kind === 'audio' && typeOf(f) === 'music' && path.resolve(path.dirname(f.path)).toLowerCase() === path.resolve(f.top).toLowerCase()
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

// Every file in your folders as a card, newest first, with its date (for AI tagging).
async function allFiles(settings) {
    const folders = (settings.get('localFolders') || []).filter(Boolean);
    if (!folders.length && !organization) return [];
    const files = visible(await index.get(folders, settings.get('libraryDir'), settings.get('scanExclude')));
    const typeOf = typeFor(settings);
    return files.filter(f => !TYPE_KIND[typeOf(f)] || TYPE_KIND[typeOf(f)] === f.kind)
        .map(f => ({ asset: asset(f, typeOf(f)), mtime: f.mtime || 0 }));
}

// What the AI is asked to sort out, from the files that sit in no group yet (fresh: as if nothing were organized):
// { series: [{ title, count, keys, folder }], clips: [{ path, name, folder }], tracks: [{ path, name, folder, ... }], sounds: [{ path, name, folder }] }
// Files you once took out of every group (Ungroup) and that no later answer placed again: lower-case paths.
// scope 'video' -> videos, 'music' -> audio, 'all' -> both. Organize leaves them out unless you tick "ask again".
const SCOPE_KINDS = { video: ['video'], music: ['audio'], all: ['video', 'audio'] };
async function ungroupedFiles(settings, scope = 'all') {
    if (organization) {
        const kinds = SCOPE_KINDS[scope] || SCOPE_KINDS.all;
        const keys = new Set(organization.doc?.state.exclusions.filter(e => e.kind === 'ungrouped').map(e => e.assetKey));
        return organization.doc?.state.assets.filter(a => keys.has(a.key) && kinds.includes(a.kind) && a.path).map(a => a.path.toLowerCase()) || [];
    }
    const over = settings.get('groupOverrides') || {};
    const single = over.single || {};
    if (!Object.keys(single).length) return [];
    const placed = p => (over.clips || {})[p] || (over.albums || {})[p] || (over.packs || {})[p];
    const kinds = SCOPE_KINDS[scope] || SCOPE_KINDS.all;
    const files = visible(await index.get((settings.get('localFolders') || []).filter(Boolean), settings.get('libraryDir'), settings.get('scanExclude')));
    return files.map(f => ({ f, p: f.path.toLowerCase() })).filter(({ f, p }) => kinds.includes(f.kind) && single[p] && !placed(p)).map(({ p }) => p);
}

// unsingle: the files you ungrouped are asked about too (returned as `unsingled`); otherwise they stay out.
async function organizeInput(settings, { fresh = false, forget = ['shows', 'clips', 'kinds', 'albums', 'packs'], unsingle = false, scope = 'all' } = {}) {
    const folders = (settings.get('localFolders') || []).filter(Boolean);
    const files = visible(await index.get(folders, settings.get('libraryDir'), settings.get('scanExclude')));
    const typeOf = typeFor(settings);
    const keep = { ...(settings.get('groupOverrides') || {}) };
    if (fresh) for (const k of forget) delete keep[k];
    const ungrouped = await ungroupedFiles(settings, scope);
    const unsingled = unsingle ? ungrouped : [];
    const out = new Set(unsingle ? [] : ungrouped);
    // Start over: the files you ungrouped become visible to the folder layout again.
    if (fresh && unsingled.length) { keep.single = { ...keep.single }; for (const p of unsingled) delete keep.single[p]; }
    const projected = organization ? groupsOf(files, settings) : null;
    const { groups, member, seasonDirs } = projected
        ? { ...projected, seasonDirs: seasonDirsOf(files.filter(f => f.kind === 'video')) }
        : groupFiles(files, typeOf, tagsReader && (p => tagsReader(p)), keep);
    const folderOf = f => path.relative(f.top, path.dirname(f.path)) || path.basename(f.top);
    const series = groups.filter(g => g.type === 'series' && !g.files.every(f => f.kind !== 'video'))
        .map(g => ({ title: g.title, count: g.files.length, keys: organization ? [g.id] : (g.parts || [seriesKey(g)]), folder: folderOf(g.files[0]) }))
        .map(s => ({ ...s, franchise: (s.keys.map(k => (keep.shows || {})[k]).find(Boolean)) || '' })); // already filed by hand or by an earlier run
    const loose = f => !member.has(f.path) && !out.has(f.path.toLowerCase());
    // Every album, also those already in a music franchise: titles, artists and a few track titles go to the AI.
    const mineOf = keep.mine || {};
    const albumOf = (g, franchise) => {
        const tracks = g.files.map(f => { const t = (tagsReader && tagsReader(f.path)) || {}; return { path: f.path.toLowerCase(), name: f.name.replace(/\.[^.]+$/, ''), title: t.title || '', artist: t.artist || t.album_artist || g.artist || '' }; });
        return {
            title: g.title, artist: g.artist || '', top: g.top, folder: folderOf(g.files[0]), franchise, section: g.section || '',
            mine: g.files.some(f => mineOf[f.path.toLowerCase()]),
            paths: g.files.map(f => f.path.toLowerCase()), samples: tracks.slice(0, 3).map(t => t.title || t.name), tracks,
        };
    };
    const albums = [];
    for (const g of groups) {
        if (g.type === 'album' && g.files.length) albums.push(albumOf(g, ''));
        else if (g.type === 'franchise') for (const a of g.albums || []) if (a.files.length) albums.push(albumOf(a, g.title));
    }
    // Audio in folders left on "Auto" is neither music nor sound to Organize: say so instead of an empty result.
    const autoAudio = {};
    if (scope !== 'video') for (const f of files) if (f.kind === 'audio' && typeOf(f) === 'auto') autoAudio[f.top] = (autoAudio[f.top] || 0) + 1;
    return {
        autoAudio: Object.entries(autoAudio).map(([folder, count]) => ({ folder, count })),
        revision: organization?.doc.revision,
        series, albums, franchises: groups.filter(g => g.type === 'franchise').map(g => g.title), seasonDirs, unsingled,
        clips: files.filter(f => f.kind === 'video' && ['auto', 'video'].includes(typeOf(f)) && loose(f)).map(f => ({ path: f.path, name: f.name.replace(/\.[^.]+$/, ''), folder: folderOf(f), top: f.top })),
        tracks: files.filter(f => f.kind === 'audio' && typeOf(f) === 'music' && loose(f)).map(f => {
            const t = (tagsReader && tagsReader(f.path)) || {};
            return { path: f.path, name: f.name.replace(/\.[^.]+$/, ''), folder: folderOf(f), title: t.title || '', artist: t.artist || t.album_artist || '', hasAlbum: !!t.album, album: t.album || '' };
        }),
        sounds: files.filter(f => f.kind === 'audio' && typeOf(f) === 'sound' && loose(f)).map(f => ({ path: f.path, name: f.name.replace(/\.[^.]+$/, ''), folder: folderOf(f) })),
    };
}

// The show an album-less card belongs to: a series card's own title, a season's show.
function showNameOf(key) {
    const g = grouped.byId.get(String(key).split(':').pop());
    return g ? (g.type === 'series' ? g.title : g.series ? g.series.title : '') : '';
}

// The id of the album card a file sits in, or ''. Covers chosen for an album then show on its tracks everywhere.
function albumIdOf(filePath) {
    const g = grouped.member.get(filePath);
    return g && g.type === 'album' ? groupAsset(g).id : '';
}

// What a hand edit touches for a card: { type, title, showKeys, paths, artist }. A season stands for its show.
// whole: false keeps a season as the season (its own videos, for "Move these videos to...").
function editTargets(key, { whole = true } = {}) {
    let g = grouped.byId.get(String(key).split(':').pop());
    if (g && g.type === 'season' && whole) g = g.series;
    if (!g) return null;
    const paths = g.files.map(f => f.path.toLowerCase());
    const kinds = g.type === 'season' ? Object.fromEntries(paths.map(p => [p, KIND_OF_GROUP[g.group || 'Episodes']])) : {};
    return { id: g.id, division: g.division, revision: g.revision, type: g.type, title: g.title, showKeys: g.type === 'series' ? (g.parts || [seriesKey(g)]) : [], paths, artist: g.artist || '', kinds };
}
const KIND_OF_GROUP = { Episodes: 'episode', 'OVA & Movies': 'ova', Clips: 'clip' };

// Single files by card key (from the last scan): [{ path, show, kind }]; show / kind describe where a video sits now.
function fileTargets(keys) {
    const want = new Set(keys.map(k => String(k).split(':').pop()));
    const out = [];
    for (const f of grouped.files || []) {
        if (!want.has(idOf(f.path)) && !keys.includes(fileKey(f))) continue;
        const m = grouped.member.get(f.path);
        out.push({ key: fileKey(f), path: f.path, kind: f.kind, show: m && m.type === 'season' ? m.series.title : '', now: m && m.type === 'season' ? KIND_OF_GROUP[m.group || 'Episodes'] : '' });
    }
    return out;
}

// The names a card can be merged into: other groups of the same family. [{ name, artist }]
function groupNames(key) {
    const g = grouped.byId.get(String(key).split(':').pop());
    if (!g) return grouped.groups.filter(x => x.type === 'series').map(x => ({ id: x.id, division: x.division, revision: x.revision, name: x.title, artist: '' })); // a single video: the franchises it can join
    const family = x => x.type === 'series' || x.type === 'season' ? 'video' : x.type;
    const base = g.type === 'season' ? g.series : g;
    return grouped.groups.filter(x => family(x) === family(base) && x !== base).map(x => ({ id: x.id, division: x.division, revision: x.revision, name: x.title, artist: x.artist || '' }));
}

// Names of music franchises, for "Add to franchise...".
function franchiseNames() {
    if (organization) return grouped.groups.filter(x => x.type === 'franchise').map(x => ({ id: x.id, name: x.title, division: x.division, revision: x.revision, artist: x.artist || '' }));
    const seen = new Set();
    return grouped.groups.filter(x => x.type === 'franchise' || x.franchise).map(x => x.title).filter(t => { const k = showKey(t); if (seen.has(k)) return false; seen.add(k); return true; });
}
// Every group on the Folders tab, flat, for the Ask AI assistant: [{ id, type, name, artist, show?, section?, franchise?, count, examples }].
// Also refreshes the scan so editTargets works right after.
async function groupList(settings) {
    const folders = (settings.get('localFolders') || []).filter(Boolean);
    if (!folders.length && !organization) return [];
    const files = visible(await index.get(folders, settings.get('libraryDir'), settings.get('scanExclude')));
    const out = [];
    const entry = (x, extra) => ({ id: groupAsset(x).id, division: x.division, revision: x.revision, parentId: x.parentId, type: x.type, name: x.title, artist: x.artist || '', ...extra, count: x.files.length, examples: x.files.slice(0, 3).map(f => path.basename(f.path).replace(/\.[^.]+$/, '').slice(0, 60)) });
    for (const g of groupsOf(files, settings).groups) {
        out.push(entry(g, {}));
        for (const s of Array.isArray(g.seasons) ? g.seasons : []) out.push(entry(s, { show: g.title, section: s.group || 'Episodes' }));
        for (const a of Array.isArray(g.albums) ? g.albums : []) out.push(entry(a, { franchise: g.title }));
    }
    return out;
}

// The franchise tag of a file (card key), or ''; and the tags with counts for the Tag filter list.
const franchiseTagOf = key => grouped.tagByKey.get(key) || '';
function franchiseTagCounts() {
    const n = new Map();
    for (const t of grouped.tagByKey.values()) n.set(t, (n.get(t) || 0) + 1);
    return [...n].map(([name, count]) => ({ name, count, ai: false, franchise: true }));
}

// The library key of a sound file (lower-case path as organize keeps it), to tag it.
const soundKeyOf = p => assetKey(NAME, 'audio', idOf(p));

// Keys of the files inside an album, series or season card (from the last scan).
function memberKeys(key) {
    const g = grouped.byId.get(String(key).split(':').pop());
    return g ? g.memberKeys || g.files.map(fileKey) : [];
}

module.exports = { setOrganization, setCacheFile, setTrace, groupsOf, NAME, KINDS, TYPES, setTagsReader, visible, search, asset, openGroup, withTags, rescan, allFiles, memberKeys, soundKeyOf, editTargets, fileTargets, groupNames, franchiseNames, groupList, franchiseTagOf, franchiseTagCounts, organizeInput, ungroupedFiles, albumIdOf, showNameOf, FolderIndex, makeExcluder, groupAsset, fileKey, __setIndex, flush: () => index.flush(), label: 'Your folders', keyUrl: '' };
