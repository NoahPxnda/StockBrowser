// Your own folders (Texturelabs downloads, packs, anything) as a searchable site.
// Files are found by file and folder names. Nothing is copied: Add to timeline and drag use
// the file where it is. The library folder itself is skipped (that's the Library tab).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { assetKey } = require('./common');
const { groupFiles } = require('../foldergroups');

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
        const walk = async (dir, root, top, depth = 0) => {
            if (out.length >= MAX_FILES || depth > this.maxDepth) return;
            if (skipNorm && path.resolve(dir).toLowerCase() === skipNorm) return;
            let entries;
            try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
            for (const e of entries) {
                if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue;
                const full = path.join(dir, e.name);
                if (e.isDirectory()) await walk(full, root, top, depth + 1);
                else if (e.isFile()) {
                    const kind = kindOf(e.name);
                    if (!kind || (this.keep && !this.keep(e.name))) continue;
                    out.push({ path: full, rel: path.relative(root, full), root, top, kind, name: e.name });
                    if (out.length >= MAX_FILES) return;
                }
            }
        };
        for (const f of folders) await walk(f, path.dirname(f), f);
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

// Music tags of a file if they were read before: set by main.js (localMedia.cachedTags). The
// background reader below fills them in for loose tracks of Music folders.
let tagsReader = null;
function setTagsReader(fn) { tagsReader = fn; }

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

function asset(f, type = 'auto') {
    const id = idOf(f.path);
    const title = f.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ');
    const meta = f.kind === 'audio' && tagsReader ? tagsReader(f.path) : null;
    return {
        ...(meta && meta.genre ? { genre: meta.genre } : {}),
        ...(meta && meta.album ? { album: meta.album } : {}),
        ...(meta && (meta.date || meta.year) ? { year: String(meta.date || meta.year).slice(0, 4) } : {}),
        key: assetKey(NAME, f.kind, id), source: NAME, id, kind: f.kind,
        ...(f.kind === 'audio' && CATEGORY[type] ? { category: CATEGORY[type] } : {}),
        title, tags: words(path.dirname(f.rel)), author: path.basename(path.dirname(f.path)), authorUrl: '', pageUrl: '',
        thumb: '', localThumb: null, localFile: f.path, localQuality: 'original', // thumbnails are made small in the background
        preview: '', previewLarge: '', duration: 0, width: 0, height: 0,
        license: 'Your file', licenseUrl: '', credit: false, nc: false,
        variants: [],
    };
}

// An album, series or season as a card that opens like a playlist.
const UNIT = { album: 'track', series: 'season', season: 'episode' };
function groupAsset(g) {
    const id = `g${idOf(`${g.type}|${g.dir}${g.virtual ? `|${g.type === 'season' ? `${g.series.title}|` : ''}${g.title}` : ''}`)}`;
    const count = g.type === 'series' ? g.seasons.length : g.files.length;
    return {
        key: assetKey(NAME, g.kind, id), source: NAME, id, kind: g.kind,
        ...(g.type === 'album' ? { category: 'music' } : {}),
        title: g.type === 'season' ? `${g.series.title} · ${g.title}` : g.title,
        tags: words(path.relative(path.dirname(g.top), g.dir)),
        author: g.type === 'album' ? g.artist : g.type === 'series' ? `${g.files.length} episodes` : '',
        authorUrl: '', pageUrl: '', thumb: '', localThumb: null, preview: '', previewLarge: '',
        duration: 0, width: 0, height: 0, license: 'Your file', licenseUrl: '', credit: false, nc: false, variants: [],
        playlist: { count, unit: UNIT[g.type], folder: g.type },
        group: { id, virtual: !!g.virtual, type: g.type, dir: g.dir, first: g.files[0] ? g.files[0].path : null, album: g.title, artist: g.artist || '', seriesDir: g.series ? g.series.dir : null },
    };
}

// Groups for the current index and folder types, worked out once per scan.
let tagEpoch = 0;
let grouped = { files: null, sig: '', groups: [], member: new Map(), byId: new Map() };
function groupsOf(files, settings) {
    const sig = JSON.stringify([settings.get('folderTypes') || {}, tagEpoch]);
    if (grouped.files === files && grouped.sig === sig) return grouped;
    const { groups, member } = groupFiles(files, typeFor(settings), tagsReader);
    const byId = new Map();
    for (const g of groups) {
        byId.set(groupAsset(g).id, g);
        if (g.seasons) for (const s of g.seasons) byId.set(groupAsset(s).id, s);
    }
    grouped = { files, sig, groups, member, byId };
    return grouped;
}

// groups: on the Folders tab, albums and series show as cards; the files in them only show
// by themselves when the search names them.
// tagsOf(key) (optional): the file's tag names (AI and own), searched like its name;
// tag: only files (and albums / series with a file) that have this tag.
async function search({ query, kind, page, perPage, groups = false, tag = '' }, { settings, tagsOf = null, readTags = null }) {
    const folders = (settings.get('localFolders') || []).filter(Boolean);
    if (!folders.length) return { items: [], total: 0, hasMore: false, noFolders: true };
    const files = visible(await index.get(folders, settings.get('libraryDir')));
    const want = kind === 'texture' ? 'image' : kind;
    const q = words(query || '').split(/\s+/).filter(Boolean);
    const typeOf = typeFor(settings);
    const fits = f => f.kind === want && (!TYPE_KIND[typeOf(f)] || TYPE_KIND[typeOf(f)] === f.kind);
    const tagText = f => (tagsOf ? tagsOf(fileKey(f)).join(' ') : '');
    const matches = (text, f) => q.every(w => words(text).includes(w) || (f && words(tagText(f)).includes(w)));
    const low = String(tag || '').toLowerCase();
    const tagged = f => !low || (tagsOf && tagsOf(fileKey(f)).some(t => t.toLowerCase() === low));
    let list;
    if (groups) {
        if (want === 'audio') readLooseTags(files, settings, readTags);
        const g = groupsOf(files, settings);
        list = g.groups.filter(x => x.kind === want && matches(x.virtual ? x.title : path.relative(path.dirname(x.top), x.dir)) && (!low || x.files.some(tagged)))
            .map(x => () => groupAsset(x));
        list.push(...files.filter(f => fits(f) && (q.length || low || !g.member.has(f.path)) && matches(f.rel, f) && tagged(f)).map(f => () => asset(f, typeOf(f))));
    } else {
        list = files.filter(f => fits(f) && matches(f.rel, f) && tagged(f)).map(f => () => asset(f, typeOf(f)));
    }
    const start = (page - 1) * perPage;
    return { items: list.slice(start, start + perPage).map(make => make()), total: list.length, hasMore: start + perPage < list.length };
}

// What an album, series or season card holds: { title, group, items } (items are cards too:
// tracks, seasons or episodes, in order). readTags(file) (optional): the file's tags, for
// track titles and order.
async function openGroup(key, { settings, readTags = null }) {
    const folders = (settings.get('localFolders') || []).filter(Boolean);
    const files = visible(await index.get(folders, settings.get('libraryDir')));
    const g = groupsOf(files, settings).byId.get(String(key).split(':').pop());
    if (!g) throw new Error('That folder has changed. Search again.');
    if (g.type === 'series') return { title: g.title, group: groupAsset(g), items: g.seasons.map(groupAsset), showName: g.title };
    const typeOf = typeFor(settings);
    const items = g.files.map(f => asset(f, typeOf(f)));
    let title = g.title;
    if (g.type === 'album' && readTags) title = await tagTracks(g, items, readTags) || title;
    if (g.type === 'season') items.forEach(a => { a.author = g.series.title; });
    return { title, group: groupAsset(g), items, ...(g.type === 'season' ? { showName: g.series.title, seasonNumber: g.number } : {}) };
}

// Track titles, artists and order from the files' tags (file names stay the fallback).
// Returns the album name from the tags, if any.
async function tagTracks(g, items, readTags) {
    const tags = await Promise.all(g.files.map(f => readTags(f.path).catch(() => null)));
    const num = v => parseInt(String(v || ''), 10) || 0;
    const order = new Map();
    items.forEach((a, i) => {
        const t = tags[i] || {};
        order.set(a, [num(t.disc), num(t.track) || 1e6, i]);
        if (t.title) a.title = num(t.track) ? `${num(t.track)}. ${t.title}` : t.title;
        a.author = t.artist || t.album_artist || g.artist || a.author;
    });
    items.sort((a, b) => { const x = order.get(a), y = order.get(b); return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; });
    return (tags.find(t => t && t.album) || {}).album || '';
}

// Tags of an album's first track: the card's album and artist names, folder names as fallback.
function withTags(item, t) {
    if (!t || !item.group || item.group.type !== 'album') return item;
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

const fileKey = f => assetKey(NAME, f.kind, idOf(f.path));

// Every file in your folders as a card, newest first, with its date (for AI tagging).
async function allFiles(settings) {
    const folders = (settings.get('localFolders') || []).filter(Boolean);
    if (!folders.length) return [];
    const files = visible(await index.get(folders, settings.get('libraryDir')));
    const typeOf = typeFor(settings);
    return files.filter(f => !TYPE_KIND[typeOf(f)] || TYPE_KIND[typeOf(f)] === f.kind)
        .map(f => ({ asset: asset(f, typeOf(f)), mtime: f.mtime || 0 }));
}

// Keys of the files inside an album, series or season card (from the last scan).
function memberKeys(key) {
    const g = grouped.byId.get(String(key).split(':').pop());
    return g ? g.files.map(fileKey) : [];
}

module.exports = { NAME, KINDS, TYPES, setTagsReader, visible, search, asset, openGroup, withTags, rescan, allFiles, memberKeys, FolderIndex, label: 'Your folders', keyUrl: '' };
