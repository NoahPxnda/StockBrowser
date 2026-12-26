// The shared download library. One library for every Resolve project:
//
//   <libraryDir>/Videos/pixabay/...         the files (each type can go to its own folder, see saveDirs)
//   <data>/libraries/<id>/library.json     index of everything downloaded (see appdirs.js; id = the library folder)
//   <cache>/thumbs/...                     small thumbnails (library tab, drag icon)
//
// An asset is looked up by its key (source:kind:id), never by URL, so the same
// clip found through a different search is still recognised. Files inside the library
// folder are stored relative to it (the folder can be moved); files in a save folder
// elsewhere are stored with their full path.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { once } = require('events');
const { finished } = require('stream/promises');
const { pickVideoVariant, QUALITY_ORDER, isMusic, siteHeaders } = require('./sources/common');
const { extractMatching } = require('./unzip');
const { throwIfCancelled, cancelledError } = require('./cancel');
const { readJson, replaceFileSync, writeJsonAtomic, sleepSync } = require('./jsonfile');
const { usageText, sidecarPath, ownsSidecar, writeSidecar } = require('./usage');
const { recordAsset, termsDiffer, writeRecords } = require('./licenses');
const appdirs = require('./appdirs');

const INDEX = 'library.json';
// One entry in the index = two `statSync` on a big library tab (the file plus its thumbnail);
// a listing asks for every entry at once. Directory mtimes give a bounded freshness window:
// within it one listing costs one stat per directory rather than per file. Downloads clear the
// caches through `mutate`, and any added/renamed/deleted file changes its directory anyway.
const DIR_WINDOW = 500;
// Resolved index paths kept per root and index revision (about two per entry); a bigger set starts over.
const PATH_MEMO_MAX = 200000;
// Save folders the user can change (Settings → Where files go). Empty = this subfolder of the library.
// A reply labelled text/html is only refused when it really is a page: Jamendo's file server labels
// every MP3 as text/html (the body starts with "ID3"), so the label alone can't be trusted.
function looksLikeHtml(bytes) {
    const head = Buffer.from(bytes.subarray(0, 512)).toString('latin1').replace(/^(?:\xEF\xBB\xBF)?\s*/, '').toLowerCase();
    return head.startsWith('<') && /<(!doctype|html|head|body|title|meta|script)\b/.test(head);
}
const pageError = () => Object.assign(new Error('The site sent a web page instead of the file.'), { code: 'HTML_PAGE' });

const SAVE_DIRS = { video: 'Videos', sfx: 'Sound Effects', music: 'Music', image: 'Images', texture: 'Textures', illustration: 'Illustrations', gif: 'GIFs' };
// Which save folder an asset goes to. Sounds (and audio-only downloads of videos) go to Music
// only when they're marked as music; everything else is a sound effect.
function saveGroup(a) {
    if (a.texture) return 'texture';
    if (a.illustration) return 'illustration';
    if (a.gif) return 'gif';
    if (a.kind === 'video' && !a.audioOnly) return 'video';
    if (a.kind === 'image') return 'image';
    return isMusic(a) ? 'music' : 'sfx';
}

// Moves a file, also across drives. Never overwrites a target.
function moveFile(from, to) {
    if (path.resolve(from).toLowerCase() === path.resolve(to).toLowerCase()) return from;
    if (fs.existsSync(to)) throw new Error(`Cannot move file: target already exists (${to}).`);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try {
        fs.renameSync(from, to);
    } catch (e) {
        if (e.code !== 'EXDEV') throw e;
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
        fs.rmSync(from, { force: true });
    }
    return to;
}

// A file extension from an API is only used when it is plain letters/digits: it must not reach outside the save folder.
function safeExt(ext) {
    return /^[a-z0-9]{1,5}$/i.test(ext || '') ? ext : 'bin';
}

// A save name is taken when a file starts with it. Unfinished downloads (.part) never take a name.
// names: the folder's listing when the caller already read it (a collision loop reads it once).
function occupiedStem(candidate, names) {
    const dir = path.dirname(candidate), base = path.basename(candidate).toLowerCase() + '.';
    names ||= fs.existsSync(dir) ? fs.readdirSync(dir) : [];
    return names.some(name => name.toLowerCase().startsWith(base) && !name.endsWith('.part'));
}

// Same folder, so a hard link gives the finished name with no second write. Drives without hard links (FAT, exFAT: EISDIR on Windows) copy.
function linkOrCopy(from, to) {
    try { fs.linkSync(from, to); }
    catch (e) {
        if (!['EPERM', 'EXDEV', 'ENOTSUP', 'EMLINK', 'EISDIR'].includes(e.code)) throw e;
        fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    }
}

function slug(s) {
    return (s || '').normalize('NFKD').replace(/[^\w\s-]/g, '').trim().replace(/[\s_]+/g, '-').slice(0, 40).replace(/-+$/, '') || 'clip';
}

// Saved Pixabay photos were once labelled as illustrations, with their place in the result list as the
// last tag. Real illustrations end in "illustration" or "vector". The files stay where they are.
function fixPixabayPhoto(a) {
    if (a?.source !== 'pixabay' || a.illustration !== true) return;
    const number = /(^|, )\d+$/.exec(a.tags);
    if (!number) return;
    a.tags = a.tags.slice(0, number.index);
    delete a.illustration;
}

class Library {
    constructor(settings, fetchFn = fetch, log = null) {
        this.settings = settings;
        this.fetchFn = fetchFn;
        this.log = log;
        this.stallMs = 60000; // a download that sends no data for this long fails
        this.inflight = new Map(); // key -> Promise, so double clicks share one download
        this.presence = new Map(); // directory -> (abs file -> present?)
        this.dirStamp = new Map(); // directory -> { mtime, at }; checked at most every DIR_WINDOW
        this.indexCache = null; // { stat, data } for the parsed index file
        this.keysVersion = 0; // changes when entries are added/removed/recategorised, or the other running copy wrote
        // shortcut: pending licences live only until restart; persist them if a busy index ever outlasts a session
        this.pendingLicences = new Map(); // key -> bought licence the index could not store yet
    }

    get root() { return this.settings.get('libraryDir'); }

    // The index lives in the app's data folder, not next to the media.
    get indexFile() { return path.join(appdirs.libraryDataDir(this.settings), INDEX); }
    get thumbsDir() { return path.join(appdirs.cacheDir(this.settings), 'thumbs'); }

    // Index paths are relative to the library folder, or absolute for files saved elsewhere.
    abs(ref) { return path.isAbsolute(ref) ? ref : path.join(this.root, ref); }

    // abs() and its folder for an index path. Pure for one root: reused until the root or the index revision changes.
    resolved(ref) {
        const root = this.root;
        let memo = this.paths;
        if (!memo || memo.root !== root || memo.version !== this.keysVersion || memo.map.size >= PATH_MEMO_MAX) {
            memo = this.paths = { root, version: this.keysVersion, map: new Map() };
        }
        let known = memo.map.get(ref);
        if (!known) {
            const abs = this.abs(ref);
            known = { abs, dir: path.dirname(abs) };
            memo.map.set(ref, known);
        }
        return known;
    }

    ref(absPath) {
        const rel = path.relative(this.root, absPath);
        return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : absPath;
    }

    saveDir(asset) {
        const group = saveGroup(asset);
        const dirs = this.settings.get('saveDirs') || {};
        if (dirs[group]) return dirs[group];
        if (group === 'texture' || group === 'illustration') return path.join(this.saveDir({ kind: 'image' }), SAVE_DIRS[group]);
        if (group === 'gif') return this.saveDir({ ...asset, gif: false });
        return path.join(this.root, SAVE_DIRS[group]);
    }

    // Only an explicitly selected route omits legacy source/playlist wrappers.
    downloadDir(asset, wrapper = asset.source) {
        const root = this.saveDir(asset);
        return (this.settings.get('saveDirs') || {})[saveGroup(asset)] || !wrapper ? root : path.join(root, wrapper);
    }

    readIndex() {
        const file = this.indexFile;
        const stat = fs.statSync(file, { throwIfNoEntry: false });
        const cached = this.indexCache?.stat;
        // Two panels can atomically replace equal-sized files within one timestamp tick.
        if (stat && cached && stat.ino === cached.ino && stat.dev === cached.dev &&
            stat.mtimeMs === cached.mtimeMs && stat.ctimeMs === cached.ctimeMs && stat.size === cached.size) return this.indexCache.data;
        this.indexCache = null;
        let broken = null;
        const data = readJson(file, undefined, copy => { broken = copy; });
        // A corrupt index (or its kept .bad-* copy, after a restart) blocks saves until a valid index is back.
        if (!data?.items || typeof data.items !== 'object' || Array.isArray(data.items)) {
            this.indexBroken = broken || (data === undefined ? this.findBadCopy() : file);
            return { version: 1, items: {} };
        }
        this.indexBroken = null;
        for (const e of Object.values(data.items)) fixPixabayPhoto(e?.asset);
        for (const c of data.collections || []) for (const i of c.items || []) fixPixabayPhoto(i.asset);
        if (stat) { this.indexCache = { stat, data }; this.keysVersion++; }
        return data;
    }

    findBadCopy() {
        const dir = path.dirname(this.indexFile);
        try { return fs.readdirSync(dir).find(name => name.startsWith(`${INDEX}.bad-`)) ?? null; }
        catch { return null; }
    }

    // Read-modify-write so a second running copy (standalone app + Resolve panel) doesn't get overwritten.
    // keepFiles: the change cannot add or remove files on disk (touch, usage marks), so the file-presence caches stay.
    // batch(fn): the mutates inside edit the cached index and write it once at the end (synchronous code only).
    // When that write fails nothing is kept: files setCategory moved go back to where the saved index has them.
    batch(fn) {
        if (this.batching) return fn();
        if (!this.indexCache) this.mutate(() => {}); // a missing file would otherwise lose the in-memory edits
        const edited = this.readIndex();
        this.batching = true; this.batchDirty = false; this.batchMoves = [];
        try { return fn(); }
        finally {
            this.batching = false;
            if (this.batchDirty) {
                this.batchDirty = false;
                try {
                    this.mutate(idx => { if (idx !== edited) throw new Error('The Library was changed by another open panel. Try again.'); }, { keepFiles: true });
                } catch (error) {
                    this.indexCache = null;
                    for (const moved of this.batchMoves.reverse()) this.putBack(moved);
                    this.presence.clear(); this.dirStamp.clear();
                    throw error;
                }
            }
        }
    }

    // moved: old ref -> new ref. Returns moved files (and their usage .txt) to the paths the saved index still has.
    putBack(moved) {
        for (const [oldRef, newRef] of moved) {
            try {
                const from = this.abs(newRef), to = this.abs(oldRef);
                moveFile(from, to);
                if (fs.existsSync(sidecarPath(from))) moveFile(sidecarPath(from), sidecarPath(to));
            } catch { /* left where it is */ }
        }
    }

    mutate(fn, { keepFiles = false } = {}) {
        if (this.batching) {
            if (!keepFiles) { this.presence.clear(); this.dirStamp.clear(); }
            const idx = this.readIndex();
            if (this.indexBroken) throw new Error('Library index could not be read. Nothing was changed.');
            const before = new Set(Object.keys(idx.items));
            const out = fn(idx);
            const after = Object.keys(idx.items);
            if (after.length !== before.size || after.some(k => !before.has(k))) this.keysVersion++;
            this.batchDirty = true;
            return out;
        }
        const finish = this.log?.begin?.('library', 'write', { phase: 'write' });
        let entryCount;
        try {
            if (!keepFiles) { this.presence.clear(); this.dirStamp.clear(); }
            fs.mkdirSync(this.root, { recursive: true });
            fs.mkdirSync(path.dirname(this.indexFile), { recursive: true });
            const lock = `${this.indexFile}.lock`;
            const until = Date.now() + 5000;
            let handle;
            for (;;) {
                try { handle = fs.openSync(lock, 'wx'); break; }
                catch (error) {
                    // EPERM: Windows, while a just-released lock is still being deleted.
                    if (error.code !== 'EEXIST' && !(error.code === 'EPERM' && Date.now() < until)) throw error;
                    if (Date.now() >= until) throw new Error('Library is busy. Try again.');
                    // shortcut: synchronous index writes should finish within 30 seconds; use an owner-checked lease if that changes.
                    try {
                        const age = Date.now() - fs.statSync(lock).mtimeMs;
                        if (age > 30000) { fs.rmSync(lock); continue; }
                    } catch (readError) { if (!['ENOENT', 'EPERM'].includes(readError.code)) throw readError; }
                    sleepSync(25);
                }
            }
            const tmp = `${this.indexFile}.${crypto.randomUUID()}.tmp`;
            try {
                const idx = this.readIndex();
                if (this.indexBroken) throw new Error('Library index could not be read. Nothing was changed.');
                const before = new Set(Object.keys(idx.items));
                entryCount = before.size;
                let out;
                try {
                    out = fn(idx); // edits the cached object in place: dropped below if the save fails
                    const after = Object.keys(idx.items);
                    entryCount = after.length;
                    if (after.length !== before.size || after.some(k => !before.has(k))) this.keysVersion++;
                    const fd = fs.openSync(tmp, 'wx');
                    try { fs.writeFileSync(fd, JSON.stringify(idx)); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
                    replaceFileSync(tmp, this.indexFile);
                } catch (error) {
                    this.indexCache = null;
                    throw error;
                }
                this.indexCache = { stat: fs.statSync(this.indexFile), data: idx };
                return out;
            } finally {
                try { fs.rmSync(tmp, { force: true }); }
                finally {
                    try { fs.closeSync(handle); }
                    finally { fs.rmSync(lock, { force: true }); }
                }
            }
        } catch (error) {
            finish?.(error, { entryCount });
            throw error;
        } finally {
            finish?.(null, { entryCount });
        }
    }

    exists(rel) {
        const { abs, dir } = this.resolved(rel);
        const now = Date.now();
        let stamp = this.dirStamp.get(dir);
        if (!stamp || now - stamp.at > DIR_WINDOW) {
            // throwIfNoEntry: a missing file or folder is the common case and costs no exception.
            try {
                const st = fs.statSync(dir, { throwIfNoEntry: false });
                if (!st) return false;
                stamp = { mtime: st.mtimeMs, at: now };
            } catch { return false; }
            const before = this.dirStamp.get(dir);
            if (!before || before.mtime !== stamp.mtime) this.presence.delete(dir);
            this.dirStamp.set(dir, stamp);
        }
        let byFile = this.presence.get(dir);
        if (!byFile) this.presence.set(dir, byFile = new Map());
        let known = byFile.get(abs);
        if (!known) {
            let size = 0;
            try { size = fs.statSync(abs, { throwIfNoEntry: false })?.size || 0; } catch { /* unreadable */ }
            known = { present: size > 0 };
            byFile.set(abs, known);
        }
        return known.present;
    }

    // Every file made by one download, converted copies included.
    ownFiles(key) {
        const { files, derived } = this.readIndex().items[key] || {};
        return [...Object.values(files || {}), ...Object.values(derived || {})].filter(f => f?.file).map(f => this.abs(f.file));
    }

    // Files of this entry that are still on disk, best quality first.
    presentFiles(entry) {
        if (!entry) return [];
        return Object.entries(entry.files || {})
            .filter(([, f]) => this.exists(f.file))
            .map(([quality, f]) => ({ quality, ...f, path: this.resolved(f.file).abs }))
            .sort((a, b) => rank(b.quality) - rank(a.quality));
    }

    wantedQuality(asset) {
        if (asset.texture) return this.settings.get('textureQuality');
        return { video: this.settings.get('videoQuality'), image: this.settings.get('imageQuality'), audio: this.settings.get('soundQuality') }[asset.kind];
    }

    chooseVariant(asset, { hasFreesoundLogin = false } = {}) {
        const usable = asset.variants.filter(v => !v.auth || (v.auth === 'freesound-oauth' && hasFreesoundLogin));
        if (usable.length === 1 && usable[0].downloader) return usable[0]; // YouTube: already the chosen version
        const wanted = this.wantedQuality(asset);
        // Textures: the wanted size, else the nearest smaller one, else the smallest.
        if (asset.texture) {
            const px = q => parseInt(q, 10) || 0;
            const fit = usable.filter(v => px(v.quality) <= px(wanted)).sort((a, b) => px(b.quality) - px(a.quality));
            return fit[0] || [...usable].sort((a, b) => px(a.quality) - px(b.quality))[0] || null;
        }
        if (asset.kind === 'video') return pickVideoVariant(usable, wanted || '1080p');
        return usable.find(v => v.quality === wanted) || usable[0] || null;
    }

    // What the panel shows as badges. Returns { key: { quality, path, usePath } } for downloaded keys.
    // `usePath` is the file that goes into Resolve: a copy Resolve can open when one was made, else the download.
    // prefer(quality): which of several files is wanted (the downloaded part that matches the marks).
    status(keys, { prefer = () => false } = {}) {
        const idx = this.readIndex();
        const out = {};
        for (const k of keys) {
            const e = idx.items[k];
            const files = this.presentFiles(e);
            const f = files.find(x => prefer(x.quality)) || files.find(x => !/@\d/.test(x.quality)) || files[0]; // else the whole file over a part
            if (!f) continue;
            // GIFs go in as downloaded: copies converted by earlier versions are left unused.
            const compat = !/\.gif$/i.test(f.path) && (e.derived || {})[`${f.quality}:compat`];
            const usePath = compat && this.exists(compat.file) ? this.abs(compat.file) : f.path;
            out[k] = { quality: f.quality, path: f.path, usePath };
        }
        return out;
    }

    // A file made from a download: the normalized WAV of a sound, or a copy Resolve can open
    // ("compat", e.g. WebM -> MP4). Made once, then reused. makeFn(input, output) may return
    // { gainDb } and may change the output's extension by returning { path }.
    ensureDerived(key, base, mode, makeFn) {
        const job = `${key}|${base.quality}|${mode}`;
        if (this.inflight.has(job)) return this.inflight.get(job);
        const p = this._ensureDerived(key, base, mode, makeFn).finally(() => this.inflight.delete(job));
        this.inflight.set(job, p);
        return p;
    }

    async _ensureDerived(key, base, mode, makeFn) {
        const finish = this.log?.begin?.('library', 'derived', { phase: 'derive' });
        let cacheHit = false;
        try {
            const slot = `${base.quality}:${mode}`;
            const known = ((this.readIndex().items[key] || {}).derived || {})[slot];
            if (known && this.exists(known.file)) {
                cacheHit = true;
                finish?.(null, { cacheHit, files: 1 });
                return { path: this.abs(known.file), reused: true };
            }
            const stem = base.path.replace(/\.[^.\\/]+$/, '');
            const target = mode === 'compat' ? `${stem}_resolve` : `${stem}_norm-${mode}.wav`;
            const info = (await makeFn(base.path, target)) || {};
            const made = info.path || target;
            this.mutate(idx => {
                const e = idx.items[key];
                if (!e) return;
                e.derived = { ...(e.derived || {}), [slot]: { file: this.ref(made), gainDb: info.gainDb != null ? Number(info.gainDb.toFixed(2)) : null } };
            });
            finish?.(null, { cacheHit, files: 1 });
            return { path: made, reused: false };
        } catch (error) {
            finish?.(error, { cacheHit });
            throw error;
        }
    }

    // A converted or normalized copy is the only file kept: the index points at it and the file it was
    // made from goes (one copy of each download). Returns the kept path, or null when there
    // is no such copy yet, it is the download itself, or a project uses the item (its file must stay).
    replaceWithDerived(key, base, mode) {
        const slot = `${base.quality}:${mode}`;
        const entry = this.readIndex().items[key] || {};
        if (entry.used) return null;
        const d = (entry.derived || {})[slot];
        if (!d || !this.exists(d.file)) return null;
        const kept = this.abs(d.file);
        if (path.resolve(kept) === path.resolve(base.path)) return null;
        this.mutate(idx => {
            for (const r of idx.records || []) if (r.file === path.basename(base.path)) r.file = path.basename(kept);
            const f = idx.items[key] && idx.items[key].files[base.quality];
            if (f) { f.file = d.file; f.bytes = fs.statSync(kept).size; }
        });
        const note = sidecarPath(base.path);
        if (!fs.existsSync(sidecarPath(kept))) { try { fs.renameSync(note, sidecarPath(kept)); } catch { /* no note */ } }
        fs.rmSync(base.path, { force: true });
        fs.rmSync(note, { force: true });
        return kept;
    }

    // The file to use for this asset without downloading, or null.
    findExisting(asset, variant) {
        let files = this.presentFiles(this.readIndex().items[asset.key]);
        // A downloaded part ("av-1080p@10-20") answers only for exactly that part, never for the whole clip.
        const group = (variant && variant.reuseGroup) || '';
        const part = group.includes('@');
        files = files.filter(f => (part ? f.quality === group : !/@\d/.test(f.quality)));
        // YouTube: only the same kind of file counts (audio-only is no answer to "video + audio").
        if (!part && group) files = files.filter(f => f.quality.startsWith(group));
        if (!files.length) return null;
        const exact = variant && files.find(f => f.quality === variant.quality);
        if (exact) return exact;
        // No variant: the file list wasn't looked up (NASA/Archive) because we already have it.
        return !variant || this.settings.get('reuseAnyQuality') ? files[0] : null;
    }

    // Returns { path, quality, reused } — downloads only when nothing usable is on disk.
    // opts: onProgress, authToken, beforeDownload(asset, variant) (e.g. Unsplash's download ping),
    // externalDownload(variant, destWithoutExt, onProgress, signal) -> final path (yt-dlp).
    // signal (AbortSignal): cancels the download; the half-written file is removed.
    ensure(asset, opts = {}) {
        // A part and the whole clip (one variant each, yt-dlp) asked at once are two downloads.
        const id = `${asset.key}|${opts.stem || ''}|${asset.variants && asset.variants.length === 1 ? asset.variants[0].quality : ''}`;
        if (this.inflight.has(id)) return this.inflight.get(id);
        const job = this._ensure(asset, opts).finally(() => this.inflight.delete(id));
        this.inflight.set(id, job);
        return job;
    }

    // stem: where to save, without the extension (playlists: "<folder>/<title> [ID]"); default below.
    async _ensure(asset, { onProgress, authToken, beforeDownload, externalDownload, licenseDownload, stem: wantedStem, signal }) {
        const finish = this.log?.begin?.('library', 'ensure', { phase: 'save' });
        let cacheHit = false;
        let paidUrl = false;
        try {
            let variant = this.chooseVariant(asset, { hasFreesoundLogin: !!authToken });
            const existing = this.findExisting(asset, variant);
            if (existing) {
                cacheHit = true;
                this.touch(asset.key);
                const stored = this.readIndex().items[asset.key]?.asset;
                // The site now says something else about a file we already have: that gets its own dated record.
                if (stored && asset.license && termsDiffer(asset, stored)) this.mutate(idx => this.queueRecord(idx, asset, existing.path, { reused: true }), { keepFiles: true });
                this.keepUsage(asset, existing.path);
                finish?.(null, { cacheHit, files: 1 });
                return { path: existing.path, quality: existing.quality, reused: true };
            }
            if (!variant) throw new Error('No downloadable file for this item.');

            let stem = wantedStem || path.join(this.downloadDir(asset),
                `${slug(asset.title)}_${String(asset.id).replace(/[^\w-]/g, '').slice(0, 40)}_${variant.quality.replace(/[^\w-]/g, '-')}`);
            const originalStem = stem;
            let collision = 0;
            const taken = fs.existsSync(path.dirname(stem)) ? fs.readdirSync(path.dirname(stem)) : [];
            while (occupiedStem(stem, taken)) stem = `${originalStem}_${++collision}`;
            let dest = `${stem}.${safeExt(variant.ext)}`;
            const headers = variant.auth === 'freesound-oauth' ? { Authorization: `Bearer ${authToken}` } : {};
            if (variant.paid || variant.signed) {
                // Paid: the licence is bought only now (nothing on disk, user confirmed) and gives the file's address.
                if (!licenseDownload) throw new Error('This item has to be licensed, which is not available here.');
                // A stored licence is reused: asking again would be paid again.
                let lic = this.licence(asset.key);
                if (!lic) {
                    lic = await licenseDownload(asset, variant);
                    const rec = { url: lic.url, ext: lic.ext, extract: lic.extract, at: new Date().toISOString() };
                    this.pendingLicences.set(asset.key, rec);
                    this.mutate(idx => { (idx.licences ||= {})[asset.key] = rec; });
                    this.pendingLicences.delete(asset.key);
                }
                variant = { ...variant, url: lic.url, ext: lic.ext || variant.ext, extract: lic.extract };
                dest = `${stem}.${safeExt(variant.ext)}`;
                paidUrl = true;
            }
            if (beforeDownload) await beforeDownload(asset, variant).catch(() => {});
            throwIfCancelled(signal);
            let bytes;
            if (variant.downloader) {
                // yt-dlp picks the final extension itself.
                if (!externalDownload) throw new Error('This item needs yt-dlp, which isn\'t available here.');
                fs.mkdirSync(path.dirname(stem), { recursive: true });
                dest = await externalDownload(variant, stem, onProgress, signal);
                bytes = fs.statSync(dest).size;
            } else if (variant.extract) {
                // ambientCG: the file is a ZIP of all maps; keep only the one we want.
                const zip = dest + '.zip';
                try {
                    await this.download(variant.url, zip, headers, onProgress, signal);
                    await extractMatching(zip, variant.extract, dest);
                    bytes = fs.statSync(dest).size;
                } finally {
                    fs.rmSync(zip, { force: true });
                }
            } else {
                bytes = await this.downloadWithFallback(asset, variant, dest, headers, onProgress, signal);
            }
            let thumbRel;
            try {
                thumbRel = await this.saveThumb(asset, signal);
                throwIfCancelled(signal);
            } catch (e) {
                if (signal?.aborted) fs.rmSync(dest, { force: true });
                throw e;
            }

            this.mutate(idx => {
                const prev = idx.items[asset.key] || { files: {} };
                const meta = { ...asset, usage: usageText(asset) };
                idx.items[asset.key] = {
                    ...prev,
                    asset: meta,
                    thumb: thumbRel || prev.thumb || null,
                    files: { ...prev.files, [variant.quality]: { file: this.ref(dest), bytes, width: variant.width || null, height: variant.height || null, downloadedAt: new Date().toISOString() } },
                    lastUsedAt: new Date().toISOString(),
                };
                this.queueRecord(idx, asset, dest);
            });
            writeSidecar(dest, asset);
            finish?.(null, { cacheHit, files: 1 });
            return { path: dest, quality: variant.quality, reused: false };
        } catch (error) {
            finish?.(error, { cacheHit });
            if (paidUrl && [401, 403, 404, 410].includes(error.status)) {
                throw new Error('Your licence for this image is already paid. The download link expired: download it from your Shutterstock account (Licence history).');
            }
            throw error;
        }
    }

    // License records wait in the index until they are written, so a removed item or a blocked folder loses nothing.
    queueRecord(idx, asset, file, { at = new Date().toISOString(), later, reused } = {}) {
        (idx.records ||= []).push({ id: crypto.randomUUID(), asset: recordAsset(asset), file: path.basename(file), at, later, reused });
    }

    // Writes the queued records into recordsDir() (set by the app). Never throws: what fails is tried again next time.
    flushRecords() {
        this.flushing = (this.flushing || Promise.resolve()).then(() => this._flushRecords())
            .catch(e => this.log?.info?.('library', 'license records not written', { error: e.code || e.message }));
        return this.flushing;
    }

    async _flushRecords() {
        const index = this.readIndex();
        // Downloads made before there were records get one each, once, from what the index stored.
        if (!index.recordsBackfilled && Object.keys(index.items).length) {
            this.mutate(idx => {
                for (const { asset, files } of Object.values(idx.items)) {
                    const last = Object.values(files || {}).filter(f => f.downloadedAt).sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt))[0];
                    if (asset && last) this.queueRecord(idx, asset, last.file, { at: last.downloadedAt, later: true });
                }
                idx.recordsBackfilled = true;
            }, { keepFiles: true });
        }
        const queued = [...(this.readIndex().records || [])];
        const dir = queued.length && this.recordsDir?.();
        if (!dir) return;
        const done = new Set(await writeRecords(dir, queued, e => this.log?.info?.('library', 'license record not written', { error: e.code || e.message })));
        if (done.size) this.mutate(idx => { idx.records = (idx.records || []).filter(r => !done.has(r.id)); }, { keepFiles: true });
    }

    // The stored result of a bought licence ({ url, ext }), or undefined.
    licence(key) { return (this.readIndex().licences || {})[key] || this.pendingLicences.get(key); }

    // Older downloads (from before usage texts were kept): add the text and the .txt on next use.
    keepUsage(asset, file) {
        const e = this.readIndex().items[asset.key];
        const stored = e && e.asset;
        const text = usageText(stored && stored.usage ? stored : asset);
        if (!text) return;
        if (stored && stored.usage !== text) this.mutate(idx => { idx.items[asset.key].asset.usage = text; }, { keepFiles: true });
        writeSidecar(file, { ...(stored || asset), usage: text });
    }

    // A web page instead of the file is often a one-off (a busy server, a rate-limit page): try once more,
    // then the variant's fallbackUrl (Jamendo: the stream URL of the same MP3), then say what to do.
    async downloadWithFallback(asset, variant, dest, headers, onProgress, signal) {
        const urls = [variant.url, variant.url, variant.fallbackUrl].filter(Boolean);
        for (let i = 0; ; i++) {
            try {
                return await this.download(urls[i], dest, headers, onProgress, signal);
            } catch (e) {
                if (e.code !== 'HTML_PAGE') throw e;
                if (i + 1 < urls.length) continue;
                const site = asset.source ? asset.source[0].toUpperCase() + asset.source.slice(1) : 'The site';
                throw Object.assign(new Error(`${site} sent a web page instead of the file (it may want a login, or be busy). Try again later, or download it from the item's page.`), { code: 'HTML_PAGE' });
            }
        }
    }

    async download(url, dest, headers, onProgress, userSignal) {
        // Own switch: aborts when the user cancels, or when no data arrives for stallMs (also while connecting).
        const stall = new AbortController();
        let timer;
        const arm = () => { clearTimeout(timer); timer = setTimeout(() => stall.abort(), this.stallMs); };
        const signal = userSignal ? AbortSignal.any([userSignal, stall.signal]) : stall.signal;
        const stalled = () => stall.signal.aborted && !userSignal?.aborted ? new Error('Download stalled (no data for 60 s). Try again.') : null;
        arm();
        try {
            return await this._download(url, dest, headers, onProgress, signal, arm, stalled, userSignal);
        } finally { clearTimeout(timer); }
    }

    async _download(url, dest, headers, onProgress, signal, arm, stalled, userSignal) {
        let res;
        try {
            res = await this.fetchFn(url, { headers: { ...siteHeaders(url), ...headers }, redirect: 'follow', signal });
        } catch (e) {
            throwIfCancelled(userSignal);
            throw stalled() || e;
        }
        if (!res.ok) {
            // Only a Freesound original sends a login (variant.auth): any other 401 is a plain failure.
            const message = res.status === 401 && headers.Authorization ? 'Freesound login expired. Log in again in Settings.' : `Download failed (HTTP ${res.status})`;
            throw Object.assign(new Error(message), { status: res.status });
        }
        const labelledHtml = (res.headers.get('content-type') || '').startsWith('text/html');
        // content-length is the packed size when the body was gzip/br: it can't be compared with the bytes read.
        const packed = !['', 'identity'].includes((res.headers.get('content-encoding') || '').trim().toLowerCase());
        const total = packed ? 0 : Number(res.headers.get('content-length')) || 0;
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        const part = `${dest}.${crypto.randomUUID()}.part`;
        const out = fs.createWriteStream(part);
        const complete = finished(out);
        complete.catch(() => {});
        let done = 0;
        try {
            const reader = res.body.getReader();
            const aborted = new Promise((_, rej) => signal.addEventListener('abort', () => rej(stalled() || cancelledError()), { once: true }));
            aborted.catch(() => {});
            for (;;) {
                throwIfCancelled(userSignal);
                const { done: end, value } = await Promise.race([reader.read(), complete, aborted]);
                arm();
                if (end) break;
                if (labelledHtml && done === 0 && looksLikeHtml(value)) { reader.cancel().catch(() => {}); throw pageError(); }
                done += value.length;
                if (!out.write(Buffer.from(value))) await Promise.race([once(out, 'drain'), complete]);
                if (onProgress) onProgress(total ? done / total : null, done);
            }
            out.end();
            await complete;
            if (total && done !== total) throw new Error('Download was cut off. Try again.');
            if (!done) throw new Error('Download was empty. Try again.');
            linkOrCopy(part, dest);
            fs.rmSync(part);
        } catch (e) {
            out.destroy();
            if (!out.closed) await new Promise(r => out.once('close', r)); // Windows can't delete an open file
            fs.rmSync(part, { force: true });
            throwIfCancelled(userSignal);
            throw e;
        }
        return done;
    }

    async saveThumb(asset, signal) {
        const url = asset.thumbLarge || asset.thumb;
        if (!url) return null;
        const ext = /\.png(\?|$)/i.test(url) ? 'png' : 'jpg';
        const file = path.join(this.thumbsDir, `${crypto.createHash('sha256').update(asset.key).digest('hex')}.${ext}`);
        if (this.exists(file)) return file;
        try {
            await this.download(url, file, {}, null, signal);
            return file;
        } catch {
            throwIfCancelled(signal);
            return null; // a missing thumbnail is not worth failing the download for
        }
    }

    // Cache hits only mark "used": batched into one index write after 2 s (and on quit), not one fsync each.
    touch(key) {
        (this.pendingTouches ||= new Map()).set(key, new Date().toISOString());
        this.touchTimer ||= setTimeout(() => this.flushTouches(), 2000).unref?.() ?? 1;
    }
    flushTouches() {
        clearTimeout(this.touchTimer); this.touchTimer = null;
        const pending = this.pendingTouches;
        if (!pending?.size) return;
        this.pendingTouches = new Map();
        try { this.mutate(idx => { for (const [key, at] of pending) if (idx.items[key]) idx.items[key].lastUsedAt = at; }, { keepFiles: true }); }
        catch { /* a busy index: the marks are only for ordering */ }
    }

    // Removes unfinished downloads left by a crash (a `.part` older than a day) from the library and its save folders.
    async cleanStaleParts(maxAgeMs = 86400e3) {
        const roots = [...new Set([this.root, ...Object.values(this.settings.get('saveDirs') || {})].filter(Boolean))];
        const cutoff = Date.now() - maxAgeMs;
        const walk = async dir => {
            for (const entry of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
                const full = path.join(dir, entry.name);
                if (entry.isDirectory()) await walk(full);
                else if (/\.[0-9a-f-]{36}\.part$/i.test(entry.name) && (await fs.promises.stat(full).catch(() => null))?.mtimeMs < cutoff) {
                    await fs.promises.rm(full, { force: true });
                }
            }
        };
        for (const root of roots) await walk(root);
    }

    // Put into a Resolve project (added, imported or dragged): from now on its file is never moved,
    // because Resolve projects point at it.
    // `project` ({ id, name }) is remembered too, so the Project tab can show what each project used.
    markUsed(key, project) {
        const name = project && project.id ? project.name || '' : null;
        const e = this.readIndex().items[key];
        if (!this.indexBroken && (!e || (e.used && (name === null || (e.projects || {})[project.id] === name)))) return; // nothing new: no write
        this.mutate(idx => {
            const entry = idx.items[key];
            if (!entry) return;
            entry.used = true;
            if (name !== null) entry.projects = { ...(entry.projects || {}), [project.id]: name };
        }, { keepFiles: true });
    }

    // Reconcile against the open project's actual Media Pool / timeline (the "project scan"):
    // mark every entry whose file is among `paths` as used by `project`, so the Project tab
    // shows media the user placed outside the panel too. Additive and idempotent: nothing is
    // un-marked, and the index is rewritten only when at least one entry changes.
    markProject(project, paths) {
        if (!project || !project.id || !paths.length) return 0;
        const want = new Set(paths.map(p => path.normalize(p).toLowerCase()));
        const idx = this.readIndex();
        const touches = Object.keys(idx.items).filter(key => {
            const e = idx.items[key];
            if (!e || !e.asset) return false;
            const refs = [...Object.values(e.files || {}), ...Object.values(e.derived || {})].map(f => f.file);
            return refs.some(r => want.has(path.normalize(this.abs(r)).toLowerCase()));
        }).filter(key => !(idx.items[key].projects || {})[project.id]);
        if (!touches.length) return 0;
        this.mutate(mutable => {
            for (const key of touches) {
                const e = mutable.items[key];
                if (!e) continue;
                e.used = true;
                e.projects = { ...(e.projects || {}), [project.id]: project.name || '' };
            }
        });
        return touches.length;
    }

    // Every project that used something: [{ id, name, count }], busiest first.
    projects() {
        const found = new Map();
        for (const e of Object.values(this.readIndex().items)) {
            for (const [id, name] of Object.entries(e.projects || {})) {
                const c = found.get(id) || { id, name: name || 'Untitled project', count: 0 };
                c.count += 1;
                if (name) c.name = name;
                found.set(id, c);
            }
        }
        return [...found.values()].sort((a, b) => b.count - a.count);
    }

    // The user's music / sound effect corrections, by key. They win over what a site says.
    // Drops the index entry only; files on disk are never touched.
    removeEntries(keys) { this.mutate(idx => { for (const k of keys) delete idx.items[k]; }); }
    removeEntry(key) { this.removeEntries([key]); }

    // Library pick bar: Remove forgets entries. Delete moves their files to the Recycle Bin.
    async discard(keys, options = {}) {
        if (this.discarding) throw new Error('Another Library removal is in progress. Try again.');
        this.discarding = true;
        try {
            return await this.discardItems(keys, options);
        } finally {
            this.discarding = false;
        }
    }

    /**
     * @param {string[]} keys
     * @param {{ trash?: boolean, trashItem?: (file: string) => Promise<void>, scanned?: Map<string, {path: string}> }} options
     */
    async discardItems(keys, { trash = false, trashItem, scanned = new Map() }) {
        const index = this.readIndex();
        const picked = [...new Set(keys)].filter(key => Object.hasOwn(index.items, key) || (trash && scanned.has(key)));
        if (this.indexBroken) throw new Error('Library index could not be read. Nothing was changed.');
        const canonical = file => path.resolve(file).toLowerCase();
        const indexedPaths = entry => {
            const originals = Object.values(entry?.files || {}).map(f => this.abs(f.file));
            const derived = Object.values(entry?.derived || {}).map(f => this.abs(f.file));
            return { files: [...originals, ...derived, ...(entry?.thumb ? [this.abs(entry.thumb)] : [])], originals };
        };
        const pathsOf = (key, entry) => {
            const { files, originals } = indexedPaths(entry);
            const local = scanned.get(key)?.path;
            if (local) { files.push(local); originals.push(local); }
            return { files, originals };
        };
        /** @type {Map<string, {file: string, note: boolean, assets: object[], owners: Set<string>}>} */
        const candidates = new Map();
        const add = (file, key, note, asset) => {
            const id = canonical(file);
            if (!candidates.has(id)) candidates.set(id, { file, note, assets: [], owners: new Set() });
            const candidate = candidates.get(id);
            candidate.owners.add(key);
            candidate.note &&= note;
            if (note && asset) candidate.assets.push(asset);
            return id;
        };
        const byPick = new Map();
        if (trash) {
            for (const key of picked) {
                const entry = index.items[key];
                const { files, originals } = pathsOf(key, entry);
                byPick.set(key, new Set([
                    ...files.map(file => add(file, key, false)),
                    ...originals.map(file => add(sidecarPath(file), key, true, entry?.asset)),
                ]));
            }
            const pickedSet = new Set(picked);
            for (const key of new Set([...Object.keys(index.items), ...scanned.keys()])) {
                if (pickedSet.has(key)) continue;
                const { files, originals } = pathsOf(key, index.items[key]);
                for (const file of [...files, ...originals.map(sidecarPath)]) candidates.get(canonical(file))?.owners.add(key);
            }
        }
        let done = [];
        const failed = [];
        for (const key of picked) {
            try {
                for (const id of byPick.get(key) || []) {
                    const { file, note, owners } = candidates.get(id);
                    if (!note && owners.size === 1 && fs.existsSync(file)) await trashItem(file);
                }
                done.push(key);
            } catch (error) { failed.push({ key, error: error.message }); }
        }
        const indexed = done.filter(key => Object.hasOwn(index.items, key));
        if (indexed.length) {
            try { this.removeEntries(indexed); } catch (error) {
                const retained = new Set(indexed);
                done = done.filter(key => !retained.has(key));
                for (const key of indexed) failed.push({ key, error: error.message });
            }
        }

        // Defer shared files until every referencing item has been removed. Failed items still own
        // their shared files. Credit notes come last so an unlisted same-stem file can keep its note.
        const removed = new Set(done);
        const cleanup = [...candidates.values()].filter(c => (c.note || c.owners.size > 1) && [...c.owners].every(key => removed.has(key)));
        const retainedFiles = [];
        const siblingNotes = new Map();
        for (const { file, note, assets } of cleanup.sort((a, b) => Number(a.note) - Number(b.note))) {
            try {
                if (!fs.existsSync(file)) continue;
                if (note) {
                    if (!ownsSidecar(file, assets)) continue;
                    const dir = path.dirname(file);
                    if (!siblingNotes.has(dir)) {
                        const names = fs.readdirSync(dir).filter(name => !/\.txt$/i.test(name));
                        siblingNotes.set(dir, new Set(names.map(name => sidecarPath(name).toLowerCase())));
                    }
                    if (siblingNotes.get(dir).has(path.basename(file).toLowerCase())) continue;
                }
                await trashItem(file);
            } catch (error) { retainedFiles.push({ file, error: error.message }); }
        }
        return { removed: done.length, failed, ...(retainedFiles.length ? { retainedFiles } : {}) };
    }

    // Duplicate cleanup: stores the kept entry's merged form, re-points collections at it and drops
    // the removed entries (index only; the caller has already dealt with their files).
    mergeEntries(keepKey, removeKeys, mergedEntry) {
        const gone = new Set(removeKeys);
        this.mutate(idx => {
            idx.items[keepKey] = mergedEntry;
            for (const c of idx.collections || []) {
                const seen = new Set();
                c.items = c.items.map(i => (gone.has(i.key) ? { ...i, key: keepKey } : i)).filter(i => !seen.has(i.key) && seen.add(i.key));
            }
            for (const k of removeKeys) delete idx.items[k];
        });
    }

    // Points an entry's files at the found ones (relink after a move); a file that was not found keeps its old path.
    // foundByKey: { key: { stored file ref: absolute path of the found file } }
    relinkEntries(foundByKey) {
        this.mutate(idx => {
            for (const [key, found] of Object.entries(foundByKey)) {
                const e = idx.items[key] || {};
                for (const f of Object.values(e.files || {})) if (Object.hasOwn(found, f.file)) f.file = this.ref(found[f.file]);
            }
        });
    }

    categoryOverrides() {
        return this.readIndex().overrides || {};
    }

    // Corrects a sound's category. A downloaded file moves to the right folder (and the index with
    // it), unless it's been put into a Resolve project: then it stays where it is so no project loses
    // it (`inUse` also covers the open project). Returns { downloaded, moved, inUse, path }.
    setCategory(key, category, { inUse = false } = {}) {
        const before = this.readIndex().items[key];
        let moved = new Map(); // old ref -> new ref, applied to the index together with the category
        const applyMoved = (idx, e) => {
            if (!e || !moved.size) return;
            for (const item of [...Object.values(e.files || {}), ...Object.values(e.derived || {})]) if (moved.has(item.file)) item.file = moved.get(item.file);
        };
        const saveCategory = () => this.mutate(idx => {
            applyMoved(idx, idx.items[key]);
            idx.overrides = { ...(idx.overrides || {}), [key]: category };
            const e = idx.items[key];
            if (e && e.asset) e.asset = { ...e.asset, category };
            this.keysVersion++; // the folder groups include each download's category
        });
        const files = this.presentFiles(before);
        if (!before || !before.asset || !files.length) { saveCategory(); return { downloaded: false, moved: false, inUse: false }; }
        const oldAsset = before.asset;
        const newAsset = { ...oldAsset, category };
        if (saveGroup(oldAsset) === saveGroup(newAsset)) { saveCategory(); return { downloaded: true, moved: false, inUse: false, path: files[0].path }; }
        if (inUse || before.used) { saveCategory(); return { downloaded: true, moved: false, inUse: true, path: files[0].path }; }
        const oldDir = this.saveDir(oldAsset);
        const newDir = this.saveDir(newAsset);
        const target = file => {
            const already = path.relative(newDir, file);
            if (already && !already.startsWith('..') && !path.isAbsolute(already)) return file;
            const rel = path.relative(oldDir, file);
            return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? path.join(newDir, rel) : path.join(newDir, oldAsset.source, path.basename(file));
        };
        const filesToMove = [...new Set([...Object.values(before.files || {}), ...Object.values(before.derived || {})]
            .map(f => f.file))].filter(file => this.exists(file)).map(file => this.abs(file));
        for (const from of filesToMove) {
            const to = target(from);
            if (from === to) continue;
            if (fs.existsSync(to) || (fs.existsSync(sidecarPath(from)) && fs.existsSync(sidecarPath(to)))) {
                throw new Error(`Cannot move file: target already exists (${to}).`);
            }
        }
        try {
        for (const f of [...Object.values(before.files || {}), ...Object.values(before.derived || {})]) {
            if (!this.exists(f.file) || moved.has(f.file)) continue;
            const from = this.abs(f.file);
            const to = moveFile(from, target(from));
            if (to !== from) {
                moved.set(f.file, this.ref(to));
                // The usage .txt goes along with its file.
                if (fs.existsSync(sidecarPath(from))) moveFile(sidecarPath(from), sidecarPath(to));
            }
        }
        } catch (error) {
            // Files that did move must still be found in the index.
            if (moved.size) this.mutate(idx => applyMoved(idx, idx.items[key]), { keepFiles: true });
            if (this.batching) this.batchMoves.push(moved);
            throw error;
        }
        try { saveCategory(); }
        catch (error) {
            this.putBack(moved);
            throw error;
        }
        if (this.batching) this.batchMoves.push(moved);
        return { downloaded: true, moved: moved.size > 0, inUse: false, path: this.presentFiles(this.readIndex().items[key])[0]?.path };
    }

    // The Library tab: downloaded assets, newest use first, as search-result shaped objects.
    // tagsOf(key) (optional): the item's tag names (AI and own), searched too; tag: only items with it.
    list({ query = '', kind, tag = '', tagsOf = null, project = 'all', organization = this.organization } = {}) {
        const finish = this.log?.begin?.('library', 'list', { phase: 'list' });
        let entryCount;
        try {
            const { tagKey } = require('./tagnames');
            this.flushTouches();
            const idx = this.readIndex();
            entryCount = Object.keys(idx.items).length;
            const overrides = idx.overrides || {};
            const words = query.toLowerCase().split(/\s+/).filter(Boolean);
            const tagNames = key => (tagsOf ? tagsOf(key) : []);
            const low = tagKey(tag);
            const result = Object.entries(idx.items)
                .map(([key, e]) => ({ key, e, files: this.presentFiles(e) }))
                .map(x => (overrides[x.key] && x.e.asset ? { ...x, e: { ...x.e, asset: { ...x.e.asset, category: overrides[x.key] } } } : x))
                .map(x => organization && x.e.asset ? { ...x, e: { ...x.e, asset: organization.asset(x.e.asset) } } : x)
                // A marked In / Out part ("quality@10-20") belongs to the library only once it was added to a project.
                .map(x => ({ ...x, files: x.e.used ? x.files : x.files.filter(f => !/@\d/.test(f.quality)) }))
                .filter(({ e, files }) => files.length && e.asset && kindMatches(e.asset, kind))
                .filter(({ e }) => project === 'all' || !!(e.projects && e.projects[project]))
                .filter(({ key }) => !low || tagNames(key).some(t => tagKey(t) === low))
                .filter(({ key, e }) => {
                    const hay = `${e.asset.title} ${e.asset.source === 'folders' && organization ? '' : e.asset.tags} ${e.asset.author} ${tagNames(key).join(' ')} ${organization?.context(key) || ''}`.toLowerCase();
                    return words.every(w => hay.includes(w)) || (!!words.length && tagNames(key).some(t => tagKey(t) === tagKey(query)));
                })
                .sort((a, b) => String(b.e.lastUsedAt).localeCompare(String(a.e.lastUsedAt)))
                .map(({ e, files }) => {
                    // A downloaded part never stands in for the clip in the player: marks count from the clip's start.
                    const whole = files.find(f => !/@\d/.test(f.quality));
                    return {
                        ...e.asset,
                        localThumb: e.thumb && this.exists(e.thumb) ? this.resolved(e.thumb).abs : null,
                        localFile: whole ? whole.path : null,
                        localQuality: (whole || files[0]).quality,
                    };
                });
            finish?.(null, { entryCount, resultCount: result.length });
            return result;
        } catch (error) {
            finish?.(error, { entryCount });
            throw error;
        }
    }

    // ---------- collections ----------
    // Starred results, in named collections kept in the index:
    //   collections: [{ id, name, items: [{ key, asset, addedAt }] }]
    // Each item keeps the whole asset (as the site gave it), so it shows again without searching.

    // [{ id, name, keys }] in the order they were made.
    collections() {
        return (this.readIndex().collections || []).map(c => ({ id: c.id, name: c.name, keys: c.items.map(i => i.key) }));
    }

    createCollection(name) {
        const clean = collectionName(name);
        return this.mutate(idx => {
            const list = idx.collections || (idx.collections = []);
            const same = list.find(c => c.name.toLowerCase() === clean.toLowerCase());
            if (same) return same.id;
            const id = `c${Date.now().toString(36)}${crypto.randomUUID().slice(0, 4)}`;
            list.push({ id, name: clean, items: [] });
            return id;
        });
    }

    renameCollection(id, name) {
        const clean = collectionName(name);
        this.mutate(idx => {
            const list = idx.collections || [];
            if (list.some(c => c.id !== id && c.name.toLowerCase() === clean.toLowerCase())) throw new Error(`There's already a collection called “${clean}”.`);
            findCollection(idx, id).name = clean;
        });
    }

    deleteCollection(id) {
        this.mutate(idx => { idx.collections = (idx.collections || []).filter(c => c.id !== id); });
    }

    // Adds (or refreshes) an asset in a collection; it keeps its place when it's already there.
    addToCollection(id, assets) {
        this.mutate(idx => {
            const c = findCollection(idx, id);
            for (const asset of [].concat(assets)) {
                const { localThumb, localFile, localQuality, downloaded, ready, inProject, ...meta } = asset;
                const had = c.items.find(i => i.key === asset.key);
                if (had) had.asset = meta;
                else c.items.push({ key: asset.key, asset: meta, addedAt: new Date().toISOString() });
            }
        });
    }

    removeFromCollection(id, key) {
        this.mutate(idx => {
            const c = findCollection(idx, id);
            c.items = c.items.filter(i => i.key !== key);
        });
    }

    // A collection's assets, search-result shaped (oldest first: the order "Add all" places them in).
    // Downloaded ones get their saved thumbnail, so they still show when a site's link has expired.
    collectionItems(id, { query = '' } = {}) {
        const idx = this.readIndex();
        const c = (idx.collections || []).find(x => x.id === id);
        if (!c) return [];
        const overrides = idx.overrides || {};
        const words = query.toLowerCase().split(/\s+/).filter(Boolean);
        return c.items
            .filter(i => {
                const hay = `${i.asset.title} ${i.asset.tags || ''} ${i.asset.author || ''}`.toLowerCase();
                return words.every(w => hay.includes(w));
            })
            .map(i => {
                const e = idx.items[i.key];
                const asset = overrides[i.key] ? { ...i.asset, category: overrides[i.key] } : i.asset;
                return { ...asset, localThumb: e && e.thumb && this.exists(e.thumb) ? this.abs(e.thumb) : null };
            });
    }

    thumbPath(key) {
        const e = this.readIndex().items[key];
        return e && e.thumb && this.exists(e.thumb) ? this.abs(e.thumb) : null;
    }

    // Library entries whose files (or normalized/compat copies) are at these paths -> assets.
    assetsForPaths(paths) {
        const want = new Set(paths.map(p => path.normalize(p).toLowerCase()));
        const found = new Map();
        for (const [key, e] of Object.entries(this.readIndex().items)) {
            if (!e.asset) continue;
            const refs = [...Object.values(e.files || {}), ...Object.values(e.derived || {})].map(f => f.file);
            if (refs.some(r => want.has(path.normalize(this.abs(r)).toLowerCase()))) found.set(key, e.asset);
        }
        return [...found.values()];
    }

    // Every library asset that still has a file, with whether one of its files is among `paths` (the timeline).
    creditAssets(paths = []) {
        const want = new Set(paths.map(p => path.normalize(p).toLowerCase()));
        const out = [];
        for (const e of Object.values(this.readIndex().items)) {
            if (!e.asset || !this.presentFiles(e).length) continue;
            const refs = [...Object.values(e.files || {}), ...Object.values(e.derived || {})].map(f => f.file);
            const paths = refs.map(r => path.normalize(this.abs(r)));
            out.push({ asset: e.asset, onTimeline: paths.some(p => want.has(p.toLowerCase())), paths });
        }
        return out;
    }

    // Credits for items that need them (or all, with `all`).
    credits({ keys, all = false } = {}) {
        const idx = this.readIndex();
        const wanted = keys && new Set(keys);
        const entries = Object.entries(idx.items)
            .filter(([k, e]) => e.asset && (!wanted || wanted.has(k)) && this.presentFiles(e).length)
            .map(([, e]) => e.asset)
            .filter(a => all || a.credit);
        return entries.map(a => `"${a.title}" by ${a.author || 'unknown'} (${a.source}) - ${a.license} - ${a.pageUrl}`).join('\n');
    }
}

// Textures are images and GIFs are videos, but the Library keeps them under their own type,
// like search does. Sounds are under Music when marked as music, else under Sound.
function kindMatches(a, kind) {
    if (Array.isArray(kind)) return !kind.length || kind.some(k => kindMatches(a, k)); // an Image search that also covers Textures
    if (!kind || kind === 'any') return true;
    if (kind === 'texture') return !!a.texture;
    if (kind === 'gif') return !!a.gif;
    if (kind === 'illustration') return !!a.illustration;
    if (kind === 'music') return a.kind === 'audio' && isMusic(a);
    if (kind === 'audio') return a.kind === 'audio' && !isMusic(a);
    return a.kind === kind && !a.texture && !a.gif && !a.illustration;
}

function collectionName(name) {
    const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!clean) throw new Error('Give the collection a name.');
    return clean;
}

function findCollection(idx, id) {
    const c = (idx.collections || []).find(x => x.id === id);
    if (!c) throw new Error('That collection no longer exists.');
    return c;
}

function rank(q) {
    // YouTube files are stored as av-1080p / video-1080p / audio-mp3; strip the prefix so the
    // resolution still ranks, and prefer the full av file over a video-only or audio-only one.
    const m = /^(av|video|audio)-(.+)$/.exec(q);
    const res = m ? m[2] : q;
    const i = QUALITY_ORDER.indexOf(res);
    if (i >= 0) return i + (m ? { av: 0, video: -0.3, audio: -0.6 }[m[1]] : 0);
    if (/^\d+k$/.test(res)) return 20 + parseInt(res, 10); // texture sizes
    return { original: 10, large: 5, 'hq-mp3': 5 }[res] ?? 0;
}

module.exports = { looksLikeHtml, Library, slug, saveGroup, kindMatches, SAVE_DIRS, safeExt, occupiedStem };
