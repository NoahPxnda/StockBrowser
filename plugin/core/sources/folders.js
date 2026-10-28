// Your own folders (Texturelabs downloads, packs, anything) as a searchable site.
// Files are found by file and folder names. Nothing is copied: Add to timeline and drag use
// the file where it is. The library folder itself is skipped (that's the Library tab).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assetKey } = require('./common');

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

function kindOf(name) {
    for (const [k, re] of Object.entries(EXT_KIND)) if (re.test(name)) return k;
    return null;
}

function words(s) {
    return String(s).toLowerCase().replace(/[_\-.[\]()]+/g, ' ');
}

// opts: maxDepth (folders below the start folder), withTimes (newest-first sorting needs a
// stat per file), keep(name) (only index matching files, e.g. names with a YouTube ID).
class FolderIndex {
    constructor({ maxDepth = Infinity, withTimes = true, keep = null } = {}) {
        this.maxDepth = maxDepth;
        this.withTimes = withTimes;
        this.keep = keep;
        this.sig = '';
        this.files = [];
        this.at = 0;
        this.scanning = null;
        this.watchers = [];
        this.dirty = false;
    }

    // folders: absolute paths; skip: folder to leave out (the library).
    async get(folders, skip) {
        const sig = JSON.stringify([folders, skip]);
        const fresh = sig === this.sig && !this.dirty && Date.now() - this.at < STALE_MS;
        if (fresh) return this.files;
        if (!this.scanning) {
            this.scanning = this.scan(folders, skip).then(files => {
                this.files = files; this.sig = sig; this.at = Date.now(); this.dirty = false;
                this.watch(folders);
                return files;
            }).finally(() => { this.scanning = null; });
        }
        return this.scanning;
    }

    async scan(folders, skip) {
        const out = [];
        const skipNorm = skip ? path.resolve(skip).toLowerCase() : null;
        const walk = async (dir, root, depth = 0) => {
            if (out.length >= MAX_FILES || depth > this.maxDepth) return;
            if (skipNorm && path.resolve(dir).toLowerCase() === skipNorm) return;
            let entries;
            try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
            for (const e of entries) {
                if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
                const full = path.join(dir, e.name);
                if (e.isDirectory()) await walk(full, root, depth + 1);
                else if (e.isFile()) {
                    const kind = kindOf(e.name);
                    if (!kind || (this.keep && !this.keep(e.name))) continue;
                    out.push({ path: full, rel: path.relative(root, full), root, kind, name: e.name });
                    if (out.length >= MAX_FILES) return;
                }
            }
        };
        for (const f of folders) await walk(f, path.dirname(f));
        if (!this.withTimes) return out;
        // Newest first for an empty search.
        await Promise.all(out.map(async f => {
            try { f.mtime = (await fs.promises.stat(f.path)).mtimeMs; } catch { f.mtime = 0; }
        }));
        out.sort((a, b) => b.mtime - a.mtime);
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

const index = new FolderIndex();

function asset(f) {
    const id = crypto.createHash('sha1').update(f.path.toLowerCase()).digest('hex').slice(0, 16);
    const title = f.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ');
    return {
        key: assetKey(NAME, f.kind, id), source: NAME, id, kind: f.kind,
        title, tags: words(path.dirname(f.rel)), author: path.basename(path.dirname(f.path)), authorUrl: '', pageUrl: '',
        thumb: '', localThumb: null, localFile: f.path, localQuality: 'original', // thumbnails are made small in the background
        preview: '', previewLarge: '', duration: 0, width: 0, height: 0,
        license: 'Your file', licenseUrl: '', credit: false, nc: false,
        variants: [],
    };
}

async function search({ query, kind, page, perPage }, { settings }) {
    const folders = (settings.get('localFolders') || []).filter(Boolean);
    if (!folders.length) return { items: [], total: 0, hasMore: false, noFolders: true };
    const files = await index.get(folders, settings.get('libraryDir'));
    const want = kind === 'texture' ? 'image' : kind;
    const q = words(query || '').split(/\s+/).filter(Boolean);
    const hits = files.filter(f => f.kind === want && q.every(w => words(f.rel).includes(w)));
    const start = (page - 1) * perPage;
    return { items: hits.slice(start, start + perPage).map(asset), total: hits.length, hasMore: start + perPage < hits.length };
}

function rescan() { index.dirty = true; }

module.exports = { NAME, KINDS, search, asset, rescan, FolderIndex, label: 'Your folders', keyUrl: '' };
