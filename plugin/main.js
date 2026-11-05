// Stock Browser: Electron main process.
// Runs as a DaVinci Resolve Workflow Integration plugin, or standalone with `electron .`
// (then "Add to timeline" is off, but search, previews, downloads and dragging all work).
const { app, BrowserWindow, ipcMain, shell, dialog, nativeImage, clipboard, session, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { Settings } = require('./core/settings');
const { Searcher, sourceInfo, resolveAsset, applyNewSourceDefaults, SOURCES, KEY_SETTING } = require('./core/search');
const { Library, migrateIndex, saveGroup, SAVE_DIRS } = require('./core/library');
const { usageText } = require('./core/usage');
const { uiScale } = require('./core/uiscale');
const { isMusic } = require('./core/sources/common');
const { ResolveBridge, DEFAULT_BINS } = require('./core/resolve');
const freesoundAuth = require('./core/freesoundAuth');
const { Normalizer, soundSettings, modeKey } = require('./core/normalize');
const { Converter, chooseProfile } = require('./core/convert');
const { Conversions } = require('./core/conversions');
const { applyFilters } = require('./core/filters');
const Actions = require('./core/actions');
const folderSource = require('./core/sources/folders');
const youtube = require('./core/sources/youtube');
const { YtDlp, qualityLabel, videoIdFromName, youtubeStem, isVideoOnlyName } = require('./core/ytdlp');
const { throwIfCancelled, cancelledError } = require('./core/cancel');
const { testKey } = require('./core/keytest');
const { LocalMedia } = require('./core/localmedia');
const { groupCover, coverCandidates, albumExists } = require('./core/covers');
const { planOrganize, applyProposal, organizeInfo, askRefine, refinePlan, WHAT_IS_SENT } = require('./core/organize');
const groupEdit = require('./core/groupedit');
const { PreviewCache } = require('./core/previewcache');
const { isLink, resolveLink } = require('./core/links');
const { downloadPlaylist: playlistDownload, listTracks, trackStem } = require('./core/playlist');
const { Updater } = require('./core/updater');
const { Tags } = require('./core/tags');
const { Tagger } = require('./core/tagger');
const { MusicInfo } = require('./core/musicinfo');
const { ModelFiles } = require('./core/aimodels');
const ai = require('./core/ai');
const { DevLog } = require('./core/devlog');
const { Assistant } = require('./core/assistant');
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
// AI and own tags (Settings → AI): searched like names, and the Tag filter, in the Library and your folders.
const tags = new Tags(settings);
const tagNames = key => {
    const names = tags.shown(key).map(t => t.name);
    const f = folderSource.franchiseTagOf(key); // the franchise tag is worked out from the groups, never stored
    if (f && !names.some(n => n.toLowerCase() === f.toLowerCase())) names.push(f);
    return names;
};
const { TvInfo } = require('./core/tvinfo');
const { episodeNumber } = require('./core/foldergroups');
const tv = new TvInfo({ cacheDir: () => localMedia.cacheDir(), fetchFn: (...a) => fetch(...a) });
const assistant = new Assistant({ library, tags, settings, groups: () => folderSource.groupList(settings), sources: () => sourceInfo(), tv });
searcher.tagsOf = tagNames;
const bridge = new ResolveBridge(WorkflowIntegration, PLUGIN_ID);
const normalizer = new Normalizer(settings);
const converter = new Converter(normalizer, () => path.join(settings.get('libraryDir')));
const conversions = new Conversions(() => path.join(settings.get('libraryDir')));
const ytdlp = new YtDlp(settings, () => normalizer.ffmpeg().catch(() => null));
const localMedia = new LocalMedia(settings, () => normalizer.ffmpeg(), nativeImage);
// Music tags (album, genre, year) of your own files: cached ones are used at once, loose tracks are read in the background.
folderSource.setTagsReader(f => localMedia.cachedTags(f));
searcher.readTags = f => localMedia.tags(f);
// Developer log (core/devlog.js): errors, slow calls and memory, in <userData>/logs/dev.log.
const devlog = new DevLog(path.join(app.getPath('userData'), 'logs'));
process.on('uncaughtException', e => devlog.error('app', `uncaught: ${e && e.stack || e}`));
process.on('unhandledRejection', e => devlog.error('app', `unhandled rejection: ${e && e.stack || e}`));
devlog.checks = settings.get('devMode') == null ? !app.isPackaged : !!settings.get('devMode');
const musicInfo = new MusicInfo({ cacheFile: path.join(app.getPath('userData'), 'music-info.json'), getKey: () => settings.get('lastfmKey') || '' });
const tagger = new Tagger({
    log: devlog,
    settings, library, tags, localMedia, folderSource, nativeImage,
    makeClient: () => new ai.AiClient(ai.connection(settings)),
    musicInfo,
});
const modelFiles = new ModelFiles(path.join(app.getPath('userData'), 'ai-models'));
// Previews fetched ahead for every result, on disk for a day (see core/previewcache.js).
const previewCache = new PreviewCache(path.join(app.getPath('userData'), 'preview-cache'), { maxFileBytes: PREVIEW_MAX_BYTES });
ytdlp.useStreamFile(path.join(app.getPath('userData'), 'preview-cache', 'links.json'));
ytdlp.onBotCheck = until => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:ytdlpNotice', { botCheckUntil: until });
};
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
    const out = library.status(keys.filter(k => !k.startsWith('folders:')), { normalize: modeKey(settings.get('normalizeSounds'), settings.get('soundAdvanced')) });
    for (const k of keys) {
        const a = k.startsWith('folders:') && assets.get(k);
        if (a && fs.existsSync(a.localFile)) out[k] = { quality: 'on disk', path: a.localFile, usePath: a.localFile };
        // The same kind of file a download would make (video with sound by default), so dragging a card
        // never picks a silent video-only file that Download would have skipped.
        const earlier = !out[k] && k.startsWith('youtube:') && earlierFile(k, settings.get('youtubeMode'));
        if (earlier) out[k] = { quality: 'your file', path: earlier, usePath: earlier };
    }
    return out;
}

function poolFresh() {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:poolFresh');
}

// A file with this YouTube video's ID in its name: from the scanned folders, or already in the
// open project's Media Pool. mode 'av' / 'video': only files with / without sound count; none: any.
function earlierFile(key, mode) {
    const [, kind, id] = key.split(':');
    const fits = x => x.kind === kind && (!mode || kind !== 'video' || !!x.videoOnly === (mode === 'video')) && fs.existsSync(x.path);
    const f = (ytEarlier.get(id) || []).find(fits);
    if (f) return f.path;
    const fromPool = poolIds().get(id);
    const p = fromPool && fromPool.find(fits);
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
            map.get(id).push({ path: p, kind, videoOnly: kind === 'video' && isVideoOnlyName(path.basename(p)) });
        }
        poolIdCache = { at: c.at, map };
    }
    return poolIdCache.map;
}

// A track inside an album wears the cover chosen for that album, on every page (search, collections, the album itself).
function trackCover(a, covers) {
    if (!(a.source === 'folders' && a.kind === 'audio' && !a.playlist && a.localFile)) return null;
    const id = folderSource.albumIdOf(a.localFile);
    const c = id && covers[id];
    return c && fs.existsSync(c) ? { localThumb: c, thumbIsArt: true } : null;
}

// The tags a card shows: its own, or for an album / series card the ones most of its files have.
function tagsFor(a) {
    const fr = a.source === 'folders' ? (a.group ? a.group.tag : folderSource.franchiseTagOf(a.key)) : '';
    const first = fr ? [{ name: fr, ai: false, franchise: true }] : [];
    const rest = tagsForOwn(a).filter(t => !fr || t.name.toLowerCase() !== fr.toLowerCase());
    return [...first, ...rest];
}
function tagsForOwn(a) {
    if (!(a.group && a.source === 'folders')) return tags.shown(a.key);
    const count = new Map();
    for (const k of folderSource.memberKeys(a.key)) {
        for (const t of tags.shown(k)) {
            const c = count.get(t.name.toLowerCase()) || { ...t, n: 0 };
            c.n++;
            c.ai = c.ai && t.ai;
            count.set(t.name.toLowerCase(), c);
        }
    }
    return [...count.values()].sort((x, y) => y.n - x.n).slice(0, 6).map(({ name, ai: isAi }) => ({ name, ai: isAi }));
}

async function decorate(items) {
    if (items.some(a => a.source === 'youtube')) ytEarlier = youtube.existingFiles(settings, poolFresh);
    const status = libraryStatus(items.map(a => a.key));
    const paths = Object.values(status).map(s => s.usePath).filter(Boolean);
    // From the cached Media Pool map only; when a fresh one is ready the panel is told to update its badges.
    const inProject = new Set((await bridge.inProject(paths, { onFresh: poolFresh }).catch(() => [])).map(p => p.toLowerCase()));
    const fixes = library.categoryOverrides();
    const covers = settings.get('coverOverrides') || {};
    return items.map(a => {
        const s = status[a.key];
        return {
            ...a, downloaded: s ? s.quality : null, ready: !!(s && s.usePath), aiTags: tagsFor(a),
            ...(fixes[a.key] ? { category: fixes[a.key] } : {}),
            ...(trackCover(a, covers) || {}),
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

// Running downloads by key, so the panel can cancel them (kills yt-dlp / the fetch, removes the half file).
const cancels = new Map();

// Runs fn(signal) under the key's cancel switch; a second caller for the same key shares it.
async function cancellable(key, fn) {
    const own = !cancels.has(key);
    if (own) cancels.set(key, new AbortController());
    const ctl = cancels.get(key);
    try {
        return await fn(ctl.signal);
    } finally {
        if (own) cancels.delete(key);
    }
}

// "This costs money": shown once per item that isn't in the library yet. The licensed file is kept,
// so the same item is never paid for twice.
async function confirmPaid(asset) {
    const site = (SOURCES[asset.source] || {}).label || asset.source;
    const r = await dialog.showMessageBox(mainWindow, {
        type: 'question', buttons: [`License and download`, 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
        title: `Paid image from ${site}`, message: `License “${asset.title.slice(0, 80)}” from ${site}?`,
        detail: `This uses one licence on your own ${site} account and may cost money (your API plan decides how much). The file is saved in your library, so it is never paid for twice.`,
    });
    return r.response === 0;
}

// opts: { mode, section } from the player (yt-dlp downloads only).
function ensure(key, opts) {
    return cancellable(key, signal => ensureFile(key, opts, signal));
}

async function ensureFile(key, opts, signal) {
    opts = opts || {};
    let asset = withCategory(await fullAsset(key));
    if (asset.playlist) throw new Error('This is a playlist: use “Download all” in its preview.');
    if (asset.source === 'folders') {
        if (!fs.existsSync(asset.localFile)) throw new Error('That file has been moved or deleted.');
        return { asset, path: asset.localFile, quality: 'on disk', reused: true };
    }
    let stem;
    if (asset.ytdlp) {
        // A file found by its name only counts when the library doesn't know this video (e.g. after a
        // reinstall); otherwise the library picks the file, so a different quality is still downloaded.
        const variant = ytdlpVariant(asset, opts);
        const earlier = asset.source === 'youtube' && !opts.section && !library.status([key])[key] && earlierFile(key, variant.opts.mode);
        if (earlier) return { asset, path: earlier, quality: 'your file', reused: true };
        // An audio-only download of a video goes to Music or Sound Effects, not Videos.
        asset = { ...asset, variants: [variant], ...(variant.opts.mode === 'audio' && asset.kind === 'video' ? { audioOnly: true } : {}) };
        if (asset.inPlaylist) {
            // Picked inside an opened playlist: into the playlist's folder, like "Download all".
            const folder = path.join(library.saveDir(asset), asset.inPlaylist.name);
            await playlistFolderReady(asset.inPlaylist.key, folder);
            const o = variant.opts;
            stem = o.section || o.mode === 'video' ? youtubeStem(folder, { ...asset, id: asset.inPlaylist.fileId }, o) : trackStem(folder, asset);
        } else if (asset.source === 'youtube') stem = youtubeStem(path.join(library.saveDir(asset), 'youtube'), asset, variant.opts);
    }
    const needsLogin = asset.kind === 'audio' && settings.get('soundQuality') === 'original';
    const token = needsLogin ? await freesoundToken() : null;
    const src = SOURCES[asset.source];
    // Paid items: ask once before spending money, but only when the library doesn't already have the file.
    if (asset.paid && !library.findExisting(asset, library.chooseVariant(asset)) && !(await confirmPaid(asset))) throw cancelledError();
    const result = await library.ensure(asset, {
        licenseDownload: src && src.license ? a => src.license(a, { key: settings.get(KEY_SETTING[a.source]), fetchFn: fetch, settings }) : null,
        onProgress: progressSender(key), authToken: token, stem, signal,
        beforeDownload: src && src.beforeDownload ? a => src.beforeDownload(a, settings.get(KEY_SETTING[a.source]), fetch) : null,
        externalDownload: (v, stem, onProgress, sig) => ytdlp.download(asset.ytdlpUrl || asset.id, stem, v.opts, onProgress, sig),
    });
    throwIfCancelled(signal);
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
        // Other Advanced numbers make their own copy; copies made with earlier numbers stay for those.
        const norm = await library.ensureDerived(key, result, modeKey(mode, settings.get('soundAdvanced')), (input, output) => normalizer.normalize(input, output, mode));
        result.path = norm.path;
        result.normalized = mode;
    }
    // A fresh video that should have sound but doesn't: the panel says so, so it isn't taken for a broken download.
    const wantsSound = asset.kind === 'video' && !asset.audioOnly && !asset.gif && !(asset.ytdlp && asset.variants[0].opts.mode === 'video');
    if (!result.reused && wantsSound && await normalizer.hasAudio(result.path) === false) result.silent = true;
    tagger.refresh(); // new downloads are tagged first
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:progress', { key, fraction: 1, done: true, quality: result.quality });
    return { asset, ...result };
}

const playlistFolders = new Map(); // playlist key -> its folder, for "Show folder"
const playlistTracks = new Map();  // playlist key -> { title, keys } once opened (yt-dlp takes a few seconds)

// The folder exists, with the playlist's cover as folder.jpg (Windows shows it as the folder's picture).
async function playlistFolderReady(plKey, folder) {
    fs.mkdirSync(folder, { recursive: true });
    playlistFolders.set(plKey, folder);
    const pl = assets.get(plKey);
    const cover = path.join(folder, 'folder.jpg');
    const url = pl && (pl.thumbLarge || pl.thumb);
    if (url && !fs.existsSync(cover)) await library.download(url, cover, {}).catch(() => {});
}

// An album, series or season from your folders: covers come from the folder, the first track,
// or (when switched on) MusicBrainz.
function folderCover(group) {
    return groupCover(group, { localMedia, online: !!settings.get('onlineCovers'), fetchFn: fetch, cacheDir: localMedia.cacheDir(), custom: g => { const c = settings.get('coverOverrides') || {}; return c[g.id] || (g.firstAlbumId && c[g.firstAlbumId]); } });
}

// The picture behind "Find covers online", "Choose a picture" or "Paste" as a data address, so the cover editor can
// crop it (a picture from another site could not be drawn onto a canvas). how: 'pick' | 'paste' | 'url'. undefined = cancelled.
const COVER_HOSTS = /^https:\/\/(coverartarchive\.org|archive\.org|[\w.-]+\.archive\.org|static\.tvmaze\.com|(i|img)\.ytimg\.com|[\w-]+\.mzstatic\.com|[\w-]+\.dzcdn\.net|[\w-]+\.steamstatic\.com|[\w-]+\.theaudiodb\.com|lastfm\.freetls\.fastly\.net|lastfm[\w-]*\.akamaized\.net)\//i;
async function coverImage(how, arg) {
    let buf, type = 'image/jpeg';
    if (how === 'pick') {
        const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose a cover picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
        if (r.canceled || !r.filePaths[0]) return undefined;
        const ext = path.extname(r.filePaths[0]).slice(1).toLowerCase();
        type = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
        buf = fs.readFileSync(r.filePaths[0]);
    } else if (how === 'paste') {
        const img = clipboard.readImage();
        if (img.isEmpty()) throw new Error('There is no picture on the clipboard. Copy one first.');
        buf = img.toPNG(); type = 'image/png';
    } else if (how === 'url') {
        if (!COVER_HOSTS.test(String(arg))) throw new Error('That is not a cover address.');
        const res = await fetch(arg, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error('That cover could not be downloaded.');
        type = (res.headers.get('content-type') || 'image/jpeg').split(';')[0];
        buf = Buffer.from(await res.arrayBuffer());
    } else throw new Error('Unknown cover source.');
    return `data:${type};base64,${buf.toString('base64')}`;
}

// "Change cover" on an album / series card: a picture from a file dialog, or from the clipboard.
// The picture is copied into the panel's own cover folder (so it survives the original moving).
// how: 'pick' | 'paste' | 'clear'. Returns the new cover path (null after 'clear').
async function setGroupCover(key, how, arg) {
    const g = assetFor(key).group;
    if (!g || !g.id) throw new Error('Only albums, series and seasons have a cover.');
    const all = { ...(settings.get('coverOverrides') || {}) };
    const dir = path.join(app.getPath('userData'), 'covers');
    let out = null;
    if (how === 'pick') {
        const r = await dialog.showOpenDialog(mainWindow, { title: 'Choose a cover picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
        if (r.canceled || !r.filePaths[0]) return undefined;
        fs.mkdirSync(dir, { recursive: true });
        out = path.join(dir, `${g.id}-${Date.now()}${path.extname(r.filePaths[0]).toLowerCase()}`);
        fs.copyFileSync(r.filePaths[0], out);
    } else if (how === 'url') {
        if (!COVER_HOSTS.test(String(arg))) throw new Error('That is not a cover address.');
        const res = await fetch(arg, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error('That cover could not be downloaded.');
        fs.mkdirSync(dir, { recursive: true });
        out = path.join(dir, `${g.id}-${Date.now()}.jpg`);
        fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
    } else if (how === 'data') {
        // A picture already cropped in the cover editor (a PNG / JPEG data address).
        const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(arg));
        if (!m) throw new Error('That picture could not be read.');
        fs.mkdirSync(dir, { recursive: true });
        out = path.join(dir, `${g.id}-${Date.now()}.${m[1] === 'png' ? 'png' : 'jpg'}`);
        fs.writeFileSync(out, Buffer.from(m[2], 'base64'));
    } else if (how === 'paste') {
        const img = clipboard.readImage();
        if (img.isEmpty()) throw new Error('There is no picture on the clipboard. Copy one first.');
        fs.mkdirSync(dir, { recursive: true });
        out = path.join(dir, `${g.id}-${Date.now()}.png`);
        fs.writeFileSync(out, img.toPNG());
    }
    if (all[g.id]) fs.rmSync(all[g.id], { force: true });
    if (out) all[g.id] = out; else delete all[g.id];
    settings.update({ coverOverrides: all });
    return how === 'clear' ? await folderCover(g).catch(() => null) : out;
}

// Album cards show the album and artist from the first track's tags (folder names otherwise).
// Genre chips and year come from the album cache only; an unknown album is looked up in the background
// and shows up on the next search.
async function folderCards(items) {
    return Promise.all(items.map(async a => {
        if (!(a.group && a.group.type === 'album' && a.group.first)) return a;
        const card = folderSource.withTags(a, await localMedia.tags(a.group.first).catch(() => null));
        const info = musicInfo.albumCached(card.author, card.title);
        if (info) return { ...card, albumInfo: { genres: info.genres, year: info.year } };
        musicInfo.albumQueue(card.author, card.title);
        return card;
    }));
}

// "Organize with AI": which series are one show, which loose videos are clips of a show, which loose tracks are on
// one album, which sounds form a pack. The AI answers with names only; they are kept in settings (groupOverrides)
// and the cards are built from them. No file is touched. redo: forget the earlier answers and ask again.
// scope: 'all' | 'video' (franchises, OVAs, clips) | 'music' (albums, sound packs). With redo, only that scope's
// earlier answers are forgotten; the other scope stays as it is.
const SCOPE_KEYS = { video: ['shows', 'clips', 'kinds', 'episodeSeasons', 'seasons'], music: ['albums', 'packs', 'franchise'], all: ['shows', 'clips', 'kinds', 'episodeSeasons', 'seasons', 'albums', 'packs', 'franchise'] };
// Step 1 only asks and PROPOSES (nothing changes); step 2 (organizeApply) writes the ticked proposals.
const organizePlans = new Map();
let organizeCtl = null;
// unsingle: also ask about files you ungrouped. reaskAll: ask again about loose files asked before (no answer is forgotten).
async function organizePlan({ redo = false, scope = 'all', notes = '', rules = null, unsingle = false, reaskAll = false } = {}) {
    if (!settings.get('aiProvider')) throw new Error('Connect an AI first (Settings → AI tagging).');
    if (organizeCtl) throw new Error('Organize is already running.');
    if (!SCOPE_KEYS[scope]) scope = 'all';
    const client = new ai.AiClient(ai.connection(settings));
    const input = await folderSource.organizeInput(settings, { fresh: redo, forget: SCOPE_KEYS[scope], unsingle, scope });
    organizeCtl = new AbortController();
    try {
        const r = await planOrganize(client, input, {
            scope, notes, rules, signal: organizeCtl.signal,
            asked: redo || reaskAll ? null : new Set(settings.get('aiOrganizeAsked') || []),
            reask: new Set(input.unsingled || []),
            checkAlbum: (album, artist) => musicInfo.albumCached(artist, album) ? true : albumExists({ album, artist }),
            onProgress: p => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:organizeProgress', p); },
        });
        const id = String(Date.now());
        organizePlans.clear();
        organizePlans.set(id, { proposals: r.proposals, redo, scope, notes, unsingled: input.unsingled || [], series: input.series, seasonDirs: input.seasonDirs, themeFiles: r.themeFiles, asked: r.asked });
        return { id, proposals: lightOf(r.proposals), unsure: r.unsure, themes: r.themes, skipped: r.skipped, alreadyAsked: r.alreadyAsked, left: r.left, autoAudio: input.autoAudio || [], sent: WHAT_IS_SENT };
    } finally { organizeCtl = null; }
}

// What the dialog needs of a proposal (the file lists stay here, for organizeApply).
const lightOf = proposals => proposals.map(({ id, type, name, artist, items, more, count, low, big, checked, tree, why, franchise, tag, regroup, existing, from }) => ({ id, type, name, artist, items, more, count, low, big, checked, tree, why, franchise, tag, regroup, existing, from }));

// The reply box under the result: "move the OVAs into Naruto". names: the row names as the user edited them
// (applied first, so the AI sees them). Only the stored proposals change; nothing is written until Accept.
let refining = false;
async function organizeRefine({ id, text = '', names = {} } = {}) {
    const plan = organizePlans.get(id);
    if (!plan) throw new Error('That list is out of date. Run Organize again.');
    const ask = String(text || '').trim();
    if (!ask) throw new Error('Type what you want changed first.');
    if (refining || organizeCtl) throw new Error('Organize is already running.');
    for (const p of plan.proposals) { const n = String((names || {})[p.id] || '').trim().slice(0, 120); if (n) p.name = n; }
    refining = true;
    try {
        const ops = await askRefine(new ai.AiClient(ai.connection(settings)), plan.proposals, ask, plan.notes);
        const r = refinePlan(plan.proposals, ops, { seasonDirs: plan.seasonDirs });
        plan.proposals = r.proposals;
        return { proposals: lightOf(r.proposals), applied: r.applied, skipped: r.skipped, reasons: r.reasons };
    } finally { refining = false; }
}

// picks: [{ id, name }] (the ticked proposals, with the name as the user left it). redo forgets that scope's earlier answers first.
function organizeApply({ id, picks = [], themeTags = [] } = {}) {
    const plan = organizePlans.get(id);
    if (!plan) throw new Error('That list is out of date. Run Organize again.');
    const old = { ...(settings.get('groupOverrides') || {}) };
    if (plan.redo) for (const k of SCOPE_KEYS[plan.scope]) delete old[k];
    // Start over gives every ungrouped file back to the folder layout; a plain run only frees the files it places (applyProposal).
    if (plan.redo && plan.unsingled && plan.unsingled.length) { old.single = { ...old.single }; for (const p of plan.unsingled) delete old.single[p]; }
    const next = { ...old, shows: { ...(old.shows || {}) }, seasons: { ...(old.seasons || {}) }, clips: { ...(old.clips || {}) }, kinds: { ...(old.kinds || {}) }, episodeSeasons: { ...(old.episodeSeasons || {}) }, albums: { ...(old.albums || {}) }, packs: { ...(old.packs || {}) }, franchise: { ...(old.franchise || {}) }, groupMeta: { ...(old.groupMeta || {}) } };
    const byId = new Map(plan.proposals.map(p => [p.id, p]));
    const done = { shows: 0, clips: 0, albums: 0, packs: 0, franchises: 0, tagged: 0, regrouped: 0 };
    for (const pick of picks) {
        const p = byId.get(pick.id);
        if (!p) continue;
        applyProposal(next, p, pick.name);
        if (p.type === 'show') { done.shows += 1; done.clips += p.clips.length; } else if (p.type === 'album') { done.albums += p.tracks.length; if (p.regroup) done.regrouped += 1; } else if (p.type === 'franchise') done.franchises += p.albums; else done.packs += p.sounds.length;
    }
    // Themes ("Footsteps") the user ticked become ordinary tags on those sounds.
    for (const name of themeTags) for (const p of (plan.themeFiles && plan.themeFiles[name]) || []) { tags.add(folderSource.soundKeyOf(p), name); done.tagged += 1; }
    if (plan.redo && plan.scope !== 'music') for (const s of plan.series) tv.forget(s.title);
    // Remember which files the AI has answered about, so the next run sends only new ones ("Start over" forgets them).
    const asked = new Set(plan.redo ? [] : settings.get('aiOrganizeAsked') || []);
    for (const p of plan.asked || []) asked.add(p);
    settings.update({ groupOverrides: next, aiOrganizeAsked: [...asked].slice(-30000) });
    searcher.cache.clear();
    organizePlans.delete(id);
    return done;
}

// Editing by hand (Rename / Merge into..., Ungroup, Move videos, Make this a clip, Add to franchise): every answer is
// kept in groupOverrides, so it wins over the folder layout and the AI. No file is touched.
function editOverrides(change) {
    settings.update({ groupOverrides: change(settings.get('groupOverrides') || {}) });
    searcher.cache.clear();
    return true;
}
function cardTarget(key, opts) {
    const t = folderSource.editTargets(key, opts);
    if (!t) throw new Error('That card is out of date. Scan again.');
    return t;
}
// "Ungroup": the card's files are single files again.
const ungroupCard = key => { const t = cardTarget(key); return editOverrides(o => groupEdit.ungroup(o, t)); };
// "Rename group" and "Merge into...": the card (a season stands for its show) now has this name; the same name is the same group.
const moveCard = (key, name, artist) => { const t = cardTarget(key); return editOverrides(o => groupEdit.rename(o, t, name, artist)); };
// "Move these videos to...": a season's videos (or single videos) go under a show; kind: episode | ova | movie | special | clip.
function moveVideos(keys, name, kind, wholeSeason) {
    const items = wholeSeason ? (() => { const t = cardTarget(keys[0], { whole: false }); return t.paths.map(path => ({ path, kind: t.kinds[path] })); })()
        : folderSource.fileTargets(keys).filter(f => f.kind === 'video');
    if (!items.length) throw new Error('Those videos are out of date. Scan again.');
    return editOverrides(o => groupEdit.placeVideos(o, items, name, kind));
}
// "Make this a clip / OVA / episode".
function setVideoKind(keys, kind) {
    const items = folderSource.fileTargets(keys).filter(f => f.kind === 'video');
    if (!items.length) throw new Error('Those videos are out of date. Scan again.');
    return editOverrides(o => groupEdit.setKind(o, items, kind));
}
// A group edit the Ask AI assistant proposed and the user confirmed. The group is found again by id, else by type and name
// (a renamed virtual group gets a new id). Only groupOverrides change.
async function regroupFromAssistant(e) {
    const list = await folderSource.groupList(settings);
    const low = String(e.title || '').toLowerCase();
    const g = list.find(x => x.id === e.id) || list.find(x => x.type === e.type && x.name.toLowerCase() === low);
    if (!g) throw new Error('That group has changed since the AI looked. Ask again.');
    const t = cardTarget(g.id, { whole: false });
    return editOverrides(o => groupEdit.applyEdit(o, e, t));
}
// An album card joins a music franchise (empty name: leaves it).
const setAlbumFranchise = (key, name) => {
    const t = folderSource.editTargets(key) || { paths: folderSource.fileTargets([key]).filter(f => f.kind === 'audio').map(f => f.path.toLowerCase()) };
    if (!t.paths.length) throw new Error('That card is out of date. Scan again.');
    return editOverrides(o => groupEdit.setFranchise(o, t.paths, name));
};
// Sections inside a music franchise (panel only, never bins): move an album, rename or remove a section.
const setAlbumSection = (key, franchise, name) => {
    const t = folderSource.editTargets(key) || { paths: folderSource.fileTargets([key]).filter(f => f.kind === 'audio').map(f => f.path.toLowerCase()) };
    if (!t.paths.length) throw new Error('That card is out of date. Scan again.');
    return editOverrides(o => groupEdit.setSection(o, t.paths, franchise, name));
};
const renameFranchiseSection = (key, from, to) => { const t = cardTarget(key); return editOverrides(o => groupEdit.renameSection(o, t.title, t.paths, from, to)); };
const removeFranchiseSection = (key, name) => { const t = cardTarget(key); return editOverrides(o => groupEdit.removeSection(o, t.title, t.paths, name)); };
// A group is a Franchise or a regular group; the franchise tag its songs, albums and videos wear (a season stands for its show).
const setGroupType = (key, type) => { const t = cardTarget(key); return editOverrides(o => groupEdit.setGroupType(o, t.title, type)); };
const setFranchiseTag = (key, tag) => { const t = cardTarget(key); return editOverrides(o => groupEdit.setFranchiseTag(o, t.title, tag)); };
// A divider line ("Disc 2") before this track in its open album; '' hides it. Only the panel shows it: never a bin or folder.
const setDivider = (key, label) => { const f = folderSource.fileTargets([key]).find(x => x.kind === 'audio'); if (!f) throw new Error('That track is out of date. Scan again.'); return editOverrides(o => groupEdit.setDivider(o, f.path, label)); };

// What an album / series / season holds, as normal cards (an album's tracks wear its cover).
async function openFolderGroup(key) {
    const r = await folderSource.openGroup(key, { settings, readTags: f => localMedia.tags(f) });
    if (r.group.group.type === 'album') {
        const cover = await folderCover(r.group.group).catch(() => null);
        if (cover) for (const a of r.items) Object.assign(a, { localThumb: cover, thumbIsArt: true });
    }
    const items = await folderCards(r.items);
    if (r.showName && !items.some(a => a.playlist)) await episodeInfo(items, r.showName, r.seasonNumber);
    remember(items);
    return { title: r.title, items: await decorate(items) };
}

// Episodes of a series folder get show, season, episode, title and a summary from TVmaze (Settings -> Your
// folders). Only information is added to the cards: no file is touched. When TVmaze doesn't know the folder's
// name, a connected AI is asked for the show's real title (it returns a name and nothing else).
async function episodeInfo(items, showName, seasonNumber) {
    if (settings.get('tvInfo') === false) return;
    const suggest = async raw => {
        if (!settings.get('aiProvider')) return '';
        const names = items.slice(0, 5).map(a => path.basename(a.localFile || '')).join('; ');
        const answer = await new ai.AiClient(ai.connection(settings)).ask(`A folder of TV episodes or anime is called "${raw}" (files: ${names}). Answer with the show's usual English title only, no other words.`);
        return String(answer).split('\n')[0].replace(/["*]/g, '').slice(0, 80);
    };
    const show = await tv.show(showName, { suggest }).catch(() => null);
    if (!show) return;
    for (const a of items) {
        const n = episodeNumber(a.localFile || a.title);
        const season = n.season ?? seasonNumber ?? 1;
        const ep = TvInfo.episode(show, season, n.episode);
        Object.assign(a, { show: show.name, season, episode: n.episode, infoUrl: (ep && ep.url) || show.url, ...(ep ? { epTitle: ep.name, summary: ep.summary || show.summary, airdate: ep.airdate } : { summary: '' }) });
    }
}

// A playlist's videos as normal cards. category: the playlist's "Save as" choice for sounds.
async function openPlaylist(key, { category } = {}) {
    if (key.startsWith('folders:')) return openFolderGroup(key);
    const pl = withCategory(assetFor(key));
    if (!pl.playlist) throw new Error('That isn’t a playlist.');
    let known = playlistTracks.get(key);
    let items = known && known.category === (category || '') ? known.keys.map(k => assets.get(k)).filter(Boolean) : null;
    if (!items || items.length !== known.keys.length) {
        const r = await listTracks(pl, ytdlp, { category });
        if (!r.tracks.length) throw new Error('This playlist is empty, or all of its videos are private.');
        remember(r.tracks);
        items = r.tracks;
        known = { title: r.title, keys: items.map(t => t.key), category: category || '' };
        playlistTracks.set(key, known);
    }
    return { title: known.title, items: await decorate(items) };
}

// A whole playlist, into a folder named after it (see core/playlist.js).
async function downloadPlaylist(key, opts = {}) {
    const pl = withCategory(assetFor(key));
    if (!pl.playlist) throw new Error('That isn\'t a playlist.');
    const out = await cancellable(key, signal => playlistDownload(pl, opts, {
        library, ytdlp, remember, earlierFile, defaultMode: settings.get('youtubeMode'), signal,
        variantFor: (track, o) => ytdlpVariant(track, o),
        progress: progressSender(key),
    }));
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
    // Every panel call is timed: failures and slow ones (> 0.8 s) go to the developer log, with the call's name only (never its arguments).
    const handle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = (channel, fn) => handle(channel, async (...a) => {
        const t0 = Date.now();
        const r = await fn(...a);
        const ms = Date.now() - t0;
        if (r && r.ok === false) devlog.error('ipc', `${channel}: ${r.error}`, { ms });
        else if (ms >= 800) devlog.perf('ipc', `${channel} was slow`, ms);
        return r;
    });
    ipcMain.on('stock:log', (e, lvl, msg) => devlog.write(['warn', 'error'].includes(lvl) ? lvl : 'info', 'ui', String(msg)));
    ipcMain.handle('stock:openLog', wrap(() => { fs.mkdirSync(devlog.dir, { recursive: true }); return shell.openPath(devlog.dir); }));
    ipcMain.handle('stock:state', wrap(async () => ({
        settings: settings.all(),
        sources: sourceInfo(),
        resolve: await statusWithConversions(),
        inResolve: !!WorkflowIntegration,
        devDefault: fs.existsSync(path.join(__dirname, '..', '.git')), // running from the repo = the dev build
        version: VERSION,
        // Where the running code is and when it last changed, shown in Settings.
        pluginDir: __dirname,
        changedAt: Math.max(...['main.js', 'js/app.js', 'core/search.js'].map(f => { try { return fs.statSync(path.join(__dirname, f)).mtimeMs; } catch { return 0; } })),
    })));

    ipcMain.handle('stock:resolveStatus', wrap(() => statusWithConversions()));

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
        return previewCache.bytes(`${key}|${cacheName(a, which)}`, await previewUrl(a, which));
    }));

    // The site's preview file (fetched ahead into the cache), or null: videos hover from disk.
    ipcMain.handle('stock:previewFile', wrap(async (key, which = 'preview') => {
        const a = assetFor(key);
        const url = await previewUrl(a, which).catch(() => null);
        return url ? previewCache.file(`${key}|${cacheName(a, which)}`, url) : null;
    }));

    // The player's larger preview is often the same file (Freesound, Jamendo, YouTube): cached once.
    const cacheName = (a, which) => (which === 'previewLarge' && a.previewLarge && a.previewLarge !== a.preview ? 'previewLarge' : 'preview');

    async function previewUrl(a, which) {
        return which === 'previewLarge' ? a.previewLarge || a.preview || await streamOf(a) : a.preview || await streamOf(a);
    }

    // yt-dlp results (YouTube, pasted links) have no preview file: a direct link to their audio (or,
    // kind 'video', a small MP4 for hovering a video) is looked up instead (looked up ahead in batches,
    // kept until it expires).
    async function streamOf(a, kind = 'audio', urgent = false) {
        if (!a.ytdlp || a.playlist || a.preview) return null;
        if (kind === 'video' && (a.kind !== 'video' || a.source !== 'youtube')) return null;
        return (await ytdlp.streamUrl(a.ytdlpUrl || a.id, kind, { urgent: !!urgent })).url;
    }
    ipcMain.handle('stock:previewStream', wrap(async (key, kind, urgent) => streamOf(assetFor(key), kind, urgent)));
    ipcMain.on('stock:dropPreviewQueue', () => ytdlp.dropQueuedStreams());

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
    ipcMain.handle('stock:openPlaylist', wrap(openPlaylist));
    ipcMain.handle('stock:openPlaylistFolder', wrap(key => {
        const f = playlistFolders.get(key);
        if (!f) throw new Error('Download the playlist first.');
        return shell.openPath(f);
    }));

    ipcMain.handle('stock:search', wrap(async params => {
        const result = await searcher.search(params);
        if (params.site === 'folders') result.items = await folderCards(result.items);
        remember(result.items);
        return { ...result, items: await decorate(result.items) };
    }));

    // The open Resolve project ({ id, name }); with none open, "This project" matches nothing.
    const currentProject = async () => {
        const st = await bridge.status().catch(() => ({}));
        return st && st.projectId ? { id: st.projectId, name: st.project } : null;
    };
    ipcMain.handle('stock:projectList', wrap(() => library.projects()));
    const libraryItems = async params => {
        const project = params.project === 'current' ? ((await currentProject()) || {}).id || '-none-' : params.project || 'all';
        return applyFilters(library.list({ ...params, project, tagsOf: tagNames }), params.filters);
    };
    ipcMain.handle('stock:library', wrap(async params => {
        const items = await libraryItems(params);
        remember(items);
        return { items: await decorate(items), errors: [], hasMore: false, exhausted: [] };
    }));

    // Collections: starred results. The panel only sends keys; the assets come from what it was shown.
    ipcMain.handle('stock:collections', wrap(() => library.collections()));
    const collectionAll = async ({ id, query, kind, filters }) => {
        let all = library.collectionItems(id, { query });
        if (all.some(i => i.source === 'folders' && !i.group)) {
            // Folder files aren't in the library, so their path isn't saved with the star: take it from the folders as they are now.
            const paths = new Map((await folderSource.allFiles(settings).catch(() => [])).map(f => [f.asset.key, f.asset.localFile]));
            all = all.map(i => (i.source === 'folders' && paths.has(i.key) ? { ...i, localFile: paths.get(i.key) } : i));
        }
        return applyFilters(kind ? all.filter(i => (kind === 'audio' || kind === 'music' ? i.kind === 'audio' && (i.category === 'music') === (kind === 'music') : i.kind === kind)) : all, filters);
    };
    ipcMain.handle('stock:collectionItems', wrap(async params => {
        const items = await collectionAll(params);
        remember(items);
        return { items: await decorate(items), errors: [], hasMore: false, exhausted: [] };
    }));
    // Action palette: N random single items from what a local section would show (never album or series cards).
    ipcMain.handle('stock:random', wrap(async ({ site, kind, query = '', filters = {}, tag = '', project = 'current', collection, count }) => {
        let pool = [];
        if (site === 'folders') pool = (await searcher.search({ site: 'folders', kind, query, filters, tag, forAll: true, perPage: 1e6 })).items;
        else if (site === 'library') pool = await libraryItems({ query, kind, filters, tag, project });
        else if (site === 'collections' && collection) pool = await collectionAll({ id: collection, query, kind, filters });
        const items = Actions.sample(pool.filter(i => !i.playlist), Actions.clampCount(count));
        remember(items);
        return { items: await decorate(items), total: pool.length };
    }));
    ipcMain.handle('stock:createCollection', wrap((name, key) => {
        const id = library.createCollection(name);
        if (key) library.addToCollection(id, assetFor(key));
        return { id, list: library.collections() };
    }));
    ipcMain.handle('stock:renameCollection', wrap((id, name) => { library.renameCollection(id, name); return library.collections(); }));
    ipcMain.handle('stock:deleteCollection', wrap(id => { library.deleteCollection(id); return library.collections(); }));
    ipcMain.handle('stock:collect', wrap((id, key, on) => {
        if (on) library.addToCollection(id, assetFor(key));
        else library.removeFromCollection(id, key);
        return library.collections();
    }));

    ipcMain.handle('stock:refreshFlags', wrap(async keys => {
        const items = keys.map(k => assets.get(k)).filter(Boolean);
        return (await decorate(items)).map(a => ({ key: a.key, downloaded: a.downloaded, ready: a.ready, inProject: a.inProject }));
    }));

    ipcMain.handle('stock:saveSettings', wrap(patch => {
        if (Object.values(KEY_SETTING).some(k => k in patch && patch[k] !== settings.get(k))) searcher.cache.clear();
        if ('localFolders' in patch || 'youtubeFolders' in patch || 'scanExclude' in patch) { folderSource.rescan(); youtube.rescanExisting(); }
        if ('localFolders' in patch || 'scanExclude' in patch || 'folderTypes' in patch || 'aiTagFolders' in patch || 'libraryDir' in patch) tagger.refresh();
        if ('ffmpegPath' in patch) normalizer.bin = null;
        if ('ytdlpPath' in patch) ytdlp.bin = null;
        if ('soundAdvanced' in patch) patch = { ...patch, soundAdvanced: soundSettings(patch.soundAdvanced) };
        if ('alwaysOnTop' in patch && mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(!!patch.alwaysOnTop, 'floating');
        const saved = settings.update(patch);
        if ('uiScale' in patch) applyUiScale();
        return saved;
    }));

    // Cancel a running download (or playlist download). true when something was running.
    ipcMain.handle('stock:cancel', wrap(key => {
        const ctl = cancels.get(key);
        if (ctl) ctl.abort();
        return !!ctl;
    }));

    ipcMain.handle('stock:download', wrap(async (key, opts) => {
        const r = await ensure(key, opts);
        return { path: r.path, quality: r.quality, reused: r.reused, normalized: r.normalized || null, silent: !!r.silent };
    }));

    // An audio-only download of a video is a sound in Resolve.
    const resolveKind = r => (r.asset.audioOnly ? 'audio' : r.asset.kind);

    // The Media Pool bin for this clip (Settings -> Where files go): per type, or the bin that's open,
    // for every project or only this one.
    // Groups, seasons and disc dividers never make bins: one bin per type (hard rule, chunk 50).
    async function binFor(asset) {
        const group = asset.gif ? 'gif' : saveGroup(asset);
        const st = await bridge.status().catch(() => ({}));
        const own = st.projectId && (settings.get('projectBins') || {})[st.projectId];
        const cfg = own || { bins: settings.get('poolBins') || {}, current: !!settings.get('poolBinsCurrent') };
        if (cfg.current) return '';
        return ((cfg.bins || {})[group] || '').trim() || DEFAULT_BINS[group];
    }

    // "Convert to…": a copy in <library>/Converted goes to Resolve; the file itself stays as it is.
    // Only for what goes into a project (not plain downloads). A picture-only or sound-only pick converts as that kind.
    async function convertedFor(r, opts) {
        const kind = resolveKind(r);
        if (r.asset.gif) return r; // stickers keep their transparency
        const id = chooseProfile(kind, opts && opts.convert, settings.all());
        if (!id) return r;
        const c = await converter.convert(r.path, id);
        if (c.path !== r.path) {
            const st = await bridge.status().catch(() => ({}));
            try { conversions.record(c.path, { source: r.path, key: r.asset.key, profile: id }, { id: st.projectId, name: st.project }); } catch { /* only the clean-up loses track */ }
        }
        return { ...r, path: c.path };
    }

    // Resolve's status plus how many converted files of the open project are missing (offered as "Restore").
    async function statusWithConversions() {
        const st = await bridge.status();
        try {
            conversions.seen({ id: st.projectId, name: st.project });
            st.restorable = conversions.missing(st.projectId).length;
        } catch { /* no clean-up info */ }
        return st;
    }

    // Makes the open project's missing converted files again: from the original, or after downloading it again.
    ipcMain.handle('stock:restoreConversions', wrap(async () => {
        const st = await bridge.status();
        let done = 0;
        const failed = [];
        for (const m of conversions.missing(st.projectId)) {
            try {
                let src = m.source;
                if (!fs.existsSync(src)) {
                    if (!m.key) throw new Error('the original is gone');
                    src = (await ensure(m.key, {})).path;
                }
                const c = await converter.convert(src, m.profile);
                if (c.path !== m.out) { fs.mkdirSync(path.dirname(m.out), { recursive: true }); fs.copyFileSync(c.path, m.out); }
                conversions.restored(m.out);
                done++;
            } catch (e) {
                failed.push(`${path.basename(m.out)}: ${e.message}`);
            }
        }
        return { done, failed };
    }));

    // A marked In / Out part: by default the WHOLE file is downloaded and only the part is placed
    // (the part rides along as source in / out). With Settings -> "download only the part" (yt-dlp
    // downloads: YouTube, pasted links) just that section is downloaded and placed whole.
    async function ensureForPart(key, opts) {
        const part = opts && opts.part && opts.part.end > opts.part.start ? opts.part : null;
        if (part && settings.get('partOnlyDownload') && (await fullAsset(key)).ytdlp) {
            const { part: _drop, ...rest } = opts;
            return { r: await ensure(key, { ...rest, section: part }), part: null };
        }
        return { r: await ensure(key, opts), part };
    }

    ipcMain.handle('stock:addToTimeline', wrap(async (key, opts) => {
        const got = await ensureForPart(key, opts);
        const r = await convertedFor(got.r, opts);
        const part = got.part;
        // Sound effects go on the outermost free audio track; music and video take the first free one.
        const outermost = r.asset.kind === 'audio' && !isMusic(r.asset);
        // Videos: picture and sound unless the right-click menu (or the player's yt-dlp choice) says otherwise.
        const media = ['av', 'video', 'audio'].includes(opts && opts.mode) ? opts.mode : 'av';
        // "Add all" of a collection / the basket one after another: each clip goes after the one before,
        // so the playhead always moves on. Stacked (the basket): every clip at the same playhead, each
        // on the next free track, so it never moves.
        const movePlayhead = opts && opts.stack ? false : !!(opts && opts.sequence) || settings.get('movePlayhead');
        const placed = await bridge.addToTimeline(r.path, resolveKind(r), r.asset.duration, { movePlayhead, bin: await binFor(r.asset), part, outermost, media });
        library.markUsed(key, await currentProject());
        return { ...placed, reused: r.reused, quality: r.quality, silent: !!r.silent };
    }));

    ipcMain.handle('stock:importToPool', wrap(async (key, opts) => {
        const got = await ensureForPart(key, opts);
        const r = await convertedFor(got.r, opts);
        const part = got.part;
        const placed = await bridge.importOnly(r.path, resolveKind(r), { bin: await binFor(r.asset), part });
        library.markUsed(key, await currentProject());
        return { ...placed, reused: r.reused, quality: r.quality, silent: !!r.silent };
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

    ipcMain.handle('stock:coverImage', wrap((how, arg) => coverImage(how, arg)));
    ipcMain.handle('stock:setCover', wrap((key, how, arg) => setGroupCover(key, how, arg)));
    ipcMain.handle('stock:organizeInfo', wrap(async scope => ({ ...organizeInfo(), ungrouped: (await folderSource.ungroupedFiles(settings, scope || 'all')).length })));
    ipcMain.handle('stock:organizeRefine', wrap(opts => organizeRefine(opts || {})));
    ipcMain.handle('stock:organizePlan', wrap(opts => organizePlan(opts || {})));
    ipcMain.handle('stock:organizeApply', wrap(opts => organizeApply(opts || {})));
    ipcMain.handle('stock:organizeCancel', wrap(() => { if (organizeCtl) organizeCtl.abort(); return true; }));
    ipcMain.handle('stock:ungroup', wrap(key => ungroupCard(key)));
    ipcMain.handle('stock:moveCard', wrap((key, name, artist) => moveCard(key, name, artist)));
    ipcMain.handle('stock:moveVideos', wrap((keys, name, kind, whole) => moveVideos(keys, name, kind, !!whole)));
    ipcMain.handle('stock:setVideoKind', wrap((keys, kind) => setVideoKind(keys, kind)));
    ipcMain.handle('stock:setFranchise', wrap((key, name) => setAlbumFranchise(key, name)));
    ipcMain.handle('stock:setGroupType', wrap((key, type) => setGroupType(key, type)));
    ipcMain.handle('stock:setSection', wrap((key, franchise, name) => setAlbumSection(key, franchise, name)));
    ipcMain.handle('stock:renameSection', wrap((key, from, to) => renameFranchiseSection(key, from, to)));
    ipcMain.handle('stock:removeSection', wrap((key, name) => removeFranchiseSection(key, name)));
    ipcMain.handle('stock:setDivider', wrap((key, label) => setDivider(key, label)));
    ipcMain.handle('stock:setFranchiseTag', wrap((key, tag) => setFranchiseTag(key, tag)));
    ipcMain.handle('stock:groupNames', wrap(key => ({ names: folderSource.groupNames(key), franchises: folderSource.franchiseNames() })));
    ipcMain.handle('stock:resetGrouping', wrap((scope = 'all') => {
        const over = { ...(settings.get('groupOverrides') || {}) };
        for (const k of SCOPE_KEYS[scope] || SCOPE_KEYS.all) delete over[k];
        if ((scope || 'all') === 'all' && over.groupMeta) over.groupMeta = Object.fromEntries(Object.entries(over.groupMeta).filter(([, m]) => m && m.mine));
        settings.update({ groupOverrides: over });
        searcher.cache.clear();
        return true;
    }));
    // A show's information is asked for again (TVmaze, and the AI when the name finds nothing).
    ipcMain.handle('stock:lookupAgain', wrap(key => { const name = folderSource.showNameOf(key); if (name) tv.forget(name); searcher.cache.clear(); return !!name; }));
    // Pictures to choose from: MusicBrainz for albums, TVmaze for series and seasons.
    ipcMain.handle('stock:coverChoices', wrap(async key => {
        const g = assetFor(key).group;
        if (!g) return [];
        if (g.type === 'album') {
            const t = await localMedia.tags(g.first).catch(() => null) || {};
            const album = t.album || g.album, artist = t.album_artist || t.artist || g.artist;
            const known = musicInfo.albumCached(artist, album);   // cached cover first, no new lookup
            const list = await coverCandidates({ album, artist }, { fetchFn: fetch });
            return known && known.cover && !list.some(c => c.url === known.cover) ? [{ label: [album, artist, known.year || '', 'Last.fm'].filter(Boolean).join(' · '), thumb: known.cover, url: known.cover }, ...list] : list;
        }
        const show = await tv.show(g.type === 'season' ? path.basename(g.seriesDir || g.dir) : path.basename(g.dir)).catch(() => null);
        return show && show.image ? [{ label: show.name, thumb: show.image, url: show.image.replace(/medium_portrait|medium/, 'original_untouched') }] : [];
    }));
    // The cover dialog's own search: albums (MusicBrainz + iTunes + Deezer) or YouTube thumbnails (needs the user's YouTube key).
    ipcMain.handle('stock:coverSearch', wrap(async (query, source) => {
        const q = String(query || '').trim().slice(0, 200);
        if (!q) return [];
        if (source === 'youtube') {
            const r = await youtube.search({ query: q, kind: 'video', page: 1, perPage: 12 }, { key: settings.get('youtubeKey'), fetchFn: fetch });
            return r.items.filter(a => a.thumb).map(a => ({ label: a.title, thumb: a.thumb, url: a.thumbLarge || a.thumb }));
        }
        return coverCandidates({ album: q, artist: '' }, { fetchFn: fetch, limit: 10 });
    }));
    ipcMain.handle('stock:chooseLibraryDir', wrap(async () => {
        const r = await dialog.showOpenDialog(mainWindow, {
            title: 'Choose the stock library folder', defaultPath: settings.get('libraryDir'),
            properties: ['openDirectory', 'createDirectory'],
        });
        if (r.canceled || !r.filePaths[0]) return settings.all();
        return settings.update({ libraryDir: r.filePaths[0] });
    }));

    // name: localFolders (searchable as "Folders") or youtubeFolders (only checked for earlier
    // yt-dlp downloads, never searchable and never added to the library).
    const addFolderTo = (name, title) => wrap(async () => {
        const r = await dialog.showOpenDialog(mainWindow, { title, properties: ['openDirectory'] });
        if (r.canceled || !r.filePaths[0]) return settings.all();
        const list = settings.get(name) || [];
        // Same folder (any slash style, trailing slash, letter case) or one inside / around a folder already listed.
        const norm = p => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
        const picked = norm(r.filePaths[0]);
        for (const f of list) {
            const have = norm(f);
            if (have === picked) return { ...settings.all(), folderNote: `“${f}” is already in the list.` };
            if (picked.startsWith(have + path.sep)) return { ...settings.all(), folderNote: `That folder is already included through “${f}”.` };
            if (have.startsWith(picked + path.sep)) return { ...settings.all(), folderNote: `That folder contains “${f}”, which is already in the list. Remove it first to add the larger folder.` };
        }
        if (name === 'localFolders') folderSource.rescan();
        youtube.rescanExisting();
        return settings.update({ [name]: [...list, r.filePaths[0]] });
    });
    ipcMain.handle('stock:addLocalFolder', addFolderTo('localFolders', 'Add a folder to search'));
    ipcMain.handle('stock:addKnownFolder', addFolderTo('youtubeFolders', 'Add a folder of earlier yt-dlp downloads'));
    // { folder: number of recognised files } for both folder lists, after a fresh scan.
    ipcMain.handle('stock:knownDownloads', wrap(async () => {
        youtube.rescanExisting();
        return youtube.countByFolder(settings, await youtube.existingFilesNow(settings));
    }));

    ipcMain.handle('stock:rescanFolders', wrap(() => { folderSource.rescan(); youtube.rescanExisting(); tagger.refresh(); }));

    // ---------- AI tags (Settings → AI) ----------
    // The panel runs the background loop: one step at a time while the user is idle.
    ipcMain.handle('stock:aiStep', wrap(() => tagger.step()));
    ipcMain.handle('stock:aiSave', wrap((key, names, p) => tagger.saveLocal(key, names, p)));
    ipcMain.handle('stock:aiFail', wrap((key, why) => tagger.failKey(key, why)));
    ipcMain.handle('stock:aiRelease', wrap(key => tagger.release(key)));
    ipcMain.handle('stock:aiProgress', wrap(() => tagger.progress()));
    ipcMain.handle('stock:aiPlan', wrap(() => tagger.plan()));
    ipcMain.handle('stock:aiApprove', wrap(() => tagger.approve()));
    ipcMain.handle('stock:aiRetagAll', wrap(() => { tags.forget(null, { clear: true }); tagger.refresh(); return tagger.progress(); }));
    ipcMain.handle('stock:aiRetag', wrap(key => { tags.forget([key]); tagger.refresh(); return tags.shown(key); }));
    ipcMain.handle('stock:tagAdd', wrap((key, name) => tags.add(key, name)));
    ipcMain.handle('stock:tagRemove', wrap((key, name) => tags.remove(key, name)));
    ipcMain.handle('stock:tagList', wrap(() => {
        const list = tags.counts().map(t => ({ ...t }));
        for (const f of folderSource.franchiseTagCounts()) {
            const same = list.find(t => t.name.toLowerCase() === f.name.toLowerCase());
            if (same) { same.count += f.count; same.franchise = true; } else list.push(f);
        }
        return list;
    }));
    ipcMain.handle('stock:tagTidy', wrap(apply => tags.tidy(new Set(tagger.vocabNames().map(n => n.toLowerCase())), { apply: !!apply })));
    // "Ask AI" (Settings → AI): the answer plus proposals; nothing changes until aiApply.
    ipcMain.handle('stock:aiAsk', wrap(text => assistant.ask(new ai.AiClient(ai.connection(settings)), text)));
    ipcMain.handle('stock:aiApply', wrap(async id => {
        const r = assistant.apply(id);
        if (r.ui && r.ui.open) { shell.openExternal(r.ui.open); delete r.ui; }
        if (r.ui && r.ui.regroup) { await regroupFromAssistant(r.ui.regroup); delete r.ui; r.regrouped = true; }
        return { ...r, collections: library.collections(), settings: settings.all() };
    }));
    ipcMain.handle('stock:aiDismiss', wrap(id => assistant.dismiss(id)));
    ipcMain.handle('stock:aiAskReset', wrap(() => assistant.reset()));
    ipcMain.handle('stock:aiTest', wrap(id => ai.testConnection(settings, null, String(id || ''))));
    ipcMain.handle('stock:aiModelsSize', wrap(() => modelFiles.size()));
    // A model file for the panel's worker (only Hugging Face model files; downloaded once).
    ipcMain.handle('stock:aiModelFile', wrap(async url => {
        const r = await modelFiles.get(url, p => {
            if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:aiDownload', p);
        });
        return { status: r.status, bytes: r.bytes ? new Uint8Array(r.bytes) : null };
    }));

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
    // A site's sound: the preview is fetched (ahead, into the preview cache) and decoded here, not in
    // the panel; it gives the loudness and the card's waveform, so the card, the player and hovering
    // all show the same picture. The site's own waveform (Freesound's picture, Jamendo's peaks) is
    // only used when the audio can't be read (no ffmpeg, too big): it differs from the audio, most
    // on steady sounds like rain.
    const previewLevel = async key => {
        const a = assetFor(key);
        const url = a.preview || await streamOf(a).catch(() => null);
        return url ? localMedia.previewWave(key, () => previewCache.bytes(`${key}|preview`, url)) : null;
    };
    ipcMain.handle('stock:previewWave', wrap(async key => {
        const decoded = await previewLevel(key).catch(() => null);
        if (decoded && decoded.peaks) return decoded;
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
    ipcMain.handle('stock:localThumb', wrap(async key => {
        const a = assetFor(key);
        if (a.group) return folderCover(a.group);
        const f = fileOf(key);
        return f ? localMedia.thumb(f.file, f.kind) : null;
    }));

    // ffmpeg / yt-dlp found? Plain words for Settings.
    ipcMain.handle('stock:toolStatus', wrap(async () => {
        normalizer.bin = null;
        ytdlp.bin = null;
        return { ffmpeg: await normalizer.status(), ytdlp: await ytdlp.status() };
    }));

    ipcMain.handle('stock:updateYtdlp', wrap(() => ytdlp.update()));

    // Credits for the clips on the current Resolve timeline that came from this panel.
    ipcMain.handle('stock:timelineCredits', wrap(async () => {
        // Outside Resolve there is no timeline: the list is the whole library and nothing is marked as used.
        const { timeline, files } = await bridge.timelineFiles().catch(() => ({ timeline: '', files: [] }));
        const all = library.creditAssets(files);
        const used = all.filter(x => x.onTimeline).map(x => x.asset);
        // Earlier yt-dlp downloads on the timeline count too.
        const ids = new Map();
        for (const [id, list] of ytEarlier) for (const f of list) ids.set(path.normalize(f.path).toLowerCase(), id);
        const fromYt = files.map(f => ids.get(path.normalize(f).toLowerCase())).filter(Boolean)
            .map(id => ({ title: `YouTube video ${id}`, author: '', source: 'youtube', license: 'see YouTube', pageUrl: `https://www.youtube.com/watch?v=${id}`, credit: true }));
        const list = [...all, ...fromYt.map(asset => ({ asset, onTimeline: true }))].map(({ asset: a, onTimeline }) => ({
            title: a.title, author: a.author || '', site: (SOURCES[a.source] || {}).label || (a.source === 'link' ? a.site || 'Web link' : a.source),
            license: a.license, link: a.pageUrl || '', credit: !!a.credit, usage: usageText(a), onTimeline,
        })).sort((x, y) => Number(y.onTimeline) - Number(x.onTimeline) || Number(y.credit) - Number(x.credit) || x.title.localeCompare(y.title));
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
        currentProject().then(p => library.markUsed(key, p)); // it may now be in a project: never move its file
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

// Interface scale (chunk 48): Electron page zoom, computed from DIP sizes in core/uiscale.js.
// setMenu(null) removes Electron's zoom accelerators and zoom-changed is not handled, so nothing else changes the factor.
let lastScale = 0;
function applyUiScale() {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const d = screen.getDisplayMatching(mainWindow.getBounds());
    const [w, h] = mainWindow.getContentSize();
    const f = uiScale({ displayHeightDip: d.size.height, contentW: w, contentH: h, mode: settings.get('uiScale') });
    if (f === lastScale) return;
    lastScale = f;
    mainWindow.webContents.setZoomFactor(f);
    devlog.info('ui', 'scale ' + f);
    mainWindow.webContents.send('stock:uiScale', f);
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1180, height: 800, minWidth: 760, minHeight: 480,
        useContentSize: true, backgroundColor: '#1b1b1d', title: 'Stock Browser',
        webPreferences: { preload: path.join(__dirname, 'preload.js'), zoomFactor: uiScale({ displayHeightDip: screen.getPrimaryDisplay().size.height, contentW: 1180, contentH: 800, mode: settings.get('uiScale') }) },
    });
    mainWindow.setMenu(null);
    mainWindow.webContents.setVisualZoomLevelLimits(1, 1); // pinch must not change the zoom
    let scaleTimer = null;
    const rescale = () => { clearTimeout(scaleTimer); scaleTimer = setTimeout(applyUiScale, 200); };
    mainWindow.webContents.on('did-finish-load', () => { lastScale = 0; applyUiScale(); });
    mainWindow.on('resize', rescale);
    mainWindow.on('moved', rescale);
    mainWindow.webContents.on('render-process-gone', (e, d) => devlog.error('app', `panel process gone: ${d.reason}`));
    mainWindow.webContents.on('unresponsive', () => devlog.warn('app', 'panel stopped responding'));
    mainWindow.webContents.on('console-message', (e, level, message, line, source) => {
        if (level >= 2) devlog.write(level >= 3 ? 'error' : 'warn', 'ui', `${message} (${String(source).split('/').pop()}:${line})`);
    });
    if (settings.get('alwaysOnTop')) mainWindow.setAlwaysOnTop(true, 'floating'); // the top bar's pin: stays above Resolve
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
    devlog.info('app', `start v${VERSION}`, { electron: process.versions.electron, platform: process.platform });
    devlog.snapshot();
    setInterval(() => devlog.snapshot(), 5 * 60 * 1000).unref();
    youtube.existingFiles(settings); // start looking for earlier yt-dlp downloads right away
    registerHandlers();
    createWindow();
    for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(ev, applyUiScale);
    // Previews older than a day go, at start and every hour.
    setTimeout(() => previewCache.sweep(), 5000);
    setInterval(() => previewCache.sweep(), 60 * 60 * 1000).unref();
    // Converted copies of untouched projects go too, when switched on (Settings → Sound → Convert when added).
    const cleanConverted = () => { if (settings.get('cleanConverted')) try { conversions.sweep(30); } catch { /* try again next hour */ } };
    setTimeout(cleanConverted, 10000);
    setInterval(cleanConverted, 60 * 60 * 1000).unref();
});

app.on('window-all-closed', () => app.quit());

app.on('before-quit', () => {
    ytdlp.killAll(); // no yt-dlp left running after the panel closes
    if (WorkflowIntegration && bridge.resolve) {
        try { WorkflowIntegration.CleanUp(); } catch { /* quitting anyway */ }
    }
});
