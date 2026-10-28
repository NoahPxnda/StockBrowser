// Stock Browser: Electron main process.
// Runs as a DaVinci Resolve Workflow Integration plugin, or standalone with `electron .`
// (then "Add to timeline" is off, but search, previews, downloads and dragging all work).
const { app, BrowserWindow, ipcMain, shell, dialog, nativeImage, clipboard, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { Settings } = require('./core/settings');
const { Searcher, sourceInfo, resolveAsset, applyNewSourceDefaults, SOURCES, KEY_SETTING } = require('./core/search');
const { Library, migrateIndex, saveGroup, SAVE_DIRS } = require('./core/library');
const { ResolveBridge, DEFAULT_BINS } = require('./core/resolve');
const freesoundAuth = require('./core/freesoundAuth');
const { Normalizer } = require('./core/normalize');
const { applyFilters } = require('./core/filters');
const folderSource = require('./core/sources/folders');
const youtube = require('./core/sources/youtube');
const { YtDlp, qualityLabel, videoIdFromName } = require('./core/ytdlp');
const { testKey } = require('./core/keytest');
const { LocalMedia } = require('./core/localmedia');
const { isLink, resolveLink } = require('./core/links');
const { downloadPlaylist: playlistDownload } = require('./core/playlist');
const { Updater } = require('./core/updater');
const VERSION = require('./package.json').version;
const os = require('os');

const PLUGIN_ID = 'com.noahp.stockbrowser';
const PREVIEW_MAX_BYTES = 30 * 1024 * 1024; // bigger previews (long Archive recordings) play without levelling

let WorkflowIntegration = null;
try {
    WorkflowIntegration = require('./WorkflowIntegration.node');
} catch {
    // Not inside Resolve (or the module is missing): standalone mode.
}

const settings = new Settings();

// The library used to live in Documents\StockLibrary. Its index moves to the new default in
// Videos once; the files stay where they are, so Resolve projects using them keep working.
const OLD_LIBRARY = path.join(os.homedir(), 'Documents', 'StockLibrary');
const NEW_LIBRARY = path.join(app.getPath('videos'), 'Stock Library');
if (path.resolve(settings.get('libraryDir')).toLowerCase() === OLD_LIBRARY.toLowerCase()) {
    try {
        migrateIndex(OLD_LIBRARY, NEW_LIBRARY);
        settings.update({ libraryDir: NEW_LIBRARY });
    } catch { /* keep using the old place */ }
}
applyNewSourceDefaults(settings);
if (!settings.get('klipyCustomer')) settings.update({ klipyCustomer: require('crypto').randomUUID() });

const searcher = new Searcher(settings);
const library = new Library(settings);
// Your music / sound effect corrections win over what the sites say, in every search.
searcher.categoryOverrides = () => library.categoryOverrides();
const bridge = new ResolveBridge(WorkflowIntegration, PLUGIN_ID);
const normalizer = new Normalizer(settings);
const ytdlp = new YtDlp(settings, () => normalizer.ffmpeg().catch(() => null));
const localMedia = new LocalMedia(settings, () => normalizer.ffmpeg(), nativeImage);
// The update address is put into update.json by installer/build.ps1 (copies without one don't update).
const UPDATE_FEED = (() => { try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'update.json'), 'utf8').trim()).feed || ''; } catch { return ''; } })();
const updater = new Updater(settings, { current: VERSION, pluginDir: __dirname, feed: settings.get('updateFeed') || UPDATE_FEED, workDir: path.join(app.getPath('userData'), 'updates') });
const COMPAT_EXT = /\.(webm|ogv|ogg|oga|opus|gif)$/i; // formats Resolve can't open (well); converted with ffmpeg
let ytEarlier = new Map(); // video ID -> files from earlier yt-dlp downloads (refreshed on each search)

// Assets the panel has been shown, by key. The panel only ever sends keys back,
// so download URLs always come from the sites' own responses.
const assets = new Map();
let mainWindow = null;

function remember(items) {
    for (const a of items) assets.set(a.key, a);
    if (assets.size > 5000) {
        for (const k of [...assets.keys()].slice(0, 1000)) assets.delete(k);
    }
}

function assetFor(key) {
    const a = assets.get(key);
    if (!a) throw new Error('That result has expired. Search again.');
    return a;
}

// Adds "downloaded" and "in this project" flags to a list of assets.
// `ready` means the file that goes into Resolve exists (for sounds with normalizing on: the normalized copy).
// Files from your own folders count as "on disk" where they are; they never go into the library.
// YouTube videos found in your yt-dlp folders count as "your file" (never downloaded again).
function libraryStatus(keys) {
    const out = library.status(keys.filter(k => !k.startsWith('folders:')), { normalize: settings.get('normalizeSounds') });
    for (const k of keys) {
        const a = k.startsWith('folders:') && assets.get(k);
        if (a && fs.existsSync(a.localFile)) out[k] = { quality: 'on disk', path: a.localFile, usePath: a.localFile };
        const earlier = !out[k] && k.startsWith('youtube:') && earlierFile(k);
        if (earlier) out[k] = { quality: 'your file', path: earlier, usePath: earlier };
    }
    return out;
}

function poolFresh() {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:poolFresh');
}

// A file with this YouTube video's ID in its name: from the scanned folders, or already in the
// open project's Media Pool.
function earlierFile(key) {
    const [, kind, id] = key.split(':');
    const f = (ytEarlier.get(id) || []).find(x => x.kind === kind && fs.existsSync(x.path));
    if (f) return f.path;
    const fromPool = poolIds().get(id);
    const p = fromPool && fromPool.find(x => x.kind === kind && fs.existsSync(x.path));
    return p ? p.path : null;
}

let poolIdCache = { at: -1, map: new Map() };
function poolIds() {
    const c = bridge.pathCache;
    if (!c) return poolIdCache.map;
    if (poolIdCache.at !== c.at) {
        const map = new Map();
        for (const p of c.map.keys()) {
            const id = videoIdFromName(path.basename(p));
            if (!id) continue;
            const kind = /\.(mp3|m4a|wav|flac|opus|ogg|aiff?)$/i.test(p) ? 'audio' : 'video';
            if (!map.has(id)) map.set(id, []);
            map.get(id).push({ path: p, kind });
        }
        poolIdCache = { at: c.at, map };
    }
    return poolIdCache.map;
}

async function decorate(items) {
    if (items.some(a => a.source === 'youtube')) ytEarlier = youtube.existingFiles(settings, poolFresh);
    const status = libraryStatus(items.map(a => a.key));
    const paths = Object.values(status).map(s => s.usePath).filter(Boolean);
    // From the cached Media Pool map only; when a fresh one is ready the panel is told to update its badges.
    const inProject = new Set((await bridge.inProject(paths, { onFresh: poolFresh }).catch(() => [])).map(p => p.toLowerCase()));
    const fixes = library.categoryOverrides();
    return items.map(a => {
        const s = status[a.key];
        return {
            ...a, downloaded: s ? s.quality : null, ready: !!(s && s.usePath),
            ...(fixes[a.key] ? { category: fixes[a.key] } : {}),
            // Downloaded: the player plays the file on disk instead of streaming the preview.
            ...(s && s.usePath && !a.localFile ? { localFile: s.usePath } : {}),
            inProject: !!(s && s.usePath && inProject.has(s.usePath.toLowerCase())),
        };
    });
}

async function freesoundToken() {
    try {
        return await freesoundAuth.validToken(fetch, settings);
    } catch {
        return null;
    }
}

function progressSender(key) {
    let last = 0;
    return fraction => {
        const now = Date.now();
        if (fraction !== 1 && now - last < 120) return;
        last = now;
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:progress', { key, fraction });
    };
}

// NASA/Archive results get their file list on first use. Not needed when the library already has the file.
async function fullAsset(key) {
    let asset = assetFor(key);
    if (asset.lazy && !library.status([key])[key]) {
        asset = await resolveAsset(asset);
        assets.set(key, asset);
    }
    return asset;
}

// yt-dlp downloads (YouTube, pasted links): the version to download, from the player's choice or
// Settings. Sounds (and links with no picture, e.g. SoundCloud) are always audio only.
function ytdlpVariant(asset, opts = {}) {
    const audioOnly = asset.kind === 'audio' || (asset.source === 'link' && !asset.hasVideo);
    const o = {
        mode: audioOnly ? 'audio' : opts.mode || settings.get('youtubeMode'),
        quality: settings.get('videoQuality'),
        audioFormat: settings.get('youtubeAudioFormat'),
        section: opts.section && opts.section.end > opts.section.start ? opts.section : null,
        cover: settings.get('embedCovers') !== false,
    };
    const label = qualityLabel(o);
    const ext = o.mode === 'audio' ? o.audioFormat : 'mp4';
    // Reuse only the same kind of file: a video-only download is no answer to "video + audio".
    return { quality: label, downloader: 'ytdlp', opts: o, ext, reuseGroup: o.section ? label : `${o.mode}-` };
}

// The asset with the user's music / sound effect correction applied (decides the save folder).
function withCategory(asset) {
    const fix = library.categoryOverrides()[asset.key];
    return fix ? { ...asset, category: fix } : asset;
}

// opts: { mode, section } from the player (yt-dlp downloads only).
async function ensure(key, opts = {}) {
    let asset = withCategory(await fullAsset(key));
    if (asset.playlist) throw new Error('This is a playlist: use “Download all” in its preview.');
    if (asset.source === 'folders') {
        if (!fs.existsSync(asset.localFile)) throw new Error('That file has been moved or deleted.');
        return { asset, path: asset.localFile, quality: 'on disk', reused: true };
    }
    if (asset.ytdlp) {
        const earlier = asset.source === 'youtube' && !opts.section && earlierFile(key);
        if (earlier) return { asset, path: earlier, quality: 'your file', reused: true };
        const variant = ytdlpVariant(asset, opts);
        // An audio-only download of a video goes to Music or Sound Effects, not Videos.
        asset = { ...asset, variants: [variant], ...(variant.opts.mode === 'audio' && asset.kind === 'video' ? { audioOnly: true } : {}) };
    }
    const needsLogin = asset.kind === 'audio' && settings.get('soundQuality') === 'original';
    const token = needsLogin ? await freesoundToken() : null;
    const src = SOURCES[asset.source];
    const result = await library.ensure(asset, {
        onProgress: progressSender(key), authToken: token,
        beforeDownload: src && src.beforeDownload ? a => src.beforeDownload(a, settings.get(KEY_SETTING[a.source]), fetch) : null,
        externalDownload: (v, stem, onProgress) => ytdlp.download(asset.ytdlpUrl || asset.id, stem, v.opts, onProgress),
    });
    // The thumbnail / album cover goes into the file (yt-dlp already does this for its downloads).
    if (!result.reused && !asset.ytdlp && !asset.gif && settings.get('embedCovers') !== false && (asset.kind === 'video' || asset.thumbIsArt)) {
        await normalizer.embedCover(result.path, library.thumbPath(key)).catch(() => false);
    }
    if (COMPAT_EXT.test(result.path)) {
        progressSender(key)(null); // converting: show the bar as busy
        const conv = await library.ensureDerived(key, result, 'compat', (input, stem) => normalizer.convertForResolve(input, stem, asset.kind));
        result.path = conv.path;
    }
    const mode = settings.get('normalizeSounds');
    if (asset.kind === 'audio' && mode && mode !== 'off') {
        progressSender(key)(null); // normalizing: show the bar as busy
        const norm = await library.ensureDerived(key, result, mode, (input, output) => normalizer.normalize(input, output, mode));
        result.path = norm.path;
        result.normalized = mode;
    }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:progress', { key, fraction: 1, done: true, quality: result.quality });
    return { asset, ...result };
}

const playlistFolders = new Map(); // playlist key -> its folder, for "Show folder"

// A whole playlist, into a folder named after it (see core/playlist.js).
async function downloadPlaylist(key, opts = {}) {
    const pl = withCategory(assetFor(key));
    if (!pl.playlist) throw new Error('That isn\'t a playlist.');
    const out = await playlistDownload(pl, opts, {
        library, ytdlp, remember, earlierFile, defaultMode: settings.get('youtubeMode'),
        variantFor: (track, o) => ytdlpVariant(track, o),
        progress: progressSender(key),
    });
    playlistFolders.set(key, out.folder);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:progress', { key, fraction: 1, done: true });
    return out;
}

// Music or sound effect, corrected by the user. See Library.setCategory for when the file moves.
async function setCategory(key, category) {
    const a = assetFor(key);
    if (!['music', 'sfx'].includes(category)) throw new Error('Unknown category.');
    assets.set(key, { ...a, category });
    const s = libraryStatus([key])[key];
    // Your own files (folders, earlier yt-dlp downloads) are never moved, only labelled.
    if (s && ['on disk', 'your file'].includes(s.quality)) {
        library.setCategory(key, category);
        return { downloaded: true, moved: false, ownFile: true };
    }
    const file = s && (s.usePath || s.path);
    const inUse = !!file && (await bridge.inProject([file]).catch(() => [])).length > 0;
    return library.setCategory(key, category, { inUse });
}

function wrap(fn) {
    return async (event, ...args) => {
        try {
            return { ok: true, value: await fn(...args) };
        } catch (e) {
            return { ok: false, error: e.message || String(e) };
        }
    };
}

function registerHandlers() {
    ipcMain.handle('stock:state', wrap(async () => ({
        settings: settings.all(),
        sources: sourceInfo(),
        resolve: await bridge.status(),
        inResolve: !!WorkflowIntegration,
        version: VERSION,
    })));

    ipcMain.handle('stock:resolveStatus', wrap(() => bridge.status()));

    // Hover/player preview for results whose files aren't known yet.
    ipcMain.handle('stock:resolvePreview', wrap(async key => {
        let a = assetFor(key);
        if (a.lazy) {
            a = await resolveAsset(a);
            assets.set(key, a);
        }
        return { preview: a.preview, previewLarge: a.previewLarge, duration: a.duration, width: a.width, height: a.height, title: a.title, lazy: false };
    }));

    // Raw preview audio for the panel's playback levelling (see js/playback.js). Only URLs from
    // the site's own result or the downloaded file can be read. Returns null when too big.
    ipcMain.handle('stock:previewBytes', wrap(async (key, which) => {
        const a = assetFor(key);
        if (which === 'local') {
            const s = libraryStatus([key])[key];
            const file = (s && (s.usePath || s.path)) || a.localFile;
            if (!file || fs.statSync(file).size > PREVIEW_MAX_BYTES) return null;
            return fs.promises.readFile(file);
        }
        return fetchPreview(which === 'previewLarge' ? a.previewLarge || a.preview || await streamOf(a) : a.preview || await streamOf(a));
    }));

    // yt-dlp results (YouTube, pasted links) have no preview file: a direct link to their audio is
    // looked up instead (a few seconds; cached until it expires).
    async function streamOf(a) {
        if (!a.ytdlp || a.playlist || a.preview) return null;
        return (await ytdlp.streamUrl(a.ytdlpUrl || a.id)).url;
    }
    ipcMain.handle('stock:previewStream', wrap(async key => streamOf(assetFor(key))));

    // Site previews, fetched once: the waveform job and the playback right after share the download.
    const recentPreviews = new Map(); // url -> Promise<Buffer|null>
    function fetchPreview(url) {
        if (!/^https:\/\//i.test(url || '')) return Promise.resolve(null);
        if (recentPreviews.has(url)) return recentPreviews.get(url);
        const p = (async () => {
            // YouTube slows down plain downloads of its streams to playback speed; one ranged request isn't.
            const headers = /googlevideo\.com\//.test(url) ? { Range: 'bytes=0-' } : {};
            const res = await fetch(url, { headers, signal: AbortSignal.timeout(30000) });
            if (!res.ok) return null;
            if (Number(res.headers.get('content-length')) > PREVIEW_MAX_BYTES) return null;
            const buf = Buffer.from(await res.arrayBuffer());
            return buf.length > PREVIEW_MAX_BYTES ? null : buf;
        })().catch(() => null);
        recentPreviews.set(url, p);
        while (recentPreviews.size > 12) recentPreviews.delete(recentPreviews.keys().next().value);
        return p;
    }

    // A pasted link: one or two result cards (a YouTube watch link with a playlist gives both).
    ipcMain.handle('stock:resolveLink', wrap(async (text, kind) => {
        if (!isLink(text)) throw new Error('That doesn\'t look like a link.');
        const keys = Object.fromEntries(Object.entries(KEY_SETTING).map(([site, k]) => [site, settings.get(k)]));
        const items = await resolveLink(text, { kind, keys, fetchFn: fetch, ytdlp });
        remember(items);
        return { items: await decorate(items) };
    }));

    ipcMain.handle('stock:setCategory', wrap(setCategory));
    ipcMain.handle('stock:downloadPlaylist', wrap(downloadPlaylist));
    ipcMain.handle('stock:openPlaylistFolder', wrap(key => {
        const f = playlistFolders.get(key);
        if (!f) throw new Error('Download the playlist first.');
        return shell.openPath(f);
    }));

    ipcMain.handle('stock:search', wrap(async params => {
        const result = await searcher.search(params);
        remember(result.items);
        return { ...result, items: await decorate(result.items) };
    }));

    ipcMain.handle('stock:library', wrap(async params => {
        const items = applyFilters(library.list(params), params.filters);
        remember(items);
        return { items: await decorate(items), errors: [], hasMore: false, exhausted: [] };
    }));

    ipcMain.handle('stock:refreshFlags', wrap(async keys => {
        const items = keys.map(k => assets.get(k)).filter(Boolean);
        return (await decorate(items)).map(a => ({ key: a.key, downloaded: a.downloaded, ready: a.ready, inProject: a.inProject }));
    }));

    ipcMain.handle('stock:saveSettings', wrap(patch => {
        if (Object.values(KEY_SETTING).some(k => k in patch && patch[k] !== settings.get(k))) searcher.cache.clear();
        if ('localFolders' in patch) { folderSource.rescan(); youtube.rescanExisting(); }
        if ('ffmpegPath' in patch) normalizer.bin = null;
        if ('ytdlpPath' in patch) ytdlp.bin = null;
        return settings.update(patch);
    }));

    ipcMain.handle('stock:download', wrap(async (key, opts) => {
        const r = await ensure(key, opts);
        return { path: r.path, quality: r.quality, reused: r.reused, normalized: r.normalized || null };
    }));

    // An audio-only download of a video is a sound in Resolve.
    const resolveKind = r => (r.asset.audioOnly ? 'audio' : r.asset.kind);

    // The Media Pool bin for this clip (Settings -> Where files go): per type, or the bin that's open,
    // for every project or only this one.
    async function binFor(asset) {
        const group = asset.gif ? 'gif' : saveGroup(asset);
        const st = await bridge.status().catch(() => ({}));
        const own = st.projectId && (settings.get('projectBins') || {})[st.projectId];
        const cfg = own || { bins: settings.get('poolBins') || {}, current: !!settings.get('poolBinsCurrent') };
        if (cfg.current) return '';
        return ((cfg.bins || {})[group] || '').trim() || DEFAULT_BINS[group];
    }

    ipcMain.handle('stock:addToTimeline', wrap(async (key, opts) => {
        const r = await ensure(key, opts);
        const part = opts && opts.part && opts.part.end > opts.part.start ? opts.part : null;
        const placed = await bridge.addToTimeline(r.path, resolveKind(r), r.asset.duration, { movePlayhead: settings.get('movePlayhead'), bin: await binFor(r.asset), part });
        library.markUsed(key);
        return { ...placed, reused: r.reused, quality: r.quality };
    }));

    ipcMain.handle('stock:importToPool', wrap(async (key, opts) => {
        const r = await ensure(key, opts);
        const placed = await bridge.importOnly(r.path, resolveKind(r), { bin: await binFor(r.asset) });
        library.markUsed(key);
        return { ...placed, reused: r.reused, quality: r.quality };
    }));

    ipcMain.handle('stock:showInFolder', wrap(key => {
        const s = libraryStatus([key])[key];
        if (!s) throw new Error('Not downloaded yet.');
        shell.showItemInFolder(s.usePath || s.path);
    }));

    ipcMain.handle('stock:openExternal', wrap(url => {
        if (!/^https:\/\//i.test(url)) throw new Error('Only web links can be opened.');
        return shell.openExternal(url);
    }));

    ipcMain.handle('stock:chooseLibraryDir', wrap(async () => {
        const r = await dialog.showOpenDialog(mainWindow, {
            title: 'Choose the stock library folder', defaultPath: settings.get('libraryDir'),
            properties: ['openDirectory', 'createDirectory'],
        });
        if (r.canceled || !r.filePaths[0]) return settings.all();
        return settings.update({ libraryDir: r.filePaths[0] });
    }));

    ipcMain.handle('stock:addLocalFolder', wrap(async () => {
        const r = await dialog.showOpenDialog(mainWindow, { title: 'Add a folder to search', properties: ['openDirectory'] });
        if (r.canceled || !r.filePaths[0]) return settings.all();
        const list = settings.get('localFolders') || [];
        if (list.some(f => f.toLowerCase() === r.filePaths[0].toLowerCase())) return settings.all();
        youtube.rescanExisting();
        return settings.update({ localFolders: [...list, r.filePaths[0]] });
    }));

    ipcMain.handle('stock:rescanFolders', wrap(() => { folderSource.rescan(); youtube.rescanExisting(); }));

    // Where files go (Settings). group: video | sfx | music | image; null path = back to the default.
    ipcMain.handle('stock:chooseSaveDir', wrap(async (group, reset) => {
        const dirs = { ...(settings.get('saveDirs') || {}) };
        if (reset) {
            dirs[group] = '';
        } else {
            const current = dirs[group] || path.join(settings.get('libraryDir'), SAVE_DIRS[group]);
            const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose where to save', defaultPath: current, properties: ['openDirectory', 'createDirectory'] });
            if (r.canceled || !r.filePaths[0]) return settings.all();
            dirs[group] = r.filePaths[0];
        }
        return settings.update({ saveDirs: dirs });
    }));

    ipcMain.handle('stock:testKey', wrap((site, key) => testKey(site, key)));

    // Waveform + loudness / thumbnail for a file on disk (your folders, downloads), made in the
    // background so the panel never has to load big files itself.
    const fileOf = key => {
        const a = assetFor(key);
        const s = libraryStatus([key])[key];
        const f = (s && (s.usePath || s.path)) || a.localFile;
        return f && fs.existsSync(f) ? { file: f, kind: a.kind } : null;
    };
    ipcMain.handle('stock:localWave', wrap(async key => { const f = fileOf(key); return f ? localMedia.wave(f.file) : null; }));
    // A site's sound: the card's waveform comes from the site's own waveform picture when it has
    // one (Freesound: a few KB instead of the whole preview); otherwise, and for the loudness when
    // you play it, the preview is fetched and decoded here (not in the panel).
    const previewLevel = async key => {
        const a = assetFor(key);
        const url = a.preview || await streamOf(a).catch(() => null);
        return url ? localMedia.previewWave(key, () => fetchPreview(url)) : null;
    };
    ipcMain.handle('stock:previewWave', wrap(async key => {
        const a = assetFor(key);
        if (a.peaks) return { peaks: a.peaks, gainDb: null }; // sent with the result (Jamendo)
        const img = a.waveImage || (/^https:\/\/cdn\.freesound\.org\/displays\//i.test(a.thumb || '') ? a.thumb : '');
        if (img) {
            const w = await localMedia.imageWave(key, async () => {
                const res = await fetch(img, { signal: AbortSignal.timeout(15000) });
                return res.ok ? Buffer.from(await res.arrayBuffer()) : null;
            }).catch(() => null);
            if (w) return w;
        }
        return previewLevel(key);
    }));
    ipcMain.handle('stock:previewLevel', wrap(async key => previewLevel(key)));
    ipcMain.handle('stock:localThumb', wrap(async key => { const f = fileOf(key); return f ? localMedia.thumb(f.file, f.kind) : null; }));

    // ffmpeg / yt-dlp found? Plain words for Settings.
    ipcMain.handle('stock:toolStatus', wrap(async () => {
        normalizer.bin = null;
        ytdlp.bin = null;
        return { ffmpeg: await normalizer.status(), ytdlp: await ytdlp.status() };
    }));

    ipcMain.handle('stock:updateYtdlp', wrap(() => ytdlp.update()));

    // Credits for the clips on the current Resolve timeline that came from this panel.
    ipcMain.handle('stock:timelineCredits', wrap(async () => {
        const { timeline, files } = await bridge.timelineFiles();
        const used = library.assetsForPaths(files);
        // Earlier yt-dlp downloads on the timeline count too.
        const ids = new Map();
        for (const [id, list] of ytEarlier) for (const f of list) ids.set(path.normalize(f.path).toLowerCase(), id);
        const fromYt = files.map(f => ids.get(path.normalize(f).toLowerCase())).filter(Boolean)
            .map(id => ({ title: `YouTube video ${id}`, author: '', source: 'youtube', license: 'see YouTube', pageUrl: `https://www.youtube.com/watch?v=${id}`, credit: true }));
        const list = [...used, ...fromYt].map(a => ({
            title: a.title, author: a.author || '', site: (SOURCES[a.source] || {}).label || (a.source === 'link' ? a.site || 'Web link' : a.source),
            license: a.license, link: a.pageUrl || '', credit: !!a.credit,
        })).sort((x, y) => Number(y.credit) - Number(x.credit) || x.title.localeCompare(y.title));
        return { timeline, list, otherClips: files.length - used.length - fromYt.length };
    }));

    ipcMain.handle('stock:checkUpdate', wrap(force => updater.check({ force: !!force })));
    ipcMain.handle('stock:installUpdate', wrap(() => updater.install(f => {
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:updateProgress', f);
    })));

    ipcMain.handle('stock:copyText', wrap(text => { clipboard.writeText(String(text)); }));

    ipcMain.handle('stock:openLibraryFolder', wrap(() => {
        fs.mkdirSync(settings.get('libraryDir'), { recursive: true });
        return shell.openPath(settings.get('libraryDir'));
    }));

    ipcMain.handle('stock:freesoundLogin', wrap(freesoundLogin));
    ipcMain.handle('stock:freesoundLogout', wrap(() => settings.update({ freesoundToken: null })));

    // Drag and drop must start synchronously from the drag gesture, so the file has to be on disk already.
    ipcMain.on('stock:startDrag', (event, key) => {
        const s = libraryStatus([key])[key];
        if (!s || !s.usePath) return;
        event.sender.startDrag({ file: s.usePath, icon: dragIcon(key) });
        library.markUsed(key); // it may now be in a project: never move its file
    });
}

let fallbackIcon = null;
function dragIcon(key) {
    const a = assets.get(key);
    const thumb = library.thumbPath(key) || (a && a.localThumb);
    if (thumb) {
        const img = nativeImage.createFromPath(thumb);
        if (!img.isEmpty()) return img.resize({ width: 96 });
    }
    if (!fallbackIcon) fallbackIcon = nativeImage.createFromPath(path.join(__dirname, 'img', 'drag.png'));
    return fallbackIcon;
}

function freesoundLogin() {
    const clientId = settings.get('freesoundClientId');
    const secret = settings.get('freesoundKey');
    if (!clientId || !secret) throw new Error('Enter your Freesound client ID and API key first.');
    return new Promise((resolve, reject) => {
        // A fresh, throwaway session every time: a failed attempt can't leave Freesound stuck on its error page.
        const win = new BrowserWindow({
            width: 720, height: 780, parent: mainWindow, modal: true, title: 'Log in to Freesound', autoHideMenuBar: true,
            webPreferences: { partition: `freesound-login-${Date.now()}` },
        });
        let finished = false;
        const fail = message => {
            if (finished) return;
            finished = true;
            reject(new Error(message));
            win.close();
        };
        const check = async url => {
            const err = freesoundAuth.errorFromUrl(url);
            if (err) return fail(err);
            const code = freesoundAuth.codeFromUrl(url);
            if (!code || finished) return;
            finished = true;
            try {
                const tok = await freesoundAuth.exchangeCode(fetch, { clientId, clientSecret: secret, code });
                settings.update({ freesoundToken: tok });
                resolve(settings.all());
            } catch (e) {
                reject(e);
            } finally {
                win.close();
            }
        };
        win.webContents.on('will-redirect', (e, url) => check(url));
        win.webContents.on('did-navigate', (e, url) => check(url));
        // Freesound's "Oops! there were some errors..." page (an unknown client ID, mostly) never redirects:
        // read it and say what to fix instead of leaving the user on it.
        win.webContents.on('did-finish-load', async () => {
            const text = await win.webContents.executeJavaScript('document.body ? document.body.innerText : ""').catch(() => '');
            const why = freesoundAuth.errorFromPage(win.webContents.getURL(), text);
            if (why) fail(why);
        });
        win.on('closed', () => { if (!finished) { finished = true; reject(new Error('Login window was closed.')); } });
        win.loadURL(freesoundAuth.authorizeUrl(clientId));
    });
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1180, height: 800, minWidth: 560, minHeight: 420,
        useContentSize: true, backgroundColor: '#1b1b1d', title: 'Stock Browser',
        webPreferences: { preload: path.join(__dirname, 'preload.js') },
    });
    mainWindow.setMenu(null);
    mainWindow.on('close', () => app.quit());
    mainWindow.loadFile('index.html');
    // Links inside the panel open in the normal browser, never inside the plugin.
    mainWindow.webContents.setWindowOpenHandler(({ url }) => {
        if (/^https:\/\//i.test(url)) shell.openExternal(url);
        return { action: 'deny' };
    });
    mainWindow.webContents.on('will-navigate', e => e.preventDefault());
    // YouTube's embedded player refuses to play without a referrer, and file:// pages send none.
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube-nocookie.com/*'] }, (d, cb) => {
        d.requestHeaders.Referer = 'https://stockbrowser.app/';
        cb({ requestHeaders: d.requestHeaders });
    });
}

app.whenReady().then(() => {
    youtube.existingFiles(settings); // start looking for earlier yt-dlp downloads right away
    registerHandlers();
    createWindow();
});

app.on('window-all-closed', () => app.quit());

app.on('before-quit', () => {
    if (WorkflowIntegration && bridge.resolve) {
        try { WorkflowIntegration.CleanUp(); } catch { /* quitting anyway */ }
    }
});
