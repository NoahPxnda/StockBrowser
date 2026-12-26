const T0 = performance.now(); // start-up timings: see "startup" in the dev log
// Stock Browser: Electron main process.
// Runs as a DaVinci Resolve Workflow Integration plugin, or standalone with `electron .`
// (then "Add to timeline" is off, but search, previews, downloads and dragging all work).
const { app, BrowserWindow, ipcMain, Menu, shell, dialog, nativeImage, clipboard, session, screen, nativeTheme } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { DevLog } = require('./core/devlog');
const { MemoryMonitor, ramGuard } = require('./core/devmemory');
const { folderToOpen } = require('./core/folderopen');
const { safeFolderPatch } = require('./core/folderpatch');
const VERSION = require('./package.json').version;
const DEV_BUILD = !app.isPackaged && fs.existsSync(path.join(__dirname, '..', '.git'));
// Capture startup failures before settings, migrations and services are loaded.
const uninstall = require('./core/uninstall');
const devlog = new DevLog(path.join(app.getPath('userData'), 'logs'));
const memoryMonitor = DEV_BUILD ? new MemoryMonitor(() => app.getAppMetrics(), devlog) : null;
devlog.start({ version: VERSION, electron: process.versions.electron, node: process.versions.node,
    chrome: process.versions.chrome, platform: process.platform, arch: process.arch, release: os.release(), packaged: app.isPackaged },
    path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'StockBrowser', 'diagnostics.json'));
process.on('uncaughtException', error => devlog.error('app', 'uncaught exception', { event: 'process.uncaught', error }));
process.on('unhandledRejection', error => devlog.error('app', 'unhandled rejection', { event: 'process.rejection', error }));
const { Settings } = require('./core/settings');
const { writeJsonAtomic } = require('./core/jsonfile');
const { applyResolveLifecycle, holdsWindow } = require('./core/resolvelife');
const { openedByResolve, restart } = require('./core/restart');
const { buildSetup, readSetup, previewSetup } = require('./core/setupfile');
const { toolPathOk } = require('./core/toolpath');
const { Searcher, sourceInfo, resolveAsset, applyNewSourceDefaults, SOURCES, KEY_SETTING } = require('./core/search');
const { Library, saveGroup, SAVE_DIRS } = require('./core/library');
const { usageText } = require('./core/usage');
const { uiScale, initialSize, fitBounds, MIN } = require('./core/uiscale');
const { ResolveBridge, DEFAULT_BINS } = require('./core/resolve');
const { scanHealth, findMovedMany } = require('./core/libraryhealth');
const dup = require('./core/duplicates');
const freesoundAuth = require('./core/freesoundAuth');
const groupcover = require('./core/groupcover');
const { Normalizer, soundSettings, timelineNormalize } = require('./core/normalize');
const { Converter, chooseProfile } = require('./core/convert');
const Opts = require('./core/convertopts');
const { Conversions } = require('./core/conversions');
const { dragSection, dragPrefers } = require('./core/clipprep');
const { applyFilters } = require('./core/filters');
const { remember: rememberAssets } = require('./core/librarypage');
const Actions = require('./core/actions');
const folderSource = require('./core/sources/folders');
const youtube = require('./core/sources/youtube');
const freesound = require('./core/sources/freesound');
const { install: installYtdlp, installDeno, appDir } = require('./core/ytdlpinstall');
const { YtDlp, cookiesFile, saveCookies, qualityLabel, videoIdFromName, youtubeStem, isVideoOnlyName } = require('./core/ytdlp');
const { throwIfCancelled, cancelledError } = require('./core/cancel');
const { testKey } = require('./core/keytest');
const { LocalMedia } = require('./core/localmedia');
const { groupCover, savedGroupCover, coverCandidates, albumExists } = require('./core/covers');
const { clean: cleanOrganizationName, DIVISIONS, TAG_LIMIT } = require('./core/organization');
const { importDrop, undoDrop, replanDrop, wavDuration } = require('./core/dropimport');
const { within } = require('./core/diskview');
const { PreviewCache } = require('./core/previewcache');
const { isLink, resolveLink } = require('./core/links');
const { downloadPlaylist: playlistDownload, listTracks, trackStem, safeId } = require('./core/playlist');
const { Updater } = require('./core/updater');
const { ReleaseNotes } = require('./core/releasenotes');
const { Tags } = require('./core/tags');
const { tagKey, siteTags } = require('./core/tagnames');

const startup = { modules: Math.round(performance.now() - T0) };
const PLUGIN_ID = 'com.noahp.stockbrowser';
const PREVIEW_MAX_BYTES = 30 * 1024 * 1024; // bigger previews (long Archive recordings) play without levelling

const shortcuts = require('./core/shortcuts');
let WorkflowIntegration = null;
try {
    WorkflowIntegration = require('./WorkflowIntegration.node');
} catch {
    // Not inside Resolve (or the module is missing): standalone mode.
}
devlog.environment.resolve = !!WorkflowIntegration;
devlog.info('app', 'integration discovery', { event: 'dependency.resolve', available: !!WorkflowIntegration });

const settings = new Settings();

applyNewSourceDefaults(settings);
if (!settings.get('klipyCustomer')) settings.update({ klipyCustomer: require('crypto').randomUUID() });

const searcher = new Searcher(settings, fetch, devlog);
const library = new Library(settings, fetch, devlog);
// Asked each time: OneDrive may move Documents while the panel runs.
const licensesDir = () => path.join(app.getPath('documents'), 'Stock Browser', 'Licenses');
library.recordsDir = licensesDir;
// Bookkeeping after a placement that already happened: its failure is logged, never fails the placement.
const markUsedSafely = (key, project) => {
    try { library.markUsed(key, project); } catch (e) { devlog.warn('library', 'markUsed failed', { key, error: e.message }); }
};
// Unfinished downloads from a crash: removed in the background, a day after they stopped growing.
setTimeout(() => library.cleanStaleParts().catch(e => devlog.warn('library', 'stale part cleanup failed', { error: e.message })), 15000).unref();
// The index, tags and conversion records live in the app's data folder, thumbnails in its cache (core/appdirs.js).
// Moved once, safely: a failed step leaves the old place in use. Runs again when the library folder changes.
const appdirs = require('./core/appdirs');
const moveAppData = previous => { try { return appdirs.migrateAll(settings, library, previous); } catch { return null; } };
moveAppData();
const { LibraryOrganization } = require('./core/libraryorganization');
const { openDraft } = require('./core/organizationdraft');
const { draftSlot } = require('./core/draftslot');
const { runSteps } = require('./core/ipc/organization');
const { resolveGroupCover } = require('./core/groupcover');
const tags = new Tags(settings);
const organization = new LibraryOrganization({ tags, file: path.join(path.dirname(settings.file), 'organization.json'), downloads: () => library.list({ organization: null }), filesOf: a => library.ownFiles(a.key), version: () => { library.readIndex(); return library.keysVersion; } });
folderSource.setOrganization(organization);
library.organization = organization;
// Edit library works on a draft until Done. While one is open, everything the panel shows and edits goes through org();
// background writers (scans, downloads, Explorer drops, file moves) keep writing the real organization.
const editDraft = draftSlot({
    real: organization,
    open: () => openDraft(organization),
    run: runSteps,
    afterSave: saved => applyCategories(saved.categories),
    use: shown => {
        folderSource.setOrganization(shown || organization);
        library.organization = shown || organization;
        searcher.cache.clear();
    },
});
const org = () => editDraft.org() || organization;
const orgView = new Proxy({}, { get: (_, k) => { const o = org(), v = o[k]; return typeof v === 'function' ? v.bind(o) : v; } });
// Closing or restarting with unsaved changes: the panel asks Save / Discard first, then tries again.
function askBeforeLeaving() {
    if (!editDraft.draft()?.dirty() || !mainWindow || mainWindow.isDestroyed() || mainWindow.webContents.isCrashed()) return false;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.webContents.send('stock:askLeave');
    return true;
}
// Your music / sound effect corrections win over what the sites say, in every search.
searcher.categoryOverrides = () => library.categoryOverrides();
searcher.knownDuration = a => a.duration || (a.path ? localMedia.measuredDuration(a.path) : 0);
// Tags (own, from sites and from earlier AI tagging): searched like names, and the Tag filter, in the Library and your folders.
const descriptive = (key, tag) => {
    if (!tag.ai) return true;
    if (!org().doc) return false;
    const assets = org().index().assets;
    // AI tags used by fewer than 3 files of a kind stay hidden.
    return tags.eligible(key, tag, assets, 3)
        && !org().context(key).split(' / ').some(name => tagKey(name) === tagKey(tag.name));
};
tags.include = descriptive;
const descriptiveTags = key => tags.shown(key);
const tagNames = key => descriptiveTags(key).map(t => t.name);
searcher.tagsOf = tagNames;
const bridge = new ResolveBridge(WorkflowIntegration, PLUGIN_ID);
const normalizer = new Normalizer(settings, undefined, devlog);
const conversions = new Conversions(() => appdirs.libraryDataDir(settings));
const converter = new Converter(normalizer, () => path.join(settings.get('libraryDir')), { conversions, saveTo: () => (settings.get('convertSaveTo') === 'beside' ? 'beside' : 'library') });
const ytdlp = new YtDlp(settings, () => normalizer.ffmpeg().catch(() => null), devlog);
const localMedia = new LocalMedia(settings, () => normalizer.ffmpeg(), nativeImage);
// Music tags (album, genre, year) of your own files: cached ones are used at once, loose tracks are read in the background.
folderSource.setTagsReader(f => localMedia.cachedTags(f));
// Directory facts between launches: a fresh session revalidates from disk instead of a cold scan.
folderSource.setCacheFile(path.join(app.getPath('userData'), 'folder-index.json'));
// Slow-library diagnostics: one dev-log line per index/organization stage (only when checks are on).
// Freeze entries name the longest of these stages either way.
const traceStage = area => (event, fields) => {
    devlog.note('step', event, fields.ms);
    if (devlog.checks) devlog.info(area, event, { event, ...fields });
};
folderSource.setTrace(traceStage('folders'));
organization.setTrace(traceStage('organization'));
searcher.readTags = f => localMedia.tags(f);
// What is already read about a file's frame rate; nothing is read here (see stock:readFps).
const knownFps = a => a.fps || localMedia.cachedFps(a.localFile || a.path || '', true) || 0;
searcher.knownFps = knownFps;
devlog.checks = settings.get('devMode') == null ? !app.isPackaged : !!settings.get('devMode');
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
// installer/build.ps1 puts the release pictures into updates/media; the source folder has them in docs/media.
const releaseNotes = new ReleaseNotes(settings, { current: VERSION, feed: updater.feed, dir: path.join(__dirname, 'updates'), mediaDirs: [path.join(__dirname, 'updates/media'), path.join(__dirname, '../docs/media')] });
const COMPAT_EXT = /\.(webm|ogv|ogg|oga|opus)$/i; // formats Resolve can't open (well); converted with ffmpeg
let ytEarlier = new Map(); // video ID -> files from earlier yt-dlp downloads (refreshed on each search)

// Assets the panel has been shown, by key. The panel only ever sends keys back,
// so download URLs always come from the sites' own responses.
const assets = new Map();
const TEXT_MENU = [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { type: 'separator' }, { role: 'selectAll' }];
let mainWindow = null;

function remember(items) { rememberAssets(assets, items); }

function assetFor(key) {
    const a = assets.get(key);
    if (!a) throw new Error('That result has expired. Search again.');
    return a;
}

// Adds "downloaded" and "in this project" flags to a list of assets.
// `ready` means the file that goes into Resolve exists.
// Files from your own folders count as "on disk" where they are; they never go into the library.
// YouTube videos found in your yt-dlp folders count as "your file" (never downloaded again).
let fsEarlier = new Map(); // Freesound id -> earlier files (see freesound.existingFiles)
const fsUsers = new Map(); // freesound key -> uploader of the latest result seen
// onDisk: Set of folder-result keys already known to exist (decorate checks them without blocking); otherwise checked here.
function libraryStatus(keys, onDisk = null, prefer = undefined) {
    const out = library.status(keys.filter(k => !k.startsWith('folders:')), { prefer });
    for (const k of keys) {
        const a = k.startsWith('folders:') && assets.get(k);
        if (a && (onDisk ? onDisk.has(k) : fs.existsSync(a.localFile))) out[k] = { quality: 'on disk', path: a.localFile, usePath: a.localFile };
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

// The same, with the per-file existence checks done in parallel off the main thread (a NAS folder makes the sync ones visible while scrolling).
async function libraryStatusAsync(keys) {
    const onDisk = new Set();
    await Promise.all(keys.map(async k => {
        const a = k.startsWith('folders:') && assets.get(k);
        if (a && a.localFile && await fs.promises.access(a.localFile).then(() => true, () => false)) onDisk.add(k);
    }));
    return libraryStatus(keys, onDisk);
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
async function trackCover(a, cache) {
    if (!(a.kind === 'audio' && !a.playlist && a.localFile)) return null;
    const album = org().albumFor(a.key);
    if (!album) return null;
    if (!cache.has(album.id)) cache.set(album.id, groupcover.effectiveTrackCover(a, org(), folderCover));
    const c = await cache.get(album.id);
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

async function decorate(items, { sidebar = false } = {}) {
    if (items.some(a => a.source === 'youtube')) ytEarlier = youtube.existingFiles(settings, poolFresh);
    if (items.some(a => a.source === 'freesound')) {
        fsEarlier = freesound.existingFiles(settings, poolFresh);
        for (const a of items) if (a.source === 'freesound') { fsUsers.delete(a.key); fsUsers.set(a.key, a.author); }
        while (fsUsers.size > 5000) fsUsers.delete(fsUsers.keys().next().value);
    }
    const status = await libraryStatusAsync(items.map(a => a.key));
    const paths = Object.values(status).map(s => s.usePath).filter(Boolean);
    // From the cached Media Pool map only; when a fresh one is ready the panel is told to update its badges.
    const inProject = new Set((await bridge.inProject(paths, { onFresh: poolFresh }).catch(() => [])).map(p => p.toLowerCase()));
    const fixes = library.categoryOverrides();
    const albumCovers = new Map();
    return Promise.all(items.map(async (a, i) => {
        a = org().asset(a);
        const s = status[a.key];
        const file = a.localFile || a.path || (s && !/@\d/.test(s.quality) && s.usePath);
        const fps = a.kind === 'video' && file ? knownFps({ fps: a.fps, localFile: file }) : 0;
        return {
            ...a, ...(fps ? { fps } : {}), downloaded: s ? s.quality : null, ready: !!(s && s.usePath), aiTags: tagsForOwn(a),
            ...(fixes[a.key] ? { category: fixes[a.key] } : {}),
            // The first cards only: a folder can hold thousands, and each picture is a disk check.
            ...(i < 60 ? await savedPicture(a) : null),
            ...(!sidebar && await trackCover(a, albumCovers) || {}),
            // Downloaded: the player plays the file on disk instead of streaming the preview.
            // A downloaded part never stands in for the clip in the player: marks count from the clip's start.
            ...(s && s.usePath && !a.localFile && !/@\d/.test(s.quality) ? { localFile: s.usePath } : {}),
            inProject: !!(s && s.usePath && inProject.has(s.usePath.toLowerCase())),
        };
    }));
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
            const folder = library.downloadDir(asset, asset.inPlaylist.name);
            if (folder !== library.saveDir(asset)) await playlistFolderReady(asset.inPlaylist.key, folder);
            const o = variant.opts;
            stem = o.section || o.mode === 'video' ? youtubeStem(folder, { ...asset, id: safeId(asset.inPlaylist.fileId) }, o) : trackStem(folder, asset);
        } else if (asset.source === 'youtube') stem = youtubeStem(library.downloadDir(asset, 'youtube'), asset, variant.opts);
    }
    const needsLogin = asset.kind === 'audio' && settings.get('soundQuality') === 'original';
    // null = never logged in. A saved login that can't be renewed is told to the user below.
    let loginFailed = false;
    const token = needsLogin ? await freesoundAuth.validToken(fetch, settings).catch(() => { loginFailed = true; return null; }) : null;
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
    if (loginFailed && asset.source === 'freesound' && result.quality !== 'original') result.loginNote = 'Your Freesound login could not be renewed, so this is not the original file. Log in again in Settings.';
    // The thumbnail / album cover goes into the file (yt-dlp already does this for its downloads).
    if (!result.reused && !asset.ytdlp && !asset.gif && settings.get('embedCovers') !== false && (asset.kind === 'video' || asset.thumbIsArt)) {
        await normalizer.embedCover(result.path, library.thumbPath(key)).catch(() => false);
    }
    if (COMPAT_EXT.test(result.path)) {
        progressSender(key)(null); // converting: show the bar as busy
        const conv = await library.ensureDerived(key, result, 'compat', (input, stem) => normalizer.convertForResolve(input, stem, asset.kind, signal));
        result.path = library.replaceWithDerived(key, result, 'compat') || conv.path; // only the converted file stays
    }
    // After the conversion, so the record names the file that was kept. Not awaited: a slow Documents folder must not delay the download.
    library.flushRecords();
    // Normalizing sounds happens in Resolve when one goes on the timeline: the library keeps one file.
    // A fresh video that should have sound but doesn't: the panel says so, so it isn't taken for a broken download.
    const wantsSound = asset.kind === 'video' && !asset.audioOnly && !asset.gif && !(asset.ytdlp && asset.variants[0].opts.mode === 'video');
    if (!result.reused && wantsSound && await normalizer.hasAudio(result.path) === false) result.silent = true;
    if (!result.reused && asset.tags && settings.get('copySiteTags')) { try { tags.setSite(asset.key, siteTags(withCategory(asset))); } catch (e) { devlog.info('tags', 'site tags failed', { key, error: e.message }); } }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:progress', { key, fraction: 1, done: true, quality: result.quality });
    return { asset, ...result };
}

const playlistFolders = new Map(); // playlist key -> its folder, for "Show folder"
const playlistTracks = new Map();  // playlist key -> { title, keys } once opened (yt-dlp takes a few seconds)
// Oldest entries out, so the maps above stay small over a long session.
function capMap(map, max = 200) { while (map.size > max) map.delete(map.keys().next().value); }

// The folder exists, with the playlist's cover as folder.jpg (Windows shows it as the folder's picture).
async function playlistFolderReady(plKey, folder) {
    fs.mkdirSync(folder, { recursive: true });
    playlistFolders.set(plKey, folder); capMap(playlistFolders);
    const pl = assets.get(plKey);
    const cover = path.join(folder, 'folder.jpg');
    const url = pl && (pl.thumbLarge || pl.thumb);
    if (url && !fs.existsSync(cover)) await library.download(url, cover, {}).catch(() => {});
}

// Cover art accepted by the earlier organizer: shown only while the album's member set is the one that was reviewed.
const memberHash = keys => require('crypto').createHash('sha256').update([...keys].sort().join('\n')).digest('hex');
const AI_COVERS = () => path.join(app.getPath('userData'), 'covers', 'ai');
function aiCoverPath(groupId) {
    const state = org().doc?.state;
    const group = state?.groups.find(g => g.id === groupId);
    const accepted = group?.albumArtwork?.value;
    const cover = accepted ? { memberHash: accepted.memberHash, cover: accepted } : group?.enrichment?.value;
    if (!cover?.cover || !/^[0-9a-f]{64}\.(jpg|png|webp)$/.test(cover.cover.blob)) return null;
    const keys = state.placements.filter(p => p.groupId.value === groupId).map(p => p.assetKey);
    const file = path.join(AI_COVERS(), cover.cover.blob);
    return memberHash(keys) === cover.memberHash && fs.existsSync(file) ? file : null;
}
organization.acceptedCover = aiCoverPath;

// An album, series or season from your folders: covers come from the folder, the first track,
// or (when switched on) MusicBrainz.
function manualGroupCover(g) {
    const reviewed = org().coverOverride(g.id);
    return reviewed === undefined ? resolveGroupCover(g, settings.get('coverOverrides') || {}, org().doc?.migration) : reviewed;
}
function folderCover(group, find = groupCover) {
    return find(group, { localMedia, online: !!settings.get('onlineCovers'), fetchFn: fetch, cacheDir: localMedia.cacheDir(), custom: g => { const m = manualGroupCover(g); return m === undefined ? aiCoverPath(g.id) : m; } });
}

// A listed folder card's picture, when it was saved earlier: the card then draws with it instead of asking afterwards.
async function savedPicture(a) {
    if (a.source !== 'folders' || a.localThumb || a.thumb) return null;
    const p = a.group ? await folderCover(a.group, savedGroupCover).catch(() => null)
        : a.localFile && a.kind !== 'audio' ? localMedia.saved(a.localFile) : null;
    return p ? { localThumb: p } : null;
}

// The picture behind "Find covers online", "Choose a picture" or "Paste" as a data address, so the cover editor can
// crop it (a picture from another site could not be drawn onto a canvas). how: 'pick' | 'paste' | 'url'. undefined = cancelled.
const COVER_HOSTS = /^https:\/\/(coverartarchive\.org|archive\.org|[\w.-]+\.archive\.org|static\.tvmaze\.com|image\.tmdb\.org|(i|img)\.ytimg\.com|[\w-]+\.mzstatic\.com|[\w-]+\.dzcdn\.net|[\w-]+\.steamstatic\.com|[\w-]+\.theaudiodb\.com|lastfm\.freetls\.fastly\.net|lastfm[\w-]*\.akamaized\.net|imgs\.search\.brave\.com)\//i;
async function coverImage(how, arg) {
    const c = await groupcover.readCover(how, arg, { dialog, clipboard, parent: mainWindow, coverHosts: COVER_HOSTS, fetchFn: fetch });
    return c && `data:${c.type};base64,${c.buf.toString('base64')}`;
}

// "Change cover" on an album / series card (the work is in core/groupcover.js).
async function setGroupCover(key, how, arg, expectedRevision) {
    const g = assetFor(key).group;
    const revision = expectedRevision ?? org().current().revision;
    if (!g || !org().current().state.groups.some(group => group.id === g.id)) throw new Error('Group changed. Refresh and try again.');
    return groupcover.setGroupCover(g, how, arg, {
        settings, dir: path.join(app.getPath('userData'), 'covers'), dialog, clipboard, parent: mainWindow,
        coverHosts: COVER_HOSTS, fetchFn: fetch, folderCover,
        validate: bytes => !nativeImage.createFromBuffer(bytes).isEmpty(),
        save: file => organizationEdit(() => org().cover(g.id, file, revision)),
    });
}

// Album cards show the album and artist from the first track's tags (folder names otherwise).
async function folderCards(items) {
    return Promise.all(items.map(async a => {
        if (!(a.group && a.group.type === 'album' && a.group.first)) return a;
        return folderSource.withTags(a, await localMedia.tags(a.group.first).catch(() => null));
    }));
}

// Manual edits commit to the stable organization store. No media file is touched.
function organizationEdit(action) { const result = action(); searcher.cache.clear(); return result; }
const ungroupCard = (key, revision) => organizationEdit(() => org().ungroup(key, revision));
const setFranchiseTag = (key, tag) => organizationEdit(() => org().metadata(key, 'tag', cleanOrganizationName(tag).slice(0, TAG_LIMIT)));
const setDivider = (key, label) => organizationEdit(() => org().divider(key, label));

// What an album / series / season holds, as normal cards (an album's tracks wear its cover).
async function openFolderGroup(key, sidebar = false) {
    const r = await folderSource.openGroup(key, { settings, readTags: f => localMedia.tags(f), sidebar });
    if (!r) return { items: [], cancelled: true };
    if (r.group.group.type === 'album' && !sidebar) {
        const cover = await folderCover(r.group.group).catch(() => null);
        if (cover) for (const a of r.items) Object.assign(a, { localThumb: cover, thumbIsArt: true });
    }
    const items = await folderCards(r.items);
    remember(items);
    return { title: r.title, items: await decorate(items, { sidebar }), sections: r.sections || [], needsTags: r.needsTags };
}

// A playlist's videos as normal cards. category: the playlist's "Save as" choice for sounds.
async function openPlaylist(key, { category, sidebar } = {}) {
    if (key.startsWith('folders:')) return openFolderGroup(key, sidebar);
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
        playlistTracks.set(key, known); capMap(playlistTracks);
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
    playlistFolders.set(key, out.folder); capMap(playlistFolders);
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:progress', { key, fraction: 1, done: true });
    return out;
}

// Music or sound effect, corrected by the user. See Library.setCategory for when the file moves.
async function setCategory(key, category) {
    const a = assetFor(key);
    if (!['music', 'sfx'].includes(category)) throw new Error('Unknown category.');
    // In Edit library this is a draft step; the file moves on Done (applyCategories).
    const draft = editDraft.draft();
    if (draft?.org.current().state.assets.some(x => x.key === key && x.kind === 'audio')) {
        const label = `Marked “${a.title || 'a file'}” as ${category === 'sfx' ? 'a sound effect' : 'music'}`;
        organizationEdit(() => editDraft.group(() => org().setDivision(key, category), { label }));
        return { draft: true, label };
    }
    assets.set(key, { ...a, category });
    const s = libraryStatus([key])[key];
    // Your own files (folders, earlier yt-dlp downloads) are never moved, only labelled.
    if (s && ['on disk', 'your file'].includes(s.quality)) {
        organization.setDivision(key, category); // first: if it refuses, nothing is written
        library.setCategory(key, category);
        return { downloaded: true, moved: false, ownFile: true };
    }
    const file = s && (s.usePath || s.path);
    const inUse = !!file && (await bridge.inProject([file]).catch(() => [])).length > 0;
    const result = library.setCategory(key, category, { inUse });
    // shortcut: if this refuses (accepted album details), the file has already moved; check first if that gets reported.
    organization.setDivision(key, category);
    return result;
}

// After Edit library's Done: the label is saved, now the files follow. A move that fails leaves the file in its old folder.
async function applyCategories(list = []) {
    let moved = 0;
    const notMoved = [];
    // Ask Resolve first (async), then apply every change in one index write.
    const steps = [];
    for (const { key, category } of list) {
        try {
            if (!assets.has(key)) {
                const saved = library.readIndex().items[key]?.asset;
                if (saved) assets.set(key, saved); // after a restart the key is no longer among this session's results
            }
            const a = assetFor(key);
            assets.set(key, { ...a, category });
            const s = libraryStatus([key])[key];
            if (s && ['on disk', 'your file'].includes(s.quality)) { steps.push({ key, category, own: true }); continue; }
            const file = s && (s.usePath || s.path);
            steps.push({ key, category, inUse: !!file && (await bridge.inProject([file]).catch(() => [])).length > 0 });
        } catch (error) { notMoved.push({ title: assets.get?.(key)?.title || key, error: error.message }); }
    }
    const refuse = (key, error) => notMoved.push({ title: assets.get?.(key)?.title || key, error: error.message });
    try {
        library.batch(() => {
            for (const { key, category, own, inUse } of steps) {
                try {
                    const result = library.setCategory(key, category, own ? {} : { inUse });
                    if (!own && result?.moved) moved++;
                } catch (error) { refuse(key, error); }
            }
        });
    } catch (error) { // the one write at the end failed: batch() put every file back
        moved = 0; notMoved.length = 0;
        for (const { key } of steps) refuse(key, error);
    }
    return { moved, notMoved };
}

function wrap(fn) {
    return devlog.wrap(fn);
}

function diagnosticsStatus() {
    return { recording: !devlog.storageError, dir: devlog.dir, lastWrite: devlog.lastWrite, storageError: devlog.storageError };
}

// A newer search generation aborts the older one's site requests; calls without `gen` are never cancelled.
// A reloaded panel counts from 0 again, so navigation resets it (createWindow).
const searchGen = { id: 0, ctl: new AbortController() };

// Quit and restart both run this, once. It never writes settings, so a Reset stays reset.
let cleanedUp = false;
function cleanup() {
    if (cleanedUp) return;
    cleanedUp = true;
    memoryMonitor?.stop();
    try {
        require('./core/normalize').killAll(); require('./core/localmedia').killAll();
        ytdlp.killAll(); // no yt-dlp left running after the panel closes
        previewCache.clear(); // previews don't outlive the panel
        localMedia.flushTags();
        localMedia.flushFps();
        library.flushTouches();
        require('./core/sources/folders').flush();
        if (WorkflowIntegration && bridge.resolve) {
            try { WorkflowIntegration.CleanUp(); } catch { /* quitting anyway */ }
        }
    } finally { devlog.close(); }
}

let restarting = false;
async function restartApp({ reset = false } = {}) {
    if (restarting || askBeforeLeaving()) return;
    restarting = true;
    devlog.info('app', 'restart requested', { event: 'app.restart' });
    try {
        restarting = await restart({
            inResolve: openedByResolve(process.argv), reset,
            ask: async box => (await dialog.showMessageBox(mainWindow, box)).response,
            relaunch: () => app.relaunch(),
            exit: () => setImmediate(() => { try { cleanup(); } finally { app.exit(0); } }), // app.exit fires no quit events
        });
    } catch (e) {
        restarting = false;
        devlog.warn('app', 'restart failed', { error: e.message });
    }
}

function registerHandlers() {
    // Keep the operation context outside wrap, which preserves the existing IPC result shape.
    const handle = ipcMain.handle.bind(ipcMain);
    ipcMain.handle = (channel, fn) => handle(channel, (...args) => devlog.time('ipc', channel, () => fn(...args), { quiet: channel === 'stock:resolveStatus' || channel === 'stock:timelineSelection' }));
    ipcMain.on('stock:window', (event, action) => {
        if (!mainWindow || event.sender !== mainWindow.webContents) return;
        if (action === 'minimize') mainWindow.minimize();
        else if (action === 'maximize') mainWindow[mainWindow.isMaximized() ? 'unmaximize' : 'maximize']();
        else if (action === 'close') mainWindow.close();
    });
    ipcMain.on('stock:log', (event, payload, message) => {
        if (!mainWindow || event.sender !== mainWindow.webContents || !event.senderFrame || event.senderFrame !== mainWindow.webContents.mainFrame) return;
        if (payload && typeof payload === 'object' && payload.kind === 'startup') {
            const r = {};
            for (const k of ['stateLoaded', 'firstPaint', 'firstResults']) if (Number.isFinite(payload.marks?.[k])) r['renderer_' + k] = payload.marks[k];
            devlog.info('app', 'startup', { event: 'startup', ...startup, ...r });
        } else if (payload?.kind === 'ram.view') {
            if (memoryMonitor) {
                const provider = typeof payload.provider === 'string' && (payload.provider === 'all' || Object.hasOwn(SOURCES, payload.provider)) ? payload.provider : undefined;
                memoryMonitor.updateView({ ...payload, provider });
            }
        } else if (payload && typeof payload === 'object' && ['error', 'rejection', 'console'].includes(payload.kind)) {
            devlog.renderer({ kind: payload.kind, message: typeof payload.message === 'string' ? payload.message.slice(0, 800) : '',
                stack: typeof payload.stack === 'string' ? payload.stack.slice(0, 24000) : '' });
        } else if (payload === 'info' && typeof message === 'string' && message.startsWith('ready ')) {
            // Only the fixed words of a kept-page lookup: hit or miss, the Scope, the argument that differed.
            const found = /^ready (hit|miss): (online|library|folders)(?: \(\w+: ([\w-]+)[\w ]*\))?$/.exec(message);
            if (found) devlog.info('ui', 'scope.ready', { event: 'scope.ready', outcome: found[1], name: found[2], ...(found[3] && { why: found[3] }) });
        } else if (typeof payload === 'string' && ['info', 'warn', 'error'].includes(payload)) {
            devlog.write(payload, 'ui', 'renderer notice', { event: 'renderer.notice' });
        }
    });
    ipcMain.handle('stock:openLog', wrap(() => { fs.mkdirSync(devlog.dir, { recursive: true }); return shell.openPath(devlog.dir); }));
    ipcMain.handle('stock:diagnosticsStatus', wrap(() => diagnosticsStatus()));
    // Relaunch after the reply is sent, so the panel gets its answer before the process exits.
    ipcMain.handle('stock:restart', wrap(() => { restartApp(); return true; }));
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
        settingsDamaged: settings.damaged && path.basename(settings.damaged),
        indexFolder: appdirs.libraryDataDir(settings), // where this library's index, tags and conversion records are kept
        licensesFolder: (() => { try { return licensesDir(); } catch { return ''; } })(),
        diagnostics: diagnosticsStatus(),
        sources: sourceInfo(),
        resolve: await statusWithConversions(),
        inResolve: !!WorkflowIntegration,
        devDefault: DEV_BUILD,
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
        return { preview: a.preview, previewLarge: a.previewLarge, duration: a.duration, width: a.width, height: a.height, title: a.title, variants: a.variants, lazy: false };
    }));

    // Raw preview audio for the panel's playback levelling (see js/playback.js). Only URLs from
    // the site's own result or the downloaded file can be read. Returns null when too big.
    ipcMain.handle('stock:previewBytes', wrap(async (key, which) => {
        const a = assetFor(key);
        if (which === 'local') {
            const s = libraryStatus([key])[key];
            const file = (s && (s.usePath || s.path)) || a.localFile;
            if (!file || !fs.existsSync(file) || fs.statSync(file).size > PREVIEW_MAX_BYTES) return null;
            return fs.promises.readFile(file);
        }
        return previewCache.bytes(`${key}|${cacheName(a, which)}`, await previewUrl(a, which));
    }));

    // The site's preview file (fetched ahead into the cache), or null: videos hover from disk.
    ipcMain.handle('stock:previewFile', wrap(async (key, which = 'preview') => {
        const a = assetFor(key);
        if (which === 'local') return libraryStatus([key])[key]?.usePath || null;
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
        if (kind === 'video' && (a.kind !== 'video' || !['youtube', 'link'].includes(a.source))) return null;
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
        const roots = [...(settings.get('localFolders') || []), ...(settings.get('linkedPaths') || []), library.root];
        return scanHealth({ items: library.readIndex().items, roots, exists: ref => library.exists(ref), poolPaths });
    }));
    // action: 'relink' (keys + folder), 'remove' (keys), 'redownload' (keys), 'relinkPool' (paths + folder).
    ipcMain.handle('stock:healthFix', wrap(async ({ action, keys = [], paths = [], folder, preview, offlineRoot } = {}) => {
        const items = library.readIndex().items;
        if (action === 'remove') {
            const roots = [...(settings.get('localFolders') || []), ...(settings.get('linkedPaths') || []), library.root];
            // A file can return during the Library presence cache window. Check only the reviewed paths, uncached.
            const selected = Object.fromEntries(keys.map(key => [key, items[key]]).filter(([, entry]) => entry));
            const live = scanHealth({ items: selected, roots, exists: ref => fs.existsSync(library.abs(ref)) });
            const entries = offlineRoot ? live.offline.find(o => o.root === offlineRoot)?.entries : live.missing;
            const files = new Map((entries || []).map(e => [e.key, e.file]));
            if (!Array.isArray(preview) || !keys.length || keys.some((key, i) =>
                !files.has(key) || preview[i]?.key !== key || preview[i].file !== files.get(key))) {
                throw new Error('Library entries changed. Check Library health again.');
            }
            library.removeEntries(keys);
            return { done: keys.length };
        }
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
        const wanted = [];
        for (const k of keys) {
            const e = items[k] || {}; // each quality is its own file, so each is searched for
            for (const f of Object.values(e.files || {})) wanted.push({ key: k, ref: f.file, name: path.basename(f.file), size: f.bytes });
        }
        const found = findMovedMany(folder, wanted);
        const map = {};
        for (const w of wanted) { const hit = found.get(`${w.name.toLowerCase()}|${w.size}`); if (hit) (map[w.key] ||= {})[w.ref] = hit; }
        const done = Object.keys(map).length;
        if (done) library.relinkEntries(map);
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
        const bySize = new Map(), current = new Set();
        for (const e of Object.values(items)) {
            if (!e.asset || e.asset.source === 'folders') continue;
            for (const f of Object.values(e.files || {})) {
                const file = library.abs(f.file);
                let st; try { st = await fs.promises.stat(file); } catch { continue; }
                current.add(file);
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
        for (const f of dupHashes.keys()) if (!current.has(f)) dupHashes.delete(f); // deleted files
    };
    // 8x8 grey average hash (64 bits) of a file's thumbnail, remembered per file size + date.
    const dupPrepare = async items => {
        const current = new Set();
        for (const e of Object.values(items)) {
            const kind = e.asset && e.asset.kind;
            if (kind !== 'video' && kind !== 'image') continue;
            for (const f of Object.values(e.files || {})) {
                const file = library.abs(f.file);
                let st; try { st = await fs.promises.stat(file); } catch { continue; }
                current.add(file);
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
        for (const f of dupFp.keys()) if (!current.has(f)) dupFp.delete(f);
    };
    const dupCtx = async () => {
        const placements = (() => {
            try { return organization.current().state.placements.filter(p => p.groupId.origin === 'manual').map(p => p.assetKey); } catch { return []; }
        })();
        await dupPrepare(library.readIndex().items);
        await dupPrepareHashes(library.readIndex().items);
        // Check after preparation, including on apply. Only a completed traversal can verify an empty Pool.
        const poolPaths = await bridge.poolFiles().then(clips => clips.map(c => c.path)).catch(() => null);
        return { lib: library, tags, poolPaths, placements, trashItem: f => shell.trashItem(f), sizeOf: f => fs.statSync(f).size, hashOf: dupHash, fingerprint: f => dupFp.get(f)?.fp ?? null };
    };
    ipcMain.handle('stock:dupScan', wrap(async () => {
        const ctx = await dupCtx();
        const items = library.readIndex().items;
        const groups = dup.findDuplicates({ items, libraryDir: library.root, abs: r => library.abs(r), sizeOf: ctx.sizeOf, hashOf: ctx.hashOf, fingerprint: ctx.fingerprint, durationOf: e => e.asset.duration });
        const use = { items, collections: library.collections(), poolPaths: ctx.poolPaths || [], placements: ctx.placements };
        return {
            groups: groups.map(g => {
                const copies = g.copies.map(c => {
                    const jpg = dupFp.get(c.files[0])?.thumb;
                    const img = jpg && nativeImage.createFromPath(jpg);
                    return { ...c, used: dup.usageOf(c, use), thumb: img && !img.isEmpty() ? img.resize({ width: 160 }).toDataURL() : '' };
                });
                return { ...g, copies, suggest: dup.suggest(g, Object.fromEntries(copies.map(c => [c.key, c.used]))) };
            }),
            poolChecked: ctx.poolPaths !== null,
        };
    }));
    ipcMain.handle('stock:dupApply', wrap(async ({ groupId, keep, remove } = {}) => {
        const r = await dup.applyGroup(await dupCtx(), { group: { id: groupId }, keep, remove });
        devlog.info('library', 'duplicates removed', { group: groupId, kept: keep, removed: remove.length, bytes: r.bytes });
        return r;
    }));
    // Library pick bar: Remove (forget, files stay) or Delete (Recycle Bin, trash: true).
    ipcMain.handle('stock:libraryRemove', wrap(async ({ keys = [], trash = false } = {}) => {
        // Your own files are found by key among the scanned files, never by a path the page sends.
        // A hidden on-disk twin is the download itself, not another owner of its file.
        const scanned = new Map((await folderSource.libraryFiles(settings, { listedOnly: trash })).map(f => [folderSource.fileKey(f), f]));
        const picked = [...new Set(keys)];
        const own = !trash && new Set((await folderSource.libraryFiles(settings, { ownOnly: true })).map(folderSource.fileKey));
        const skip = [], failed = new Map();
        for (const key of trash ? [] : picked) {
            const f = scanned.get(key);
            if (!f) continue;
            if (own.has(key)) failed.set(key, 'it is in Your folders: delete it, or remove its folder in Settings');
            else skip.push(f.path.toLowerCase());
        }
        if (skip.length) settings.update({ linkSkip: [...new Set([...(settings.get('linkSkip') || []), ...skip])] });
        const lib = await library.discard(picked.filter(k => trash || !scanned.has(k)), { trash, scanned, trashItem: f => shell.trashItem(f) });
        if (trash || skip.length) folderSource.rescan(trash ? undefined : 'links');
        for (const x of lib.failed) failed.set(x.key, x.error);
        const r = { ...lib, removed: lib.removed + skip.length, failed: [...failed].map(([key, error]) => ({ key, error })) };
        devlog.info('library', trash ? 'items deleted' : 'items removed', { removed: r.removed, failed: r.failed.length });
        return r;
    }));
    ipcMain.handle('stock:downloadPlaylist', wrap(downloadPlaylist));
    ipcMain.handle('stock:openPlaylist', wrap(openPlaylist));
    ipcMain.handle('stock:prepareAlbum', wrap(key => {
        if (key === null) return folderSource.clearAlbums();
        return folderSource.prepareAlbum(key, settings);
    }));
    ipcMain.handle('stock:cancelAlbumDetails', wrap(() => folderSource.cancelAlbumDetails()));
    ipcMain.handle('stock:openPlaylistFolder', wrap(key => {
        const f = playlistFolders.get(key);
        if (!f) throw new Error('Download the playlist first.');
        return shell.openPath(f);
    }));

    ipcMain.handle('stock:search', wrap(async ({ gen, ...params }) => {
        let signal;
        if (Number.isFinite(gen)) {
            if (gen > searchGen.id) { searchGen.ctl.abort(); searchGen.id = gen; searchGen.ctl = new AbortController(); }
            signal = gen < searchGen.id ? AbortSignal.abort() : searchGen.ctl.signal;
        }
        const result = await searcher.search({ ...params, signal });
        if (result.cancelled) return { items: [], errors: [], hasMore: false, cancelled: true };
        // Shown and hidden results get the same treatment as one list.
        let items = [...result.items, ...(result.hiddenItems || [])];
        if (params.site === 'folders') items = await folderCards(items);
        remember(items);
        items = await decorate(items);
        return { ...result, items: items.slice(0, result.items.length), hiddenItems: items.slice(result.items.length) };
    }));

    const { currentProject, libraryItems } = require('./core/ipc/library').register(ipcMain, { bridge, devlog, decorate, library, folderSource, settings, applyFilters, tagNames, organization: orgView, remember, wrap, knownFps });

    // Frame rates of your own videos, read in the background: one file per call (the panel calls while idle).
    let fpsQueue = [], fpsBuilt = 0, fpsReading = false;
    ipcMain.handle('stock:readFps', wrap(async () => {
        if (fpsReading) return { left: fpsQueue.length || 1, read: 0 };
        fpsReading = true;
        try {
            if (!fpsQueue.length && Date.now() - fpsBuilt > 10 * 60000) {
                fpsBuilt = Date.now();
                const own = (await folderSource.libraryFiles(settings)).filter(f => f.kind === 'video').map(f => f.path);
                const downloads = library.list({ kind: 'video' }).map(a => a.localFile);
                // Network shares are left alone: reading them can stall.
                fpsQueue = [...new Set([...own, ...downloads])].filter(f => f && !/^\\\\/.test(f));
            }
            const end = Date.now() + 20; // files already read cost a look-up each
            let read = 0;
            while (fpsQueue.length && Date.now() < end) {
                const file = fpsQueue.pop();
                if (localMedia.cachedFps(file) !== null) continue;
                if (await localMedia.readFps(file) !== null) read = 1;
                break;
            }
            return { left: fpsQueue.length, read };
        } finally { fpsReading = false; }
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
        const typed = kind ? all.filter(i => (kind === 'audio' || kind === 'music' ? i.kind === 'audio' && (i.category === 'music') === (kind === 'music') : i.kind === kind)) : all;
        const items = applyFilters(typed, filters);
        const shown = new Set(items);
        return { items, hidden: typed.filter(i => !shown.has(i)) };
    };
    ipcMain.handle('stock:collectionItems', wrap(async params => {
        const { items, hidden } = await collectionAll(params);
        const joined = [...items, ...hidden];
        remember(joined);
        const out = await decorate(joined);
        return { items: out.slice(0, items.length), hiddenItems: out.slice(items.length), hidden: hidden.length, errors: [], hasMore: false, exhausted: [] };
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
        else if (site === 'library') { ({ items: pool } = await libraryItems({ query, kind, filters, tag, project })); total = pool.length; }
        else if (site === 'collections' && collection) { ({ items: pool } = await collectionAll({ id: collection, query, kind, filters })); total = pool.length; }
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
        if (on) library.addToCollection(id, [].concat(key).map(assetFor)); // one save for many
        else library.removeFromCollection(id, key);
        return library.collections();
    }));

    ipcMain.handle('stock:refreshFlags', wrap(async keys => {
        const items = keys.map(k => assets.get(k)).filter(Boolean);
        return (await decorate(items)).map(a => ({ key: a.key, downloaded: a.downloaded, ready: a.ready, inProject: a.inProject }));
    }));

    let resetting = false;
    const resetToDefaults = wrap(async (options, contents) => {
        if (resetting || restarting) throw new Error('Stock Browser is already restarting.');
        if (cancels.size) {
            throw new Error('Wait for active downloads to finish before resetting.');
        }
        settings.resetToDefaults(options);
        resetting = true;
        try {
            if (options.keepWebsites === false) await contents.session.clearStorageData({ storages: ['localstorage'] });
            else await contents.executeJavaScript(`
                for (const key of Object.keys(localStorage)) {
                    if (key !== 'websites-list-v1') localStorage.removeItem(key);
                }
            `);
        }
        catch (e) { devlog.warn('app', 'could not clear panel storage during reset', { error: e.message }); }
        restartApp({ reset: true });
    });
    ipcMain.handle('stock:resetToDefaults', (event, options) => {
        if (!mainWindow || event.sender !== mainWindow.webContents || event.senderFrame !== event.sender.mainFrame) {
            return { ok: false, error: 'Reset can only be started from Stock Browser Settings.' };
        }
        return resetToDefaults(event, options, event.sender);
    });
    ipcMain.handle('stock:saveSettings', wrap(patch => {
        if (resetting) throw new Error('Stock Browser is restarting.');
        patch = safeFolderPatch(patch, { localFolders: settings.get('localFolders'), youtubeFolders: settings.get('youtubeFolders'), linkedPaths: settings.get('linkedPaths'), linkSkip: settings.get('linkSkip') });
        delete patch.updateFeed; // only the installer sets the feed
        if ('searchDefaults' in patch) patch.searchDefaults = require('./core/searchdefaults').validate(patch.searchDefaults, sourceInfo(), settings.get('searchDefaults'));
        for (const k of ['ffmpegPath', 'ytdlpPath']) if (k in patch && !toolPathOk(k, patch[k])) throw new Error('That is not an ' + (k === 'ffmpegPath' ? 'ffmpeg' : 'yt-dlp') + ' program.');
        if (Object.values(KEY_SETTING).some(k => k in patch && patch[k] !== settings.get(k))) searcher.cache.clear();
        afterSettingsChange(patch);
        if ('groupAppearance' in patch) patch.groupAppearance = require('./core/appearance').mergeGroupAppearance({}, patch.groupAppearance);
        if ('soundAdvanced' in patch) patch = { ...patch, soundAdvanced: soundSettings(patch.soundAdvanced) };
        const previousDir = settings.get('libraryDir');
        const saved = settings.update(patch);
        if ('libraryDir' in patch) moveAppData(previousDir);
        if ('uiScale' in patch) applyUiScale();
        return saved;
    }));

    // Rescans and cache resets a settings patch needs; shared by saveSettings, the exclusion picker and Import Setup.
    function afterSettingsChange(patch) {
        if ('localFolders' in patch || 'youtubeFolders' in patch || 'scanExclude' in patch) { folderSource.rescan(); youtube.rescanExisting(); freesound.rescanExisting(); }
        if ('linkedPaths' in patch) folderSource.rescan('links');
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
        writeJsonAtomic(r.filePath, buildSetup(settings.all(), { keys: c.response === 1 }), 2);
        return { saved: true, file: r.filePath };
    }));

    ipcMain.handle('stock:importSetup', wrap(async () => {
        const r = await dialog.showOpenDialog(mainWindow, { title: 'Import Setup', properties: ['openFile'], filters: [{ name: 'Setup file', extensions: ['json'] }] });
        if (r.canceled || !r.filePaths[0]) return { imported: false, settings: settings.all() };
        const { preferences: patch, folders, detail } = previewSetup(readSetup(fs.readFileSync(r.filePaths[0], 'utf8')), settings.all());
        const buttons = detail ? ['Keep folders', 'Replace folders', 'Cancel'] : ['Import', 'Cancel'];
        const { response } = await dialog.showMessageBox(mainWindow, {
            type: 'question', title: 'Import Setup', message: 'Import settings from this backup?',
            detail: 'Included preferences and API keys will overwrite yours. Your Library root and programs stay unchanged.' +
                (detail ? '\n\nReplace folders also applies these changes:\n\n' + detail : ''),
            buttons, defaultId: 0, cancelId: buttons.length - 1,
        });
        if (detail && response === 1) Object.assign(patch, folders);
        else if (response !== 0) return { imported: false, settings: settings.all() };
        if ('searchDefaults' in patch) patch.searchDefaults = require('./core/searchdefaults').validate(patch.searchDefaults, sourceInfo(), settings.get('searchDefaults'));
        if ('groupAppearance' in patch) patch.groupAppearance = require('./core/appearance').mergeGroupAppearance({}, patch.groupAppearance);
        if ('soundAdvanced' in patch) patch.soundAdvanced = soundSettings(patch.soundAdvanced);
        const saved = settings.update(patch);
        searcher.cache.clear(); // results of the old API keys and search defaults
        afterSettingsChange(patch);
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
        return { path: r.path, quality: r.quality, reused: r.reused, silent: !!r.silent, loginNote: r.loginNote };
    }));

    // An audio-only download of a video is a sound in Resolve.
    const resolveKind = r => (r.asset.audioOnly ? 'audio' : r.asset.kind);

    // The Media Pool bin for this clip (Settings -> Where files go): per type, or the bin that's open,
    // for every project or only this one.
    // Groups, seasons and disc dividers never make bins: one bin per type (hard rule, chunk 50).
    async function binFor(asset, known) {
        const saved = saveGroup(asset);
        const group = saved === 'texture' || saved === 'illustration' ? 'image' : saved; // they share the Images bin
        const st = known || await bridge.status().catch(() => ({}));
        const own = st.projectId && (settings.get('projectBins') || {})[st.projectId];
        const cfg = own || { bins: settings.get('poolBins') || {}, current: !!settings.get('poolBinsCurrent') };
        if (cfg.current) return '';
        return ((cfg.bins || {})[group] || '').trim() || DEFAULT_BINS[group];
    }

    // The Resolve clip color for this clip (Settings > Folders and bins), or ''. Same five types as the bins.
    function colorFor(asset) {
        const saved = saveGroup(asset);
        return (settings.get('clipColors') || {})[saved === 'texture' || saved === 'illustration' ? 'image' : saved] || '';
    }

    // "Convert to…": a copy in <library>/Converted goes to Resolve; the file itself stays as it is.
    // Only for what goes into a project (not plain downloads). A picture-only or sound-only pick converts as that kind.
    async function convertedFor(r, opts) {
        const kind = resolveKind(r);
        if (r.asset.gif) return r; // stickers keep their transparency
        const id = chooseProfile(kind, opts && opts.convert, settings.all());
        if (!id) return r;
        const options = opts && opts.convertOptions;
        const c = await cancellable(`${r.asset.key}|convert`, signal => converter.convert(r.path, id, options, signal));
        // A transfer can outlive its destination. Attribute the copy only once the project is known.
        const recordConversion = st => {
            if (c.path === r.path) return;
            try { conversions.record(c.path, { source: r.path, key: r.asset.key, profile: id, options: options && Opts.normalize(id, options), beside: c.beside }, { id: st.projectId, name: st.project }); } catch { /* only the clean-up loses track */ }
        };
        return { ...r, recordConversion, path: c.path, convertNote: c.fellBack ? `The original's folder can't be written to, so the converted copy went to ${path.join(settings.get('libraryDir'), 'Converted')}.` : undefined };
    }

    // Resolve's status plus how many converted files of the open project are missing (offered as "Restore").
    async function statusWithConversions() {
        const st = await bridge.status();
        try {
            conversions.seen({ id: st.projectId, name: st.project });
            st.restorable = conversions.missingCached(st.projectId).length;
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
                    const a = library.readIndex().items[m.key]?.asset;
                    if (a) assets.set(m.key, a); // after a restart the key is no longer among this session's results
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
    // downloads: YouTube, pasted links) download a section only if no compatible full source exists.
    async function ensureForPart(key, opts) {
        const part = opts && opts.part && opts.part.end > opts.part.start ? opts.part : null;
        if (part && settings.get('partOnlyDownload')) {
            const asset = await fullAsset(key);
            if (asset.ytdlp) {
                const variant = ytdlpVariant(asset, opts);
                const full = library.findExisting(asset, variant) ||
                    (asset.source === 'youtube' && !library.status([key])[key] && earlierFile(key, variant.opts.mode));
                if (!full) {
                    const { part: _drop, ...rest } = opts;
                    return { r: await ensure(key, { ...rest, section: part }), part: null };
                }
            }
        }
        return { r: await ensure(key, opts), part };
    }

    async function confirmMarks({ startFrame, last, partial, drag }) {
        const answer = await dialog.showMessageBox(mainWindow, {
            type: 'question', buttons: ['Replace Marks', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
            title: 'Media Pool Marks', message: 'Replace the saved In / Out Marks on this Media Pool clip?',
            detail: `The new range is frames ${startFrame}–${last}. ` + (drag && !partial
                ? 'Clearing the Panel Marks in this session restores the previous range unless it has changed in Resolve.'
                : 'This replaces the saved Marks in Resolve.') + ' Cancel keeps the current Marks.',
        });
        return answer.response === 0;
    }

    async function confirmFusion() {
        const answer = await dialog.showMessageBox(mainWindow, {
            type: 'question', buttons: ['Swap anyway', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
            title: 'Swap clip', message: 'This clip has a Fusion composition.',
            detail: 'It is not carried over to the new clip. Swap back restores it.',
        });
        return answer.response === 0;
    }

    async function confirmDestination(st, next, batch, action = 'Add') {
        const where = d => d.project ? `“${d.project}” · ${d.timeline ? `“${d.timeline}”` : 'no timeline open'}` : 'no project open';
        const answer = await dialog.showMessageBox(mainWindow, {
            type: 'question', buttons: [`${action} here`, 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
            title: 'Resolve destination changed',
            message: `The ${st.projectId !== next.projectId ? 'project' : 'timeline'} changed. ${action} ${batch ? 'this and the remaining clips' : 'this clip'} here?`,
            detail: `Previous destination · ${where(st)}\nCurrent destination · ${where(next)}\n\nCancel keeps downloaded files.`,
        });
        return answer.response === 0;
    }

    ipcMain.handle('stock:addToTimeline', wrap(async (key, opts) => {
        // A batch already captured its target before downloading its first files.
        let st = opts?.destination || await bridge.status();
        const got = await ensureForPart(key, opts);
        const r = await convertedFor(got.r, opts);
        const part = got.part;
        // Each clip gets a track of its own; a sequence keeps its clips on the tracks its first one got.
        let keep = opts && opts.sequence && opts.keep && typeof opts.keep === 'object'
            ? Object.fromEntries(['video', 'audio'].filter(t => Number.isInteger(opts.keep[t]) && opts.keep[t] > 0).map(t => [t, opts.keep[t]])) : null;
        // Videos: picture and sound unless the right-click menu (or the player's yt-dlp choice) says otherwise.
        const media = ['av', 'video', 'audio'].includes(opts && opts.mode) ? opts.mode : 'av';
        // "Add all" of a collection / the basket one after another: each clip goes after the one before,
        // so the playhead always moves on. Stacked (the basket): every clip at the same playhead, each
        // on the next free track, so it never moves.
        const movePlayhead = opts && opts.stack ? false : !!(opts && opts.sequence) || settings.get('movePlayhead');
        const normalize = timelineNormalize(settings, saveGroup(r.asset));
        const file = { reused: r.reused, quality: r.quality, silent: !!r.silent, convertNote: r.convertNote, loginNote: r.loginNote };
        let noTimeline = opts?.destination?.poolOnly ? 'pool' : null;
        for (;;) {
            const placed = await bridge.addToTimeline(r.path, resolveKind(r), r.asset.duration, { movePlayhead, bin: await binFor(r.asset, st), part, keep, media, status: st, normalize, noTimeline, confirm: confirmMarks, color: colorFor(r.asset) });
            if (placed.needsTimeline) {
                const answer = await dialog.showMessageBox(mainWindow, {
                    type: 'question', buttons: ['Create Timeline', 'Media Pool only', 'Cancel'], defaultId: 2, cancelId: 2, noLink: true,
                    title: 'No Timeline open', message: `No Timeline is open in “${st.project}”.`,
                    detail: `Choose where to add ${opts?.destination ? 'this and the remaining clips' : 'this clip'}. Cancel keeps downloaded files.`,
                });
                if (![0, 1].includes(answer.response)) return { ...file, cancelled: true };
                noTimeline = answer.response === 0 ? 'create' : 'pool';
                continue;
            }
            if (placed.cancelled) return { ...file, cancelled: true };
            const next = placed.destinationChanged;
            if (!next) {
                const dest = placed.destination;
                r.recordConversion?.(dest);
                markUsedSafely(key, { id: dest.projectId, name: dest.project });
                return { ...placed, ...file };
            }
            if (!await confirmDestination(st, next, opts?.destination)) return { ...file, cancelled: true };
            st = next; // addToTimeline checks these IDs again inside the write queue.
            noTimeline = null;
            keep = null;
        }
    }));

    // Swap clip: the selected timeline clip is replaced by this file (core/swap.js).
    ipcMain.handle('stock:timelineSelection', wrap(() => bridge.timelineSelection()));
    ipcMain.handle('stock:swapClip', wrap(async (key, opts) => {
        const st = opts.destination || await bridge.status();
        const got = await ensureForPart(key, opts);
        const r = await convertedFor(got.r, opts);
        // Only the marked section was downloaded: it starts at the front, not at a random place.
        const part = opts.part && opts.part.end > opts.part.start && !got.part ? { start: 0, end: Infinity } : got.part;
        const placed = await bridge.swapClip(r.path, resolveKind(r), { status: st, id: opts.id, what: opts.what, part, bin: await binFor(r.asset, st), color: colorFor(r.asset), noSound: !!r.asset.gif, confirmFusion });
        if (placed.destinationChanged) throw new Error('The timeline changed. Nothing was swapped.');
        const file = { reused: r.reused, quality: r.quality, silent: !!r.silent, convertNote: r.convertNote, loginNote: r.loginNote };
        if (placed.cancelled) return { ...file, cancelled: true };
        r.recordConversion?.(placed.destination);
        markUsedSafely(key, { id: placed.destination.projectId, name: placed.destination.project });
        return { ...placed, ...file };
    }));
    ipcMain.handle('stock:removeOldSound', wrap(() => bridge.removeOldSound()));
    ipcMain.handle('stock:swapBack', wrap(() => bridge.swapBack()));

    // Custom Randomizer: lengths and single frames of local videos, then all clips onto the timeline in one step.
    const videoFile = key => libraryStatus([String(key)])[key]?.usePath || null;
    ipcMain.handle('stock:clipLengths', wrap(async keys => {
        const out = {}, queue = [...keys];
        await Promise.all(Array.from({ length: 6 }, async () => {
            for (let key; (key = queue.shift()) !== undefined;) {
                const file = videoFile(key);
                out[key] = (file && await localMedia.probeDuration(file).catch(() => 0)) || 0;
            }
        }));
        return out;
    }));
    ipcMain.handle('stock:clipFrame', wrap((key, at) => {
        const file = videoFile(key);
        return file && Number.isFinite(at) ? localMedia.frame(file, at) : null;
    }));
    ipcMain.handle('stock:addRandomClips', wrap(async ({ clips, audio, newTimeline, name }) => {
        let st = await bridge.status();
        const paths = new Map();
        for (const { key } of clips) if (!paths.has(key)) {
            const file = videoFile(key);
            if (!file) throw new Error('A video of this mix is no longer on disk. Shuffle again.');
            paths.set(key, file);
        }
        const normalize = audio ? timelineNormalize(settings, 'video') : null;
        for (;;) {
            const bins = new Map();
            for (const key of paths.keys()) bins.set(key, await binFor(assetFor(key), st));
            const placed = await bridge.addClips(clips.map(c => ({ path: paths.get(c.key), bin: bins.get(c.key), start: c.start, length: c.length, color: colorFor(assetFor(c.key)) })),
                { audio: !!audio, newTimeline: newTimeline ? name : '', fallbackName: name, movePlayhead: settings.get('movePlayhead'), status: st, normalize });
            const next = placed.destinationChanged;
            if (!next) {
                for (const key of paths.keys()) markUsedSafely(key, { id: placed.destination.projectId, name: placed.destination.project });
                return placed;
            }
            if (!await confirmDestination(st, next, true)) return { cancelled: true };
            st = next;
        }
    }));

    ipcMain.handle('stock:importToPool', wrap(async (key, opts) => {
        let st = opts?.destination || await bridge.status();
        const got = await ensureForPart(key, opts);
        const r = await convertedFor(got.r, opts);
        const part = got.part;
        let placed;
        for (;;) {
            placed = await bridge.importOnly(r.path, resolveKind(r), { bin: await binFor(r.asset, st), part, status: st, confirm: confirmMarks, color: colorFor(r.asset) });
            if (!placed.destinationChanged) break;
            if (!await confirmDestination(st, placed.destinationChanged, opts?.destination, 'Import')) return { cancelled: true, quality: r.quality };
            st = placed.destinationChanged;
        }
        if (placed.cancelled) return { cancelled: true, quality: r.quality };
        r.recordConversion?.(st);
        markUsedSafely(key, st.projectId ? { id: st.projectId, name: st.project } : null);
        const markFailed = !!part && resolveKind(r) !== 'image' && !placed.marked;
        return { ...placed, destination: st, markFailed, reused: r.reused, quality: r.quality, silent: !!r.silent, convertNote: r.convertNote, loginNote: r.loginNote };
    }));

    ipcMain.handle('stock:showInFolder', wrap(key => {
        const s = libraryStatus([key])[key];
        if (!s) throw new Error('Not downloaded yet.');
        shell.showItemInFolder(s.usePath || s.path);
    }));

    // The file behind a card and when it appeared on disk, for Item details.
    ipcMain.handle('stock:fileFacts', wrap(async key => {
        const file = libraryStatus([String(key)])[key]?.path;
        const stat = file && await fs.promises.stat(file).catch(() => null);
        return stat ? { file, added: stat.mtimeMs } : null;
    }));

    // A folder from the Folders tree: only inside the folders added in Settings.
    ipcMain.handle('stock:openFolder', wrap(async dir => {
        const roots = (settings.get('localFolders') || []).map(r => path.resolve(r).toLowerCase());
        const p = typeof dir === 'string' ? path.resolve(dir) : '';
        // path.relative copes with drive roots (D:\) where a "root + separator" prefix does not.
        if (!p || !roots.some(r => within(p.toLowerCase(), r))) throw new Error('That folder is not one of yours.');
        const err = await shell.openPath(await folderToOpen(p));
        if (err) throw new Error(err);
    }));

    ipcMain.handle('stock:openExternal', wrap(url => {
        if (!/^https:\/\//i.test(url)) throw new Error('Only web links can be opened.');
        return shell.openExternal(url);
    }));

    // Files dropped from File Explorer: link them where they are (nothing is copied or moved) and group them as one edit.
    const dropDurations = {
        known: file => localMedia.measuredDuration(file) || wavDuration(file),
        probe: (file, kind) => (kind === 'video' ? localMedia.probeDuration(file) : localMedia.inspectAudio(file).then(r => r.duration || null)),
    };
    const undoLastDrop = revision => {
        const doc = undoDrop(revision, { settings, organization, folderSource });
        return { revision: doc.revision, settings: settings.all() };
    };
    const reapplyDrop = (dropId, overrides) => ({ ...replanDrop(dropId, overrides, { settings, organization, folderSource }), settings: settings.all() });
    // The panel sends one drop at a time, so Stop means the running one.
    let dropAbort = null;
    ipcMain.on('stock:stopDrop', () => dropAbort?.abort());
    // A dropped folder asks the panel which media types to add; null cancels the drop.
    let answerDrop = null;
    ipcMain.on('stock:dropChosen', (e, parts) => {
        answerDrop?.(Array.isArray(parts) ? parts.filter(p => ['video', 'image', 'sfx', 'music'].includes(p)) : null);
        answerDrop = null;
    });
    const chooseDrop = counts => new Promise(resolve => {
        if (!mainWindow || mainWindow.isDestroyed()) return resolve(null);
        answerDrop = resolve;
        mainWindow.webContents.send('stock:dropChoose', counts);
    });
    ipcMain.handle('stock:importDropped', wrap(async ({ paths, target, targetGroupId, active } = {}) => {
        if (!Array.isArray(paths) || !paths.length || paths.length > 100000 || paths.some(p => typeof p !== 'string' || !path.isAbsolute(p))) throw new Error('Invalid drop.');
        if (targetGroupId !== undefined && targetGroupId !== null && typeof targetGroupId !== 'string') throw new Error('Invalid drop target.');
        const text = v => v === undefined || v === null || typeof v === 'string' && v.length <= 200;
        if (target !== undefined && target !== null && (!['grid', 'tab', 'franchise', 'section', 'group', 'newFranchise'].includes(target.type)
            || ![target.id, target.label, target.section].every(text) || target.division && !DIVISIONS.has(target.division))) throw new Error('Invalid drop target.');
        answerDrop?.(null); // a reloaded panel never answered
        dropAbort = new AbortController();
        const onProgress = p => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:dropProgress', p); };
        const result = await importDrop({ paths, target, targetGroupId, active },
            { settings, organization, folderSource, durations: dropDurations, signal: dropAbort.signal, onProgress, choose: chooseDrop, dev: devlog.checks });
        searcher.cache.clear();
        return { ...result, settings: settings.all() }; // the renderer must not save over the new links
    }));
    require('./core/ipc/organization').register(ipcMain, { organization: orgView, draft: editDraft, ungroupCard, setDivider, setFranchiseTag, organizationEdit, undoDrop: undoLastDrop, replanDrop: reapplyDrop, remember, wrap });
    require('./core/ipc/cover').register(ipcMain, { coverImage, setGroupCover, assetFor, coverCandidates, youtube, settings, wrap });
    require('./core/ipc/tags').register(ipcMain, { tags, descriptive, wrap });
    ipcMain.handle('stock:chooseLibraryDir', wrap(async () => {
        const r = await dialog.showOpenDialog(mainWindow, {
            title: 'Choose the stock library folder', defaultPath: settings.get('libraryDir'),
            properties: ['openDirectory', 'createDirectory'],
        });
        if (r.canceled || !r.filePaths[0]) return settings.all();
        const previousDir = settings.get('libraryDir');
        const saved = settings.update({ libraryDir: r.filePaths[0] });
        moveAppData(previousDir);
        return saved;
    }));

    // name: localFolders (searchable as "Folders") or youtubeFolders (only checked for earlier
    // yt-dlp downloads, never searchable and never added to the library).
    // Several folders can be picked at once; each one is checked against the list (including the ones added just before it).
    const addFolderTo = (name, title) => wrap(async () => {
        const r = await dialog.showOpenDialog(mainWindow, { title, properties: ['openDirectory', 'multiSelections'] });
        if (r.canceled || !r.filePaths.length) return settings.all();
        const list = [...(settings.get(name) || [])];
        // Library roots can overlap so each registered subfolder can have its own type.
        // Earlier yt-dlp download roots still disallow overlap.
        // path.resolve already drops trailing separators, except a drive root's, which must stay (D:\, not D:).
        const norm = p => path.resolve(p).toLowerCase();
        const notes = [];
        let added = 0;
        for (const folder of r.filePaths) {
            const picked = norm(folder);
            let note = '';
            for (const f of list) {
                const have = norm(f);
                if (have === picked) note = `“${f}” is already in the list.`;
                else if (name === 'youtubeFolders') {
                    if (within(picked, have)) note = `That folder is already included through “${f}”.`;
                    else if (within(have, picked)) note = `That folder contains “${f}”, which is already in the list. Remove it first to add the larger folder.`;
                }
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
        const [ytMap, fsMap] = await Promise.all([youtube.existingFilesNow(settings), freesound.existingFilesNow(settings)]);
        const yt = youtube.countByFolder(settings, ytMap);
        const fsCounts = youtube.countByFolder(settings, fsMap);
        for (const f of Object.keys(yt)) yt[f] += fsCounts[f] || 0;
        return { ...yt, unmatchedFreesound: freesound.unmatchedCount(fsMap, new Map([...fsUsers].map(([k, u]) => [k.split(':')[2], u]))) };
    }));

    ipcMain.handle('stock:rescanFolders', wrap(async () => {
        folderSource.rescan();
        localMedia.sigMemo.clear();
        fpsQueue = [];
        fpsBuilt = 0;
        youtube.rescanExisting();
        freesound.rescanExisting();
        return folderSource.folderCounts(settings);
    }));
    ipcMain.handle('stock:folderCounts', wrap(() => folderSource.folderCounts(settings)));


    // Where files go (Settings). Reset clears only this route; existing files stay put.
    ipcMain.handle('stock:chooseSaveDir', wrap(async (group, reset) => {
        if (typeof group !== 'string' || !Object.hasOwn(SAVE_DIRS, group)) throw new Error('Unknown download destination.');
        const dirs = { ...(settings.get('saveDirs') || {}) };
        if (reset) {
            dirs[group] = '';
        } else {
            const current = library.saveDir({ kind: ['image', 'texture', 'illustration'].includes(group) ? 'image' : group === 'music' || group === 'sfx' ? 'audio' : 'video', category: group, texture: group === 'texture', illustration: group === 'illustration', gif: group === 'gif' });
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
        return decoded; // already measured above: a second pass would repeat it
    }));
    ipcMain.handle('stock:previewLevel', wrap(async key => previewLevel(key)));
    ipcMain.handle('stock:localThumb', wrap(async key => {
        const known = assets.get(key);
        if (!known) { // organisation review cards the panel never listed
            const a = await folderSource.assetByKey(key, { settings });
            if (!a) return null;
            if (a.group) return folderCover(a.group);
            return a.localFile && fs.existsSync(a.localFile) ? localMedia.thumb(a.localFile, a.kind) : null;
        }
        const a = known;
        if (a.group) return folderCover(a.group);
        const f = fileOf(key);
        return f ? localMedia.thumb(f.file, f.kind) : null;
    }));

    // ffmpeg / yt-dlp found? Plain words for Settings.
    ipcMain.handle('stock:toolStatus', wrap(async () => {
        normalizer.bin = null;
        ytdlp.bin = null;
        const [ffmpeg, yt] = await Promise.all([normalizer.status(), ytdlp.status()]);
        const status = { ffmpeg, ytdlp: yt, cookiesFile: fs.existsSync(cookiesFile()),
            firefox: fs.existsSync(path.join(process.env.APPDATA || '', 'Mozilla', 'Firefox', 'profiles.ini')) };
        for (const tool of ['ffmpeg', 'ytdlp']) devlog.info('app', 'tool discovery', { event: 'dependency.tool', tool, available: !!status[tool].ok });
        return status;
    }));

    ipcMain.handle('stock:updateYtdlp', wrap(() => ytdlp.update()));
    ipcMain.handle('stock:installFfmpeg', wrap(() => normalizer.installFfmpeg()));
    // Installs yt-dlp and Deno, each only when none is there yet (an existing one is reported and left alone).
    ipcMain.handle('stock:installYtdlp', wrap(async () => {
        const r = await installYtdlp({ dir: appDir(), detect: async () => { ytdlp.bin = null; try { await ytdlp.find(); return { version: ytdlp.version, path: ytdlp.bin }; } catch { return null; } } });
        ytdlp.bin = null;
        let now = await ytdlp.status();
        if (!now.ok) throw new Error('Stock Browser could not run yt-dlp after installation. Try reinstalling or set a custom tool path.');
        if (!now.needsDeno) return r;
        await installDeno({ dir: appDir(), detect: async () => ytdlp.runtime });
        ytdlp.bin = null;
        now = await ytdlp.status();
        if (now.needsDeno) throw new Error('Stock Browser could not set up Deno, which YouTube needs. Install it with: winget install DenoLand.Deno');
        return { ...r, deno: true };
    }));

    ipcMain.handle('stock:importCookies', wrap(async () => {
        const r = await dialog.showOpenDialog(mainWindow, { title: 'Import cookies.txt', properties: ['openFile'], filters: [{ name: 'Cookies file', extensions: ['txt'] }] });
        if (r.canceled || !r.filePaths[0]) return settings.all();
        if (resetting) throw new Error('Stock Browser is restarting.');
        saveCookies(r.filePaths[0]);
        return settings.update({ ytdlpCookies: 'file' });
    }));
    ipcMain.handle('stock:removeCookies', wrap(() => {
        if (resetting) throw new Error('Stock Browser is restarting.');
        fs.rmSync(cookiesFile(), { force: true });
        return settings.update({ ytdlpCookies: '' });
    }));

    // Credits for the clips on the current Resolve timeline that came from this panel.
    ipcMain.handle('stock:timelineCredits', wrap(async scope => {
        const whole = scope === 'library';
        const { timeline, files, incomplete } = whole ? { timeline: '', files: [] } : await bridge.timelineFiles();
        const all = library.creditAssets(files).filter(x => whole || x.onTimeline);
        // Earlier yt-dlp downloads on the timeline count too.
        const ids = new Map();
        for (const [id, list] of ytEarlier) for (const f of list) ids.set(path.normalize(f.path).toLowerCase(), id);
        // A file the Library already lists is not credited a second time.
        const covered = new Set(all.flatMap(x => x.paths || []).map(p => p.toLowerCase()));
        const norm = f => path.normalize(f).toLowerCase();
        const earlier = files.filter(f => !covered.has(norm(f)) && ids.has(norm(f)));
        const fromYt = [...new Set(earlier.map(f => ids.get(norm(f))))]
            .map(id => ({ title: `YouTube video ${id}`, author: '', source: 'youtube', license: 'see YouTube', pageUrl: `https://www.youtube.com/watch?v=${id}`, credit: true }));
        const list = [...all, ...fromYt.map(asset => ({ asset, onTimeline: true }))].map(({ asset: a, onTimeline }) => ({
            title: a.title, author: a.author || '', site: (SOURCES[a.source] || {}).label || (a.source === 'link' ? a.site || 'Web link' : a.source),
            license: a.license, link: a.pageUrl || '', credit: !!a.credit, usage: usageText(a), onTimeline,
        })).sort((x, y) => Number(y.onTimeline) - Number(x.onTimeline) || Number(y.credit) - Number(x.credit) || x.title.localeCompare(y.title));
        for (const f of earlier) covered.add(norm(f));
        return { timeline, list, incomplete, otherClips: whole ? 0 : files.filter(f => !covered.has(norm(f))).length };
    }));

    ipcMain.handle('stock:checkUpdate', wrap(force => updater.check({ force: !!force })));
    ipcMain.handle('stock:installUpdate', wrap(() => updater.install()));
    ipcMain.handle('stock:updateNotes', wrap(() => releaseNotes.list()));
    ipcMain.handle('stock:updateNews', wrap(() => releaseNotes.news()));
    ipcMain.handle('stock:canUninstall', wrap(() => !!uninstall.findUninstaller(__dirname)));
    ipcMain.handle('stock:uninstall', wrap(async () => {
        const exe = uninstall.findUninstaller(__dirname);
        if (!exe) throw new Error('This copy was not installed with the installer, so there is nothing to uninstall.');
        // Unsaved Edit library changes would cancel the quit the uninstaller waits for.
        if (editDraft.draft()?.dirty()) throw new Error('Save or discard your Edit library changes first, then uninstall.');
        const { response } = await dialog.showMessageBox(mainWindow, { type: 'question', buttons: ['Uninstall', 'Cancel'], defaultId: 1, cancelId: 1, noLink: true,
            title: 'Uninstall Stock Browser', message: 'Uninstall Stock Browser?',
            detail: uninstall.uninstallMessage({ libraryDir: settings.get('libraryDir'), dataDir: path.dirname(settings.file) }) });
        if (response !== 0) return false;
        devlog.info('app', 'uninstall started', { event: 'app.uninstall' });
        // Inno copies itself to a temp folder and waits for files to unlock, so the panel quits right after starting it.
        app.once('will-quit', () => require('child_process').spawn(exe, ['/SILENT'], { detached: true, stdio: 'ignore' }).unref());
        setTimeout(() => app.quit(), 300);
        return true;
    }));

    ipcMain.handle('stock:copyText', wrap(text => { clipboard.writeText(String(text)); }));

    ipcMain.handle('stock:openLibraryFolder', wrap(async folder => {
        const root = settings.get('libraryDir');
        if (folder !== undefined && folder !== 'index' && folder !== 'licenses') {
            const registered = ['localFolders', 'youtubeFolders', 'scanExclude', 'linkedPaths'].flatMap(key => settings.get(key) || []);
            if (typeof folder !== 'string' || !path.isAbsolute(folder) || !registered.includes(folder)) throw new Error('Choose a registered folder.');
        } else if (folder === 'index') { folder = appdirs.libraryDataDir(settings); fs.mkdirSync(folder, { recursive: true }); }
        else if (folder === 'licenses') { await library.flushRecords(); folder = licensesDir(); fs.mkdirSync(folder, { recursive: true }); }
        else { folder = root; fs.mkdirSync(root, { recursive: true }); }
        // A linked single file is shown in its folder, never run.
        if (await fs.promises.stat(folder).then(s => s.isFile(), () => false)) return shell.showItemInFolder(folder);
        const error = await shell.openPath(await folderToOpen(folder));
        if (error) throw new Error(error);
    }));

    ipcMain.handle('stock:freesoundLogin', wrap(() => freesoundAuth.login({ BrowserWindow, parent: mainWindow, settings, fetchFn: fetch })));
    ipcMain.handle('stock:freesoundLogout', wrap(() => settings.update({ freesoundToken: null })));

    // Drag and drop must start synchronously from the drag gesture, so the file has to be on disk already.
    // Drag the original with prepared Marks, or an already downloaded matching section.
    ipcMain.on('stock:startDrag', (event, key, opts) => {
        const s = dragSource(key, opts && opts.part, opts && opts.media);
        if (!s) { event.returnValue = { pending: false }; return; }
        const section = dragSection(s.quality, opts && opts.part);
        if (section === 'other') { event.returnValue = { error: 'Only another part of this clip is downloaded. Press “Add to timeline” once for these marks, then drag.' }; return; }
        event.sender.startDrag({ file: s.usePath, icon: dragIcon(key) });
        currentProject().then(p => markUsedSafely(key, p)); // it may now be in a project: never move its file
        event.returnValue = section && !(opts && opts.part) ? { note: 'Only a part of this clip is downloaded: that part was dragged, not the whole clip.' } : {};
    });

    // Before a marked drag: In/Out go on the Media Pool clip (a downloaded part is already cut). No part: off again.
    ipcMain.handle('stock:prepareDrag', wrap(async (key, part, media) => {
        if (!part) return bridge.clearMarks(key);
        const s = dragSource(key, part, media);
        const section = s && dragSection(s.quality, part);
        // Nothing usable: startDrag says why.
        if (s && s.usePath && !section) return bridge.markClip(key, s.usePath, part, confirmMarks, colorFor(assetFor(key)));
    }));
}

let fallbackIcon = null;
// Prefer the full source across Marks. Fall back to the exact section if that's all we have.
function dragSource(key, part, media) {
    const source = libraryStatus([key])[key];
    if (!part || !source || !dragSection(source.quality, part)) return source;
    return libraryStatus([key], null, q => dragPrefers(q, part, media))[key];
}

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
    nativeTheme.themeSource = 'dark'; // Windows draws a dark title bar and border to match the app
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()) || screen.getPrimaryDisplay();
    const init = initialSize(display.workArea);
    mainWindow = new BrowserWindow({
        width: init.width, height: init.height, x: init.x, y: init.y, minWidth: init.minWidth, minHeight: init.minHeight,
        useContentSize: true, show: false, backgroundColor: '#1b1b1d', title: 'Stock Browser',
        // The top bar is the title bar; the page draws the window buttons (js/winctl.js). Edge snapping and Alt+Space stay.
        ...(process.platform === 'win32' ? { titleBarStyle: 'hidden' } : {}),
        icon: nativeImage.createFromPath(path.join(__dirname, 'img', 'app.ico')),
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, preload: path.join(__dirname, 'preload.js'), zoomFactor: uiScale({ displayHeightDip: display.size.height, contentW: init.width, contentH: init.height, mode: settings.get('uiScale') }) },
    });
    mainWindow.once('ready-to-show', () => mainWindow.show()); // no white flash while the panel loads
    mainWindow.setMenu(null);
    // Electron shows no right-click menu in text boxes by itself.
    mainWindow.webContents.on('context-menu', (e, params) => { if (params.isEditable) Menu.buildFromTemplate(TEXT_MENU).popup(); });
    // Ctrl+Shift+R is read here, before the page, so it works whatever has focus.
    mainWindow.webContents.on('before-input-event', (event, i) => {
        if (i.type !== 'keyDown' || !shortcuts.actionFor({ key: i.key, code: i.code, ctrlKey: i.control, metaKey: i.meta, altKey: i.alt, shiftKey: i.shift }, { shortcuts: settings.get('shortcuts') }, ['app.restart'])) return;
        event.preventDefault();
        restartApp();
    });
    mainWindow.webContents.session.setPermissionRequestHandler((wc, perm, cb) => cb(perm === 'clipboard-sanitized-write'));
    fitWindow(); // corrects the frame estimate with the real one
    mainWindow.webContents.setVisualZoomLevelLimits(1, 1); // pinch must not change the zoom
    let scaleTimer = null;
    const rescale = () => { clearTimeout(scaleTimer); scaleTimer = setTimeout(applyUiScale, 200); };
    mainWindow.webContents.once('did-finish-load', () => { startup.didFinishLoad = Math.round(performance.now() - T0); });
    mainWindow.webContents.on('did-finish-load', () => {
        lastScale = 0; applyUiScale();
        if (ytdlp.paused()) mainWindow.webContents.send('stock:ytdlpNotice', { botCheckUntil: ytdlp.pausedUntil, resumed: true });
    });
    mainWindow.on('resize', rescale);
    const sendMaximized = () => mainWindow.webContents.send('stock:maximized', mainWindow.isMaximized());
    mainWindow.on('maximize', sendMaximized);
    mainWindow.on('unmaximize', sendMaximized);
    mainWindow.webContents.on('did-finish-load', sendMaximized);
    mainWindow.on('moved', () => { fitWindow(true); rescale(); });
    mainWindow.webContents.on('render-process-gone', (e, d) => { devlog.error('app', 'panel process gone', { event: 'renderer.gone', reason: d.reason, exitCode: d.exitCode }); });
    mainWindow.webContents.on('did-start-navigation', (event, url, inPlace, mainFrame) => {
        if (mainFrame && !inPlace) {
            folderSource.clearAlbums();
            searchGen.ctl.abort(); searchGen.id = 0; searchGen.ctl = new AbortController();
        }
    });
    mainWindow.webContents.on('unresponsive', () => devlog.error('app', 'panel stopped responding', { event: 'renderer.unresponsive' }));
    mainWindow.webContents.on('responsive', () => devlog.info('app', 'panel responding', { event: 'renderer.responsive' }));
    mainWindow.webContents.on('console-message', (e, level, message, line, source) => {
        if (level >= 3) devlog.renderer({ kind: 'console', message: String(message).slice(0, 800) });
        else if (level >= 2) devlog.warn('ui', 'console warning', { event: 'renderer.warning' });
    });
    if (settings.get('alwaysOnTop')) mainWindow.setAlwaysOnTop(true, 'floating'); // the top bar's pin: stays above Resolve
    mainWindow.on('close', e => { if (askBeforeLeaving()) e.preventDefault(); else app.quit(); });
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

// Keep thumbnails and hovered videos out of GPU memory, which never gives it back (reports/ram-audit-2026-12-02.md).
app.commandLine.appendSwitch('disable-gpu-rasterization');
if (!settings.get('smooth4kHover')) app.commandLine.appendSwitch('disable-accelerated-video-decode'); // Settings → Browsing → Smooth 4K hover, read at start

// Own taskbar identity: without it Windows groups the window under the host exe (Resolve / Electron) and shows that icon.
if (process.platform === 'win32') app.setAppUserModelId('com.stockbrowser.panel');
app.whenReady().then(() => {
    startup.ready = Math.round(performance.now() - T0);
    devlog.snapshot();
    try { const g = app.getGPUFeatureStatus(); devlog.info('app', 'gpu features', { event: 'gpu.features', reason: `rasterization:${g.rasterization}+video_decode:${g.video_decode}` }); } catch { /* status is only a diagnostic */ }
    devlog.monitor();
    memoryMonitor?.start();
    // Release builds too: past ~1.5 GB private memory the panel drops its caches and rebuilds the grid (checked every 30 s).
    const guard = ramGuard(() => app.getAppMetrics(), mib => {
        devlog.warn('memory', 'RAM over limit, panel asked to drop caches', { event: 'ram.trim', workingSetMiB: mib });
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('stock:trimMemory');
    });
    setInterval(guard, 30 * 1000).unref();
    youtube.existingFiles(settings); // start looking for earlier yt-dlp downloads right away
    previewCache.clear(); // leftovers of a crashed run
    registerHandlers();
    const lifecycle = applyResolveLifecycle({ inResolve: !!WorkflowIntegration, get: k => settings.get(k), quit: () => app.quit(), log: event => devlog.info('app', event, { event }) }).catch(() => false);
    const open = () => { createWindow(); startup.window = Math.round(performance.now() - T0); };
    if (holdsWindow(k => settings.get(k))) lifecycle.then(quit => { if (!quit) open(); });
    else open();
    for (const ev of ['display-metrics-changed', 'display-added', 'display-removed']) screen.on(ev, () => { fitWindow(); applyUiScale(); });
    // Previews older than a day go, at start and every hour.
    setTimeout(() => previewCache.sweep(), 5000);
    setInterval(() => previewCache.sweep(), 60 * 60 * 1000).unref();
    // License records that could not be written (or are owed for earlier downloads) are tried again.
    setTimeout(() => library.flushRecords(), 8000);
    setInterval(() => library.flushRecords(), 5 * 60 * 1000).unref();
    // Converted copies of untouched projects go too, when switched on (Settings → Downloads → Processing).
    const cleanConverted = () => { if (settings.get('cleanConverted')) try { conversions.sweep(30); } catch { /* try again next hour */ } };
    setTimeout(cleanConverted, 10000);
    setInterval(cleanConverted, 60 * 60 * 1000).unref();
});

app.on('window-all-closed', () => app.quit());
app.on('child-process-gone', (event, details) => devlog.error('app', 'child process gone', {
    event: 'process.childGone', kind: details.type, reason: details.reason, exitCode: details.exitCode,
}));

// will-quit, not before-quit: the window may still cancel the close (askBeforeLeaving).
app.on('will-quit', cleanup);
