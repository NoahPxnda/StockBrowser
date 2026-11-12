// Stock Browser: Electron main process.
// Runs as a DaVinci Resolve Workflow Integration plugin, or standalone with `electron .`
// (then "Add to timeline" is off, but search, previews, downloads and dragging all work).
const { app, BrowserWindow, ipcMain, shell, dialog, nativeImage, clipboard, session, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { DevLog } = require('./core/devlog');
const VERSION = require('./package.json').version;
// Capture startup failures before settings, migrations and services are loaded.
const devlog = new DevLog(path.join(app.getPath('userData'), 'logs'));
devlog.start({ version: VERSION, electron: process.versions.electron, node: process.versions.node,
    chrome: process.versions.chrome, platform: process.platform, arch: process.arch, release: os.release(), packaged: app.isPackaged },
    path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'StockBrowser', 'diagnostics.json'));
process.on('uncaughtException', error => devlog.error('app', 'uncaught exception', { event: 'process.uncaught', error }));
process.on('unhandledRejection', error => devlog.error('app', 'unhandled rejection', { event: 'process.rejection', error }));
const { Settings } = require('./core/settings');
const { buildSetup, readSetup } = require('./core/setupfile');
const { toolPathOk } = require('./core/toolpath');
const { Searcher, sourceInfo, resolveAsset, applyNewSourceDefaults, SOURCES, KEY_SETTING } = require('./core/search');
const { Library, migrateIndex, saveGroup, SAVE_DIRS } = require('./core/library');
const { usageText } = require('./core/usage');
const { uiScale, initialSize, fitBounds, MIN } = require('./core/uiscale');
const { isMusic } = require('./core/sources/common');
const { ResolveBridge, DEFAULT_BINS } = require('./core/resolve');
const { scanHealth, findMoved } = require('./core/libraryhealth');
const dup = require('./core/duplicates');
const freesoundAuth = require('./core/freesoundAuth');
const groupcover = require('./core/groupcover');
const { Normalizer, soundSettings, modeKey } = require('./core/normalize');
const { Converter, chooseProfile } = require('./core/convert');
const Opts = require('./core/convertopts');
const { Conversions } = require('./core/conversions');
const { applyFilters } = require('./core/filters');
const { pageOf, remember: rememberAssets, ListCache, indexEntries } = require('./core/librarypage');
const Actions = require('./core/actions');
const folderSource = require('./core/sources/folders');
const youtube = require('./core/sources/youtube');
const freesound = require('./core/sources/freesound');
const { install: installYtdlp, appDir } = require('./core/ytdlpinstall');
const { YtDlp, qualityLabel, videoIdFromName, youtubeStem, isVideoOnlyName } = require('./core/ytdlp');
const { throwIfCancelled, cancelledError } = require('./core/cancel');
const { testKey } = require('./core/keytest');
const { LocalMedia } = require('./core/localmedia');
const { groupCover, coverCandidates, albumExists } = require('./core/covers');
const { organizeInfo } = require('./core/organize');
const { createOrganizeRun } = require('./core/organizerun');
const groupEdit = require('./core/groupedit');
const { PreviewCache } = require('./core/previewcache');
const { isLink, resolveLink } = require('./core/links');
const { downloadPlaylist: playlistDownload, listTracks, trackStem } = require('./core/playlist');
const { Updater } = require('./core/updater');
const { Tags } = require('./core/tags');
const { tagKey, labelsFor, listFor, extraWords } = require('./core/aivocab');
const { providerTags } = require('./core/titletags');
const { Tagger } = require('./core/tagger');
const { MusicInfo } = require('./core/musicinfo');
const { ModelFiles } = require('./core/aimodels');
const ai = require('./core/ai');
const { Assistant } = require('./core/assistant');

const PLUGIN_ID = 'com.noahp.stockbrowser';
const PREVIEW_MAX_BYTES = 30 * 1024 * 1024; // bigger previews (long Archive recordings) play without levelling

let WorkflowIntegration = null;
try {
    WorkflowIntegration = require('./WorkflowIntegration.node');
} catch {
    // Not inside Resolve (or the module is missing): standalone mode.
}
devlog.environment.resolve = !!WorkflowIntegration;
devlog.info('app', 'integration discovery', { event: 'dependency.resolve', available: !!WorkflowIntegration });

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

const searcher = new Searcher(settings, fetch, devlog);
const library = new Library(settings, fetch, devlog);
const { LibraryOrganization } = require('./core/libraryorganization');
const { resolveGroupCover } = require('./core/groupcover');
const enrichmentCovers = require('./core/enrichmentcovers');
const { memberHash } = require('./core/enrichment');
const organization = new LibraryOrganization({ file: path.join(path.dirname(settings.file), 'organization.json'), downloads: () => library.list({ organization: null }), version: () => { library.readIndex(); return library.keysVersion; } });
folderSource.setOrganization(organization);
library.organization = organization;
// Your music / sound effect corrections win over what the sites say, in every search.
searcher.categoryOverrides = () => library.categoryOverrides();
// AI and own tags (Settings → AI): searched like names, and the Tag filter, in the Library and your folders.
const tags = new Tags(settings);
const descriptive = (key, tag) => !tag.ai || !organization.context(key).split(' / ').some(name => tagKey(name) === tagKey(tag.name));
const descriptiveTags = key => tags.shown(key).filter(t => descriptive(key, t));
const tagNames = key => descriptiveTags(key).map(t => t.name);
const { TvInfo } = require('./core/tvinfo');
const { episodeNumber } = require('./core/foldergroups');
const tv = new TvInfo({ cacheDir: () => localMedia.cacheDir(), fetchFn: (...a) => fetch(...a) });
const assistant = new Assistant({ library, tags, settings, groups: () => folderSource.groupList(settings), sources: () => sourceInfo(), tv });
searcher.tagsOf = tagNames;
const bridge = new ResolveBridge(WorkflowIntegration, PLUGIN_ID);
const normalizer = new Normalizer(settings, undefined, devlog);
const converter = new Converter(normalizer, () => path.join(settings.get('libraryDir')));
const conversions = new Conversions(() => path.join(settings.get('libraryDir')));
const ytdlp = new YtDlp(settings, () => normalizer.ffmpeg().catch(() => null), devlog);
const localMedia = new LocalMedia(settings, () => normalizer.ffmpeg(), nativeImage);
// Music tags (album, genre, year) of your own files: cached ones are used at once, loose tracks are read in the background.
folderSource.setTagsReader(f => localMedia.cachedTags(f));
// Directory facts between launches: a fresh session revalidates from disk instead of a cold scan.
folderSource.setCacheFile(path.join(app.getPath('userData'), 'folder-index.json'));
// Slow-library diagnostics: one dev-log line per index/organization stage (only when checks are on).
folderSource.setTrace((event, fields) => { if (devlog.checks) devlog.info('folders', event, { event, ...fields }); });
organization.setTrace((event, fields) => { if (devlog.checks) devlog.info('organization', event, { event, ...fields }); });
searcher.readTags = f => localMedia.tags(f);
devlog.checks = settings.get('devMode') == null ? !app.isPackaged : !!settings.get('devMode');
const musicInfo = new MusicInfo({ cacheFile: path.join(app.getPath('userData'), 'music-info.json'), getKey: () => settings.get('lastfmKey') || '' });
const tagger = new Tagger({
    log: devlog,
    settings, library, tags, localMedia, folderSource, nativeImage,
    makeClient: () => new ai.AiClient(ai.connection(settings), null, devlog),
    musicInfo,
});
const modelFiles = new ModelFiles(path.join(app.getPath('userData'), 'ai-models'));
// Previews fetched ahead for every result, on disk for a day (see core/previewcache.js).
const previewCache = new PreviewCache(path.join(app.getPath('userData'), 'preview-cache'), { maxFileBytes: PREVIEW_MAX_BYTES });
ytdlp.useStreamFile(path.join(app.getPath('userData'), 'preview-cache', 'links.json'));
ytdlp.usePauseFile(path.join(app.getPath('userData'), 'preview-cache', 'youtube-pause.json'));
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

function remember(items) { rememberAssets(assets, items); }

function assetFor(key) {
    const a = assets.get(key);
    if (!a) throw new Error('That result has expired. Search again.');
    return a;
}

// Adds "downloaded" and "in this project" flags to a list of assets.
// `ready` means the file that goes into Resolve exists (for sounds with normalizing on: the normalized copy).
// Files from your own folders count as "on disk" where they are; they never go into the library.
// YouTube videos found in your yt-dlp folders count as "your file" (never downloaded again).
let fsEarlier = new Map(); // Freesound id -> earlier files (see freesound.existingFiles)
const fsUsers = new Map(); // freesound key -> uploader of the latest result seen
function libraryStatus(keys) {
    const out = library.status(keys.filter(k => !k.startsWith('folders:')), { normalize: modeKey(settings.get('normalizeSounds'), settings.get('soundAdvanced')) });
    for (const k of keys) {
        const a = k.startsWith('folders:') && assets.get(k);
        if (a && fs.existsSync(a.localFile)) out[k] = { quality: 'on disk', path: a.localFile, usePath: a.localFile };
        // The same kind of file a download would make (video with sound by default), so dragging a card
        // never picks a silent video-only file that Download would have skipped.
        const earlier = !out[k] && k.startsWith('youtube:') && earlierFile(k, settings.get('youtubeMode'));
        if (earlier) out[k] = { quality: 'your file', path: earlier, usePath: earlier };
        // Freesound: an earlier by-hand download counts when its name's uploader is this result's uploader.
        const fsId = !out[k] && /^freesound:audio:/.test(k) && k.split(':')[2];
        const fsFile = fsId && freesound.earlierFile(fsEarlier, fsId, fsUsers.get(k));
        if (fsFile) out[k] = { quality: 'your file', path: fsFile, usePath: fsFile };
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
    if (!(a.kind === 'audio' && !a.playlist && a.localFile)) return null;
    const id = folderSource.albumIdOf(a.localFile);
    const manual = id && resolveGroupCover({ id, division: 'music' }, covers, organization.doc?.migration);
    const c = manual === undefined ? aiCoverPath(id) : manual; // a deliberate choice (even clearing it) beats accepted AI art
    return c && fs.existsSync(c) ? { localThumb: c, thumbIsArt: true } : null;
}

// The tags a card shows: its own, or for an album / series card the ones most of its files have.
function tagsForOwn(a) {
    if (!(a.group && a.source === 'folders')) return descriptiveTags(a.key);
    const count = new Map();
    for (const k of folderSource.memberKeys(a.key)) {
        for (const t of descriptiveTags(k)) {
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
    if (items.some(a => a.source === 'freesound')) {
        fsEarlier = freesound.existingFiles(settings, poolFresh);
        for (const a of items) if (a.source === 'freesound') fsUsers.set(a.key, a.author);
    }
    const status = libraryStatus(items.map(a => a.key));
    const paths = Object.values(status).map(s => s.usePath).filter(Boolean);
    // From the cached Media Pool map only; when a fresh one is ready the panel is told to update its badges.
    const inProject = new Set((await bridge.inProject(paths, { onFresh: poolFresh }).catch(() => [])).map(p => p.toLowerCase()));
    const fixes = library.categoryOverrides();
    const covers = settings.get('coverOverrides') || {};
    return items.map(a => {
        const s = status[a.key];
        return {
            ...a, downloaded: s ? s.quality : null, ready: !!(s && s.usePath), aiTags: tagsForOwn(a),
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
// Each variant (audio only vs video, a clip section) is its own job, so one never answers for the other.
const jobKey = (key, opts) => opts && (opts.mode || opts.section) ? `${key}|${opts.mode || ''}|${JSON.stringify(opts.section || null)}` : key;
function ensure(key, opts) {
    return cancellable(jobKey(key, opts), signal => ensureFile(key, opts, signal));
}

const siteTagsFor = asset => providerTags(asset, labelsFor(listFor(withCategory(asset)), extraWords(settings.get('aiExtraTags'))));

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
    if (asset.paid && !library.licence(asset.key) && !library.findExisting(asset, library.chooseVariant(asset)) && !(await confirmPaid(asset))) throw cancelledError();
    const result = await library.ensure(asset, {
        licenseDownload: src && src.license ? (a, v) => src.license(a, { key: settings.get(KEY_SETTING[a.source]), fetchFn: fetch, settings }, v) : null,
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
        const conv = await library.ensureDerived(key, result, 'compat', (input, stem) => normalizer.convertForResolve(input, stem, asset.kind, signal));
        result.path = conv.path;
    }
    const mode = settings.get('normalizeSounds');
    if (asset.kind === 'audio' && mode && mode !== 'off') {
        progressSender(key)(null); // normalizing: show the bar as busy
        // Other Advanced numbers make their own copy; copies made with earlier numbers stay for those.
        const norm = await library.ensureDerived(key, result, modeKey(mode, settings.get('soundAdvanced')), (input, output) => normalizer.normalize(input, output, mode, signal));
        result.path = norm.path;
        result.normalized = mode;
    }
    // A fresh video that should have sound but doesn't: the panel says so, so it isn't taken for a broken download.
    const wantsSound = asset.kind === 'video' && !asset.audioOnly && !asset.gif && !(asset.ytdlp && asset.variants[0].opts.mode === 'video');
    if (!result.reused && wantsSound && await normalizer.hasAudio(result.path) === false) result.silent = true;
    if (!result.reused && asset.tags) { try { tags.setSite(asset.key, siteTagsFor(asset)); } catch (e) { devlog.info('tags', 'site tags failed', { key, error: e.message }); } }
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

// Accepted AI cover art: the album's validated blob, only while its member set is the one that was reviewed.
const AI_COVERS = () => path.join(app.getPath('userData'), 'covers', 'ai');
function aiCoverPath(groupId) {
    const state = organization.doc?.state;
    const cover = state?.groups.find(g => g.id === groupId)?.enrichment?.value;
    if (!cover?.cover || !enrichmentCovers.BLOB.test(cover.cover.blob)) return null;
    const keys = state.placements.filter(p => p.groupId.value === groupId).map(p => p.assetKey);
    const file = path.join(AI_COVERS(), cover.cover.blob);
    return memberHash(keys) === cover.memberHash && fs.existsSync(file) ? file : null;
}

// An album, series or season from your folders: covers come from the folder, the first track,
// or (when switched on) MusicBrainz.
function folderCover(group) {
    return groupCover(group, { localMedia, online: !!settings.get('onlineCovers'), fetchFn: fetch, cacheDir: localMedia.cacheDir(), custom: g => { const m = resolveGroupCover(g, settings.get('coverOverrides') || {}, organization.doc?.migration); return m === undefined ? aiCoverPath(g.id) : m; } });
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

// "Change cover" on an album / series card (the work is in core/groupcover.js).
async function setGroupCover(key, how, arg) {
    const g = assetFor(key).group;
    return groupcover.setGroupCover(g, how, arg, {
        settings, dir: path.join(app.getPath('userData'), 'covers'), dialog, clipboard, parent: mainWindow,
        coverHosts: COVER_HOSTS, fetchFn: fetch, folderCover,
    });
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

// Reviewed organization commits once to the stable store. Media remains untouched.
const enrichCovers = enrichmentCovers.createCovers({
    dir: AI_COVERS(), hosts: COVER_HOSTS,
    decode: buf => { const img = nativeImage.createFromBuffer(buf); return img.isEmpty() ? null : img.getSize(); },
    preview: file => nativeImage.createFromPath(file).resize({ width: 240 }).toDataURL(),
    manual: id => resolveGroupCover({ id, division: 'music' }, settings.get('coverOverrides') || {}, organization.doc?.migration),
    hasArt: async ({ group, path: first }) => !!(aiCoverPath(group.id) || await groupCover({ type: 'album', dir: path.dirname(first), first, album: '', artist: '' }, { localMedia, online: false, cacheDir: localMedia.cacheDir() }).catch(() => null)),
});
const organizeRun = createOrganizeRun({ settings, organization, ai, searcher, log: devlog, covers: enrichCovers,
    refreshInventory: () => folderSource.groupList(settings),
    readMetadata: file => localMedia.tags(file),
    progressTo: p => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:organizeProgress', p); },
});

// New files are filed into existing groups a few seconds after a scan finds them (batched, never a dialog).
{
    let pending = [], timer = null;
    organization.onNewAssets = keys => {
        pending.push(...keys); clearTimeout(timer);
        timer = setTimeout(async () => {
            const batch = [...new Set(pending)]; pending = [];
            try {
                const r = await organizeRun.autoFile(batch);
                if (r.filed?.length) { searcher.cache.clear(); if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:autoFiled', { count: r.filed.length, label: r.filed[0].label }); }
            } catch (e) { devlog.info('autofile', e.message); }
        }, 5000);
    };
}

// Manual edits commit to the stable organization store. No media file is touched.
function organizationEdit(action) { const result = action(); searcher.cache.clear(); return result; }
const ungroupCard = (key, revision) => organizationEdit(() => organization.ungroup(key, revision));
const moveCard = (key, name, artist, revision) => organizationEdit(() => organization.edit({ action: 'rename', keys: [key], label: name, artist, expectedRevision: revision }));
const setVideoKind = (keys, kind) => organizationEdit(() => organization.videos(keys, null, kind, false));
async function regroupFromAssistant(e) {
    await folderSource.groupList(settings);
    const g = organization.group(organization.doc.state, e.id);
    if (g.division !== e.division) throw new Error('Group division changed. Ask again.');
    if (e.action === 'rename') return moveCard(e.id, e.name, e.artist, e.expectedRevision);
    if (e.action === 'merge') return organizationEdit(() => organization.edit({ action: 'merge', keys: [e.id], targetId: e.targetId, expectedRevision: e.expectedRevision }));
    if (e.action === 'join') return organizationEdit(() => organization.edit({ action: e.targetId ? 'move' : 'remove', keys: [e.id], targetId: e.targetId, expectedRevision: e.expectedRevision }));
    if (e.action === 'ungroup') return ungroupCard(e.id, e.expectedRevision);
    throw new Error('Unsupported group edit.');
}
// A sound Pack links to a Franchise by name (metadata.franchise); everything else joins it.
const setAlbumFranchise = (key, target, revision) => organizationEdit(() => {
    const g = organization.current().state.groups.find(x => x.id === key);
    if (g?.division !== 'sfx') return organization.join(key, target, revision);
    const f = target ? folderSource.franchiseNames().find(x => x.id === target || x.name === target) : null;
    if (target && !f) throw new Error('Choose an existing franchise.');
    return organization.metadata(key, 'franchise', f ? f.name : '', revision);
});
const setAlbumSection = (key, _franchise, name) => organizationEdit(() => organization.section(key, name));
const renameFranchiseSection = (key, from, to) => organizationEdit(() => organization.editSection(key, from, to));
const removeFranchiseSection = (key, name) => organizationEdit(() => organization.editSection(key, name, null));
const setFranchiseTag = (key, tag) => organizationEdit(() => organization.metadata(key, 'tag', groupEdit.clean(tag).slice(0, 24)));
const setDivider = (key, label) => organizationEdit(() => organization.divider(key, label));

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
        const answer = await new ai.AiClient(ai.connection(settings), null, devlog).ask(`A folder of TV episodes or anime is called "${raw}" (files: ${names}). Answer with the show's usual English title only, no other words.`);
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
    return devlog.wrap(fn);
}

function diagnosticsStatus() {
    return { recording: !devlog.storageError, dir: devlog.dir, lastWrite: devlog.lastWrite, storageError: devlog.storageError };
}

function registerHandlers() {
    // Keep the operation context outside wrap, which preserves the existing IPC result shape.
    const handle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = (channel, fn) => handle(channel, (...args) => devlog.time('ipc', channel, () => fn(...args)));
    ipcMain.on('stock:log', (event, payload) => {
        if (!mainWindow || event.sender !== mainWindow.webContents || !event.senderFrame || event.senderFrame !== mainWindow.webContents.mainFrame) return;
        if (payload && typeof payload === 'object' && ['error', 'rejection', 'console'].includes(payload.kind)) {
            devlog.renderer({ kind: payload.kind, message: typeof payload.message === 'string' ? payload.message.slice(0, 800) : '',
                stack: typeof payload.stack === 'string' ? payload.stack.slice(0, 24000) : '' });
        } else if (typeof payload === 'string' && ['info', 'warn', 'error'].includes(payload)) {
            devlog.write(payload, 'ui', 'renderer notice', { event: 'renderer.notice' });
        }
    });
    ipcMain.handle('stock:organizeLog', wrap(() => devlog.readRecent({ area: 'organize', limit: 200 })));
    ipcMain.handle('stock:openLog', wrap(() => { fs.mkdirSync(devlog.dir, { recursive: true }); return shell.openPath(devlog.dir); }));
    ipcMain.handle('stock:diagnosticsStatus', wrap(() => diagnosticsStatus()));
    ipcMain.handle('stock:openReport', wrap(async () => {
        devlog.flush(true);
        const file = devlog.latestReport();
        if (!file) throw new Error('No incident report has been recorded yet.');
        try {
            if (!fs.statSync(file).isFile()) throw new Error('Not a file');
            fs.accessSync(file, fs.constants.R_OK);
        } catch { throw new Error('The latest incident report could not be read.'); }
        const error = await shell.openPath(file);
        if (error) throw new Error('The latest incident report could not be opened.');
    }));
    ipcMain.handle('stock:state', wrap(async () => ({
        settings: settings.all(),
        diagnostics: diagnosticsStatus(),
        sources: sourceInfo(),
        resolve: await statusWithConversions(),
        inResolve: !!WorkflowIntegration,
        devDefault: fs.existsSync(path.join(__dirname, '..', '.git')), // running from the repo = the dev build
        version: VERSION,
        // Where the running code is and when it last changed, shown in Settings.
        pluginDir: __dirname,
        changedAt: Math.max(...['main.js', 'js/app.js', 'core/search.js', 'core/library.js'].map(f => { try { return fs.statSync(path.join(__dirname, f)).mtimeMs; } catch { return 0; } })),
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
        // A pause or the lookup budget is expected: no preview, not an error.
        try { return (await ytdlp.streamUrl(a.ytdlpUrl || a.id, kind, { urgent: !!urgent })).url; } catch (e) { if (e.botCheck || e.deferred) return null; throw e; }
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

    // Library health: the scan only reads; nothing changes until healthFix is called.
    ipcMain.handle('stock:healthScan', wrap(async () => {
        const poolPaths = (await bridge.poolFiles().catch(() => [])).map(c => c.path);
        const roots = [...(settings.get('localFolders') || []), library.root];
        return scanHealth({ items: library.readIndex().items, roots, exists: ref => library.exists(ref), poolPaths });
    }));
    // action: 'relink' (keys + folder), 'remove' (keys), 'redownload' (keys), 'relinkPool' (paths + folder).
    ipcMain.handle('stock:healthFix', wrap(async ({ action, keys = [], paths = [], folder } = {}) => {
        const items = library.readIndex().items;
        if (action === 'remove') { keys.forEach(k => library.removeEntry(k)); return { done: keys.length }; }
        if (action === 'redownload') {
            let done = 0;
            for (const k of keys) {
                const a = items[k] && items[k].asset;
                if (!a || a.source === 'folders') continue;
                assets.set(k, a);
                try { await ensure(k); done++; } catch { /* reported as not done */ }
            }
            return { done, failed: keys.length - done };
        }
        if (action !== 'relink' && action !== 'relinkPool') throw new Error('Unknown fix.');
        if (!folder) {
            const r = await dialog.showOpenDialog(mainWindow, { title: 'Folder where the files are now', properties: ['openDirectory'] });
            if (r.canceled || !r.filePaths.length) return { done: 0, canceled: true };
            folder = r.filePaths[0];
        }
        if (action === 'relinkPool') return { done: await bridge.relinkPool(paths, folder) };
        let done = 0;
        for (const k of keys) {
            const f = Object.values((items[k] || {}).files || {})[0];
            if (!f) continue;
            const hit = findMoved(folder, path.basename(f.file), f.bytes);
            if (hit) { library.relinkEntry(k, hit); done++; }
        }
        return { done, failed: keys.length - done };
    }));
    // Duplicate finder: dupScan only reads; dupApply re-checks the group, then moves copies to the Recycle Bin.
    const dupFp = new Map(); // file -> { sig, fp, thumb }
    // sha256 streamed off the main thread, remembered per path + size + date; dupPrepare fills it, dupHash only reads it.
    const dupHashes = new Map(); // file -> { sig, hash }
    const dupSig = st => `${st.size}:${st.mtimeMs}`;
    const hashFile = f => new Promise((resolve, reject) => {
        const h = require('crypto').createHash('sha256');
        fs.createReadStream(f).on('data', d => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
    });
    const dupHash = f => {
        const c = dupHashes.get(f);
        if (!c) throw new Error('not hashed');
        return c.hash;
    };
    // Hash only files whose size collides with another library file.
    const dupPrepareHashes = async items => {
        const bySize = new Map();
        for (const e of Object.values(items)) {
            if (!e.asset || e.asset.source === 'folders') continue;
            for (const f of Object.values(e.files || {})) {
                const file = library.abs(f.file);
                let st; try { st = await fs.promises.stat(file); } catch { continue; }
                (bySize.get(st.size) || bySize.set(st.size, []).get(st.size)).push({ file, sig: dupSig(st) });
            }
        }
        for (const same of bySize.values()) {
            if (same.length < 2) continue;
            for (const { file, sig } of same) {
                if (dupHashes.get(file)?.sig === sig) continue;
                try { dupHashes.set(file, { sig, hash: await hashFile(file) }); } catch { dupHashes.delete(file); }
            }
        }
    };
    // 8x8 grey average hash (64 bits) of a file's thumbnail, remembered per file size + date.
    const dupPrepare = async items => {
        for (const e of Object.values(items)) {
            const kind = e.asset && e.asset.kind;
            if (kind !== 'video' && kind !== 'image') continue;
            for (const f of Object.values(e.files || {})) {
                const file = library.abs(f.file);
                let st; try { st = fs.statSync(file); } catch { continue; }
                const sig = `${st.size}:${st.mtimeMs}`;
                if (dupFp.get(file)?.sig === sig) continue;
                const jpg = await localMedia.thumb(file, kind).catch(() => null);
                let fp = null;
                if (jpg) {
                    const img = nativeImage.createFromPath(jpg);
                    if (!img.isEmpty()) {
                        const px = img.resize({ width: 8, height: 8 }).toBitmap();
                        const grey = []; for (let i = 0; i + 2 < px.length; i += 4) grey.push((px[i] + px[i + 1] + px[i + 2]) / 3);
                        const mean = grey.reduce((a, b) => a + b, 0) / grey.length;
                        fp = grey.reduce((acc, g, i) => (g > mean ? acc | (1n << BigInt(i)) : acc), 0n);
                    }
                }
                dupFp.set(file, { sig, fp, thumb: jpg });
            }
        }
    };
    const dupCtx = async () => {
        const placements = (() => {
            try { return organization.current().state.placements.filter(p => p.groupId.origin === 'manual').map(p => p.assetKey); } catch { return []; }
        })();
        const poolPaths = (await bridge.poolFiles().catch(() => [])).map(c => c.path);
        await dupPrepare(library.readIndex().items);
        await dupPrepareHashes(library.readIndex().items);
        return { lib: library, tags, poolPaths, placements, trashItem: f => shell.trashItem(f), sizeOf: f => fs.statSync(f).size, hashOf: dupHash, fingerprint: f => dupFp.get(f)?.fp ?? null };
    };
    ipcMain.handle('stock:dupScan', wrap(async () => {
        const ctx = await dupCtx();
        const items = library.readIndex().items;
        const groups = dup.findDuplicates({ items, libraryDir: library.root, abs: r => library.abs(r), sizeOf: ctx.sizeOf, hashOf: ctx.hashOf, fingerprint: ctx.fingerprint, durationOf: e => e.asset.duration });
        const use = { items, collections: library.collections(), poolPaths: ctx.poolPaths, placements: ctx.placements };
        return {
            groups: groups.map(g => {
                const copies = g.copies.map(c => {
                    const jpg = dupFp.get(c.files[0])?.thumb;
                    const img = jpg && nativeImage.createFromPath(jpg);
                    return { ...c, used: dup.usageOf(c, use), thumb: img && !img.isEmpty() ? img.resize({ width: 160 }).toDataURL() : '' };
                });
                return { ...g, copies, suggest: dup.suggest(g, Object.fromEntries(copies.map(c => [c.key, c.used]))) };
            }),
            poolChecked: ctx.poolPaths.length > 0,
        };
    }));
    ipcMain.handle('stock:dupApply', wrap(async ({ groupId, keep, remove } = {}) => {
        const r = await dup.applyGroup(await dupCtx(), { group: { id: groupId }, keep, remove });
        devlog.info('library', 'duplicates removed', { group: groupId, kept: keep, removed: remove.length, bytes: r.bytes });
        return r;
    }));
    ipcMain.handle('stock:downloadPlaylist', wrap(downloadPlaylist));
    ipcMain.handle('stock:openPlaylist', wrap(openPlaylist));
    ipcMain.handle('stock:openPlaylistFolder', wrap(key => {
        const f = playlistFolders.get(key);
        if (!f) throw new Error('Download the playlist first.');
        return shell.openPath(f);
    }));

    // A newer search generation aborts the older one's site requests; calls without `gen` are never cancelled.
    const searchGen = { id: 0, ctl: new AbortController() };
    ipcMain.handle('stock:search', wrap(async ({ gen, ...params }) => {
        let signal;
        if (Number.isFinite(gen)) {
            if (gen > searchGen.id) { searchGen.ctl.abort(); searchGen.id = gen; searchGen.ctl = new AbortController(); }
            signal = gen < searchGen.id ? AbortSignal.abort() : searchGen.ctl.signal;
        }
        const result = await searcher.search({ ...params, signal });
        if (result.cancelled) return { items: [], errors: [], hasMore: false, cancelled: true };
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
    const libraryStage = (phase, fn) => devlog.checks ? devlog.time('library', `entry.${phase}`, fn) : fn();
    // The Project tab's "This project" shows the media actually in the open project (Media Pool /
    // timeline), not only what the panel placed. Reconcile from the cached Media Pool map — a superset
    // of the timeline, since placing a clip imports it — so library media laid outside the panel shows.
    const reconcileProject = async project => {
        const map = await bridge.poolMap().catch(() => null);
        if (!map || !map.size) return 0;
        return library.markProject(project, [...map.keys()]);
    };
    let siteBackfilled = false; // once per session: library entries from before site tags get theirs
    const backfillSiteTags = () => {
        siteBackfilled = true;
        try {
            const items = indexEntries(library.readIndex().items);
            const withTags = items.filter(i => i.asset && i.asset.tags);
            const todo = new Set(tags.missingSite(withTags.map(i => i.key)));
            const map = {};
            for (const i of withTags) if (todo.has(i.key)) map[i.key] = siteTagsFor(withCategory(i.asset));
            if (todo.size) tags.setSiteMany(map);
        } catch (e) { devlog.info('tags', 'site tag backfill failed', { error: e.message }); }
    };
    const libraryItems = async params => {
        if (!siteBackfilled) backfillSiteTags();
        // Kept: groupList also refreshes the folder scan that organization.groupItems below reads.
        await libraryStage('inventory', () => folderSource.groupList(settings));
        let project = params.project || 'all';
        if (project === 'current') {
            const current = await libraryStage('project', currentProject);
            project = (current || {}).id || '-none-';
            if (current) await libraryStage('reconcile', () => reconcileProject(current));
        }
        const files = await libraryStage('list', () => applyFilters(library.list({ ...params, project, tagsOf: tagNames }), params.filters));
        return !params.query && !params.tag ? libraryStage('groups', () => organization.groupItems(files)) : files;
    };
    const libraryList = new ListCache(30000);
    ipcMain.handle('stock:library', wrap(async params => {
        const { page = 1, ...rest } = params;
        // Page 1 always recomputes (the library may have changed); later pages reuse that list.
        if (page === 1) libraryList.key = null;
        const all = await libraryList.getAsync(JSON.stringify(rest), () => libraryItems(rest));
        const { items, hasMore } = pageOf(all, page);
        remember(items);
        return { items: await libraryStage('decorate', () => decorate(items)), errors: [], hasMore, exhausted: [] };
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
        let total = 0;
        if (site === 'folders') {
            const n = Actions.clampCount(count);
            const r = await searcher.search({ site: 'folders', kind, query, filters, tag, forAll: true, sample: n });
            pool = r.items; total = r.totals.folders || 0;
        }
        else if (site === 'library') { pool = await libraryItems({ query, kind, filters, tag, project }); total = pool.length; }
        else if (site === 'collections' && collection) { pool = await collectionAll({ id: collection, query, kind, filters }); total = pool.length; }
        const items = Actions.sample(pool.filter(i => !i.playlist), Actions.clampCount(count));
        remember(items);
        return { items: await decorate(items), total };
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
        patch = { ...patch };
        delete patch.updateFeed; // only the installer sets the feed
        for (const k of ['ffmpegPath', 'ytdlpPath']) if (k in patch && !toolPathOk(k, patch[k])) throw new Error('That is not an ' + (k === 'ffmpegPath' ? 'ffmpeg' : 'yt-dlp') + ' program.');
        if (Object.values(KEY_SETTING).some(k => k in patch && patch[k] !== settings.get(k))) searcher.cache.clear();
        afterSettingsChange(patch);
        if ('soundAdvanced' in patch) patch = { ...patch, soundAdvanced: soundSettings(patch.soundAdvanced) };
        const saved = settings.update(patch);
        if ('uiScale' in patch) applyUiScale();
        return saved;
    }));

    // Rescans and cache resets a settings patch needs; shared by saveSettings, the exclusion picker and Import Setup.
    function afterSettingsChange(patch) {
        if ('localFolders' in patch || 'youtubeFolders' in patch || 'scanExclude' in patch) { folderSource.rescan(); youtube.rescanExisting(); freesound.rescanExisting(); }
        if ('localFolders' in patch || 'scanExclude' in patch || 'folderTypes' in patch || 'aiTagFolders' in patch || 'libraryDir' in patch) tagger.refresh();
        if ('ffmpegPath' in patch) normalizer.bin = null;
        if ('ytdlpPath' in patch) ytdlp.bin = null;
        if ('alwaysOnTop' in patch && mainWindow && !mainWindow.isDestroyed()) mainWindow.setAlwaysOnTop(!!patch.alwaysOnTop, 'floating');
    }

    ipcMain.handle('stock:addExcludeFolder', wrap(async () => {
        const first = (settings.get('localFolders') || [])[0];
        const r = await dialog.showOpenDialog(mainWindow, { title: 'Folder to leave out', defaultPath: first, properties: ['openDirectory', 'multiSelections'] });
        if (r.canceled || !r.filePaths.length) return settings.all();
        const list = [...(settings.get('scanExclude') || [])];
        const norm = p => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
        for (const f of r.filePaths) if (!list.some(x => norm(x) === norm(f))) list.push(f);
        const patch = { scanExclude: list };
        afterSettingsChange(patch);
        return settings.update(patch);
    }));

    ipcMain.handle('stock:exportSetup', wrap(async () => {
        const c = await dialog.showMessageBox(mainWindow, { type: 'question', title: 'Export Setup', message: 'Include your API keys in the file?',
            detail: 'Keys let you restore everything on another computer, but anyone with the file can use them.', buttons: ['Without keys', 'With keys', 'Cancel'], defaultId: 0, cancelId: 2 });
        if (c.response === 2) return { saved: false };
        const r = await dialog.showSaveDialog(mainWindow, { title: 'Export Setup', defaultPath: `StockBrowser-setup-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: 'Setup file', extensions: ['json'] }] });
        if (r.canceled || !r.filePath) return { saved: false };
        const tmp = r.filePath + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(buildSetup(settings.all(), { keys: c.response === 1 }), null, 2));
        fs.renameSync(tmp, r.filePath);
        return { saved: true, file: r.filePath };
    }));

    ipcMain.handle('stock:importSetup', wrap(async () => {
        const r = await dialog.showOpenDialog(mainWindow, { title: 'Import Setup', properties: ['openFile'], filters: [{ name: 'Setup file', extensions: ['json'] }] });
        if (r.canceled || !r.filePaths[0]) return { imported: false, settings: settings.all() };
        const patch = readSetup(fs.readFileSync(r.filePaths[0], 'utf8'));
        if ('soundAdvanced' in patch) patch.soundAdvanced = soundSettings(patch.soundAdvanced);
        afterSettingsChange(patch);
        const saved = settings.update(patch);
        if ('uiScale' in patch) applyUiScale();
        return { imported: true, settings: saved };
    }));

    // Cancel a running download (or playlist download). true when something was running.
    ipcMain.handle('stock:cancel', wrap(key => {
        let any = false;
        for (const [k, ctl] of cancels) if (k === key || k.startsWith(key + '|')) { ctl.abort(); any = true; }
        return any;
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
    async function binFor(asset, known) {
        const group = asset.gif ? 'gif' : saveGroup(asset);
        const st = known || await bridge.status().catch(() => ({}));
        const own = st.projectId && (settings.get('projectBins') || {})[st.projectId];
        const cfg = own || { bins: settings.get('poolBins') || {}, current: !!settings.get('poolBinsCurrent') };
        if (cfg.current) return '';
        return ((cfg.bins || {})[group] || '').trim() || DEFAULT_BINS[group];
    }

    // "Convert to…": a copy in <library>/Converted goes to Resolve; the file itself stays as it is.
    // Only for what goes into a project (not plain downloads). A picture-only or sound-only pick converts as that kind.
    async function convertedFor(r, opts, known) {
        const kind = resolveKind(r);
        if (r.asset.gif) return r; // stickers keep their transparency
        const id = chooseProfile(kind, opts && opts.convert, settings.all());
        if (!id) return r;
        const options = opts && opts.convertOptions;
        const c = await converter.convert(r.path, id, options);
        if (c.path !== r.path) {
            const st = known || await bridge.status().catch(() => ({}));
            try { conversions.record(c.path, { source: r.path, key: r.asset.key, profile: id, options: options && Opts.normalize(id, options) }, { id: st.projectId, name: st.project }); } catch { /* only the clean-up loses track */ }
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
                const c = await converter.convert(src, m.profile, m.options);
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
        const st = await bridge.status().catch(() => ({})); // one status per add, shared below
        const r = await convertedFor(got.r, opts, st);
        const part = got.part;
        // Sound effects go on the outermost free audio track; music and video take the first free one.
        const outermost = r.asset.kind === 'audio' && !isMusic(r.asset);
        // Videos: picture and sound unless the right-click menu (or the player's yt-dlp choice) says otherwise.
        const media = ['av', 'video', 'audio'].includes(opts && opts.mode) ? opts.mode : 'av';
        // "Add all" of a collection / the basket one after another: each clip goes after the one before,
        // so the playhead always moves on. Stacked (the basket): every clip at the same playhead, each
        // on the next free track, so it never moves.
        const movePlayhead = opts && opts.stack ? false : !!(opts && opts.sequence) || settings.get('movePlayhead');
        const placed = await bridge.addToTimeline(r.path, resolveKind(r), r.asset.duration, { movePlayhead, bin: await binFor(r.asset, st), part, outermost, media, status: st });
        library.markUsed(key, st.projectId ? { id: st.projectId, name: st.project } : null);
        return { ...placed, reused: r.reused, quality: r.quality, silent: !!r.silent };
    }));

    ipcMain.handle('stock:importToPool', wrap(async (key, opts) => {
        const got = await ensureForPart(key, opts);
        const st = await bridge.status().catch(() => ({})); // one status per add, shared below
        const r = await convertedFor(got.r, opts, st);
        const part = got.part;
        const placed = await bridge.importOnly(r.path, resolveKind(r), { bin: await binFor(r.asset, st), part });
        library.markUsed(key, st.projectId ? { id: st.projectId, name: st.project } : null);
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
    ipcMain.handle('stock:organizeInfo', wrap(async () => ({ ...organizeInfo(true), enrich: require('./core/enrichment').INFO, ungrouped: 0, fixes: organization.fixes.count() })));
    ipcMain.handle('stock:organizeRefine', wrap(opts => organizeRun.refine(opts || {})));
    ipcMain.handle('stock:organizePreview', wrap(opts => organizeRun.preview(opts || {})));
    ipcMain.handle('stock:organizeApply', wrap(opts => organizeRun.apply(opts || {})));
    ipcMain.handle('stock:organizeCancel', wrap(() => { organizeRun.cancel(); return true; }));
    ipcMain.handle('stock:ungroup', wrap(key => ungroupCard(key)));
    ipcMain.handle('stock:setVideoKind', wrap((keys, kind) => setVideoKind(keys, kind)));
    ipcMain.handle('stock:setFranchise', wrap((key, name, revision) => setAlbumFranchise(key, name, revision)));
    ipcMain.handle('stock:setSection', wrap((key, franchise, name) => setAlbumSection(key, franchise, name)));
    ipcMain.handle('stock:renameSection', wrap((key, from, to) => renameFranchiseSection(key, from, to)));
    ipcMain.handle('stock:removeSection', wrap((key, name) => removeFranchiseSection(key, name)));
    ipcMain.handle('stock:setDivider', wrap((key, label) => setDivider(key, label)));
    ipcMain.handle('stock:setFranchiseTag', wrap((key, tag) => setFranchiseTag(key, tag)));
    ipcMain.handle('stock:groupNames', wrap(key => ({ names: folderSource.groupNames(key), franchises: folderSource.franchiseNames() })));
    ipcMain.handle('stock:groupEditChoices', wrap(() => {
        const doc = organization.current();
        return { revision: doc.revision, canUndo: !!doc.undo, groups: doc.state.groups.map(g => ({ id: g.id, name: g.label.value, division: g.division, role: g.role, parentId: g.parent?.value || null })) };
    }));
    ipcMain.handle('stock:organizationOverview', wrap(() => organization.overview()));
    ipcMain.handle('stock:editGroups', wrap(edit => organizationEdit(() => organization.edit(edit))));
    ipcMain.handle('stock:editSections', wrap(edit => organizationEdit(() => organization.editSections(edit))));
    ipcMain.handle('stock:undoOrganization', wrap(revision => organizationEdit(() => organization.undo(revision))));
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
    // Several folders can be picked at once; each one is checked against the list (including the ones added just before it).
    const addFolderTo = (name, title) => wrap(async () => {
        const r = await dialog.showOpenDialog(mainWindow, { title, properties: ['openDirectory', 'multiSelections'] });
        if (r.canceled || !r.filePaths.length) return settings.all();
        const list = [...(settings.get(name) || [])];
        // Same folder (any slash style, trailing slash, letter case) or one inside / around a folder already listed.
        const norm = p => path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
        const notes = [];
        let added = 0;
        for (const folder of r.filePaths) {
            const picked = norm(folder);
            let note = '';
            for (const f of list) {
                const have = norm(f);
                if (have === picked) note = `“${f}” is already in the list.`;
                else if (picked.startsWith(have + path.sep)) note = `That folder is already included through “${f}”.`;
                else if (have.startsWith(picked + path.sep)) note = `That folder contains “${f}”, which is already in the list. Remove it first to add the larger folder.`;
                if (note) break;
            }
            if (note) { notes.push(note); continue; }
            list.push(folder);
            added++;
        }
        const out = added ? settings.update({ [name]: list }) : settings.all();
        if (added) {
            if (name === 'localFolders') folderSource.rescan();
            youtube.rescanExisting();
        }
        const folderNote = notes.join(' ');
        return folderNote ? { ...out, folderNote } : out;
    });
    ipcMain.handle('stock:addLocalFolder', addFolderTo('localFolders', 'Add a folder to search'));
    ipcMain.handle('stock:addKnownFolder', addFolderTo('youtubeFolders', 'Add a folder of earlier yt-dlp downloads'));
    // { folder: number of recognised files } for both folder lists, after a fresh scan.
    ipcMain.handle('stock:knownDownloads', wrap(async () => {
        youtube.rescanExisting(); freesound.rescanExisting();
        const yt = youtube.countByFolder(settings, await youtube.existingFilesNow(settings));
        const fsMap = await freesound.existingFilesNow(settings);
        const fsCounts = youtube.countByFolder(settings, fsMap);
        for (const f of Object.keys(yt)) yt[f] += fsCounts[f] || 0;
        return { ...yt, unmatchedFreesound: freesound.unmatchedCount(fsMap, new Map([...fsUsers].map(([k, u]) => [k.split(':')[2], u]))) };
    }));

    ipcMain.handle('stock:rescanFolders', wrap(() => { folderSource.rescan(); youtube.rescanExisting(); freesound.rescanExisting(); tagger.refresh(); }));

    // ---------- AI tags (Settings → AI) ----------
    // The panel runs the background loop: one step at a time while the user is idle.
    const tidyTags = apply => {
        const min = Number(settings.get('aiTagMinFiles'));
        return tags.tidy(new Set(tagger.vocabNames().map(n => n.toLowerCase())), { apply: !!apply, min: [2, 3, 5, 10].includes(min) ? min : 3 });
    };
    let tidiedIdle = false; // run the minimum-files tidy once per idle stretch, not on every poll
    ipcMain.handle('stock:aiStep', wrap(async () => {
        const r = await tagger.step();
        if (!r.idle) tidiedIdle = false;
        else if (!tidiedIdle) { tidiedIdle = true; tidyTags(true); }
        return r;
    }));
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
    ipcMain.handle('stock:tagList', wrap(() => tags.counts(descriptive)));
    ipcMain.handle('stock:tagTidy', wrap(apply => tidyTags(apply)));
    // "Ask AI" (Settings → AI): the answer plus proposals; nothing changes until aiApply.
    ipcMain.handle('stock:aiAsk', wrap(text => assistant.ask(new ai.AiClient(ai.connection(settings), null, devlog), text)));
    ipcMain.handle('stock:aiApply', wrap(async id => {
        const r = assistant.apply(id);
        if (r.ui && r.ui.open) { shell.openExternal(r.ui.open); delete r.ui; }
        if (r.ui && r.ui.regroup) { await regroupFromAssistant(r.ui.regroup); delete r.ui; r.regrouped = true; }
        return { ...r, collections: library.collections(), settings: settings.all() };
    }));
    ipcMain.handle('stock:aiDismiss', wrap(id => assistant.dismiss(id)));
    ipcMain.handle('stock:aiAskReset', wrap(() => assistant.reset()));
    ipcMain.handle('stock:aiTest', wrap(id => ai.testConnection(settings, null, String(id || ''), devlog)));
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
        const f = fileOf(key);
        const a = assetFor(key);
        // getBytes is lazy: a file already downloaded is read locally, never refetched from the site.
        return localMedia.cardWave(key, f && f.file, async () => {
            const url = a.preview || await streamOf(a).catch(() => null);
            return url ? previewCache.bytes(`${key}|preview`, url) : null;
        });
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
        const [ffmpeg, yt] = await Promise.all([normalizer.status(), ytdlp.status()]);
        const status = { ffmpeg, ytdlp: yt };
        for (const tool of ['ffmpeg', 'ytdlp']) devlog.info('app', 'tool discovery', { event: 'dependency.tool', tool, available: !!status[tool].ok });
        return status;
    }));

    ipcMain.handle('stock:updateYtdlp', wrap(() => ytdlp.update()));
    // Installs yt-dlp unless one is already there (then reports it and changes nothing).
    ipcMain.handle('stock:installYtdlp', wrap(async () => {
        const r = await installYtdlp({ dir: appDir(), detect: async () => { ytdlp.bin = null; try { await ytdlp.find(); return { version: ytdlp.version, path: ytdlp.bin }; } catch { return null; } } });
        ytdlp.bin = null;
        return r;
    }));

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

    ipcMain.handle('stock:freesoundLogin', wrap(() => freesoundAuth.login({ BrowserWindow, parent: mainWindow, settings, fetchFn: fetch })));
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

// Keep the window inside its display's work area (chunk 90); lowers the minimum on screens smaller than it.
function fitWindow(onlyIfLarger) {
    if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || mainWindow.isMaximized() || mainWindow.isFullScreen()) return;
    const b = mainWindow.getBounds();
    const wa = screen.getDisplayMatching(b).workArea;
    mainWindow.setMinimumSize(Math.min(MIN.width, wa.width), Math.min(MIN.height, wa.height));
    if (onlyIfLarger && b.width <= wa.width && b.height <= wa.height) return; // a user may park it partly off-screen
    const f = fitBounds(wa, b);
    if (f.x !== b.x || f.y !== b.y || f.width !== b.width || f.height !== b.height) mainWindow.setBounds(f);
    applyUiScale();
}

function createWindow() {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) || screen.getPrimaryDisplay();
    const init = initialSize(display.workArea);
    mainWindow = new BrowserWindow({
        width: init.width, height: init.height, x: init.x, y: init.y, minWidth: init.minWidth, minHeight: init.minHeight,
        useContentSize: true, backgroundColor: '#1b1b1d', title: 'Stock Browser',
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.js'), zoomFactor: uiScale({ displayHeightDip: display.size.height, contentW: init.width, contentH: init.height, mode: settings.get('uiScale') }) },
    });
    mainWindow.setMenu(null);
    mainWindow.webContents.session.setPermissionRequestHandler((wc, perm, cb) => cb(perm === 'clipboard-sanitized-write'));
    fitWindow(); // corrects the frame estimate with the real one
    mainWindow.webContents.setVisualZoomLevelLimits(1, 1); // pinch must not change the zoom
    let scaleTimer = null;
    const rescale = () => { clearTimeout(scaleTimer); scaleTimer = setTimeout(applyUiScale, 200); };
    mainWindow.webContents.on('did-finish-load', () => {
        lastScale = 0; applyUiScale();
        if (ytdlp.paused()) mainWindow.webContents.send('stock:ytdlpNotice', { botCheckUntil: ytdlp.pausedUntil, resumed: true });
    });
    mainWindow.on('resize', rescale);
    mainWindow.on('moved', () => { fitWindow(true); rescale(); });
    mainWindow.webContents.on('render-process-gone', (e, d) => devlog.error('app', 'panel process gone', { event: 'renderer.gone', reason: d.reason, exitCode: d.exitCode }));
    mainWindow.webContents.on('unresponsive', () => devlog.error('app', 'panel stopped responding', { event: 'renderer.unresponsive' }));
    mainWindow.webContents.on('responsive', () => devlog.info('app', 'panel responding', { event: 'renderer.responsive' }));
    mainWindow.webContents.on('console-message', (e, level, message, line, source) => {
        if (level >= 3) devlog.renderer({ kind: 'console', message: String(message).slice(0, 800) });
        else if (level >= 2) devlog.warn('ui', 'console warning', { event: 'renderer.warning' });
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
    devlog.snapshot();
    devlog.monitor();
    youtube.existingFiles(settings); // start looking for earlier yt-dlp downloads right away
    registerHandlers();
    createWindow();
    for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(ev, () => { fitWindow(); applyUiScale(); });
    // Previews older than a day go, at start and every hour.
    setTimeout(() => previewCache.sweep(), 5000);
    setInterval(() => previewCache.sweep(), 60 * 60 * 1000).unref();
    // Converted copies of untouched projects go too, when switched on (Settings → Sound → Convert when added).
    const cleanConverted = () => { if (settings.get('cleanConverted')) try { conversions.sweep(30); } catch { /* try again next hour */ } };
    setTimeout(cleanConverted, 10000);
    setInterval(cleanConverted, 60 * 60 * 1000).unref();
});

app.on('window-all-closed', () => app.quit());
app.on('child-process-gone', (event, details) => devlog.error('app', 'child process gone', {
    event: 'process.childGone', kind: details.type, reason: details.reason, exitCode: details.exitCode,
}));

app.on('before-quit', () => {
    try {
        require('./core/normalize').killAll(); require('./core/localmedia').killAll();
        ytdlp.killAll(); // no yt-dlp left running after the panel closes
        localMedia.flushTags();
        require('./core/sources/folders').flush();
        if (WorkflowIntegration && bridge.resolve) {
            try { WorkflowIntegration.CleanUp(); } catch { /* quitting anyway */ }
        }
    } finally { devlog.close(); }
});
