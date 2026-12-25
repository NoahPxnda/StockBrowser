// Settings live in one JSON file per user. The library folder is NOT stored
// per project, so every Resolve project shares the same downloads.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { SOUND_DEFAULTS } = require('./normalize');
const { readJson, writeFileAtomic } = require('./jsonfile');
const { GROUP_DEFAULTS, mergeGroupAppearance } = require('./appearance');
const { clean, cleanRecent } = require('./savedsearches');

const DEFAULTS = {
    welcomeDone: false,
    pixabayKey: '',
    braveKey: '',             // Brave Search API token (image discovery)
    freesoundKey: '',          // Freesound "client secret / API key"
    freesoundClientId: '',     // only needed for original-quality sound downloads
    freesoundToken: null,      // { access_token, refresh_token, expires_at }
    unsplashKey: '',
    youtubeKey: '',
    jamendoKey: '',            // Jamendo "client ID"
    giphyKey: '',
    klipyKey: '',
    flickrKey: '',             // Flickr API key (free, non-commercial)
    smithsonianKey: '',        // api.data.gov key for Smithsonian Open Access
    shutterstockKey: '',       // Shutterstock API token (their own app + paid API plan)
    shutterstockSubscription: '', // optional: which of their subscriptions to license with
    shutterstockSandbox: false,   // test against api-sandbox.shutterstock.com (no real licences)
    magnificKey: '',           // Magnific Music API key
    coverrKey: '',             // Coverr API key (free)
    europeanaKey: '',          // Europeana API key (free)
    texel3dKey: '',            // 3DTexel API key (free account; needed to download)
    klipyCustomer: '',         // anonymous ID for this install, which KLIPY asks for (made on first start)
    libraryDir: path.join(os.homedir(), 'Videos', 'Stock Library'),
    saveDirs: { video: '', sfx: '', music: '', image: '', texture: '', illustration: '', gif: '' }, // '' preserves legacy defaults
    videoQuality: '1080p',     // sd | 720p | 1080p | 1440p | 4k | best
    imageQuality: 'large',     // large | original
    textureQuality: '2k',      // 1k | 2k | 4k | 8k
    localFolders: [],          // your own folders, searchable as the "Folders" site
    linkedPaths: [], // files and folders dropped from File Explorer, listed where they are
    linkSkip: [], // duplicates inside a linked folder, kept hidden (lower-case paths)
    folderUi: {},              // Folders view: { open: [folders left open], pins: [folders], sort, dir, view, rail, width, pinsHidden }
    scanExclude: [],           // "Do not include": subfolder paths or names/patterns (* ?) the folder scan skips
    folderTypes: {},           // folder -> what it holds: sound | music | video | image (missing = auto)
    groupOverrides: {},        // group corrections: { shows: {series folder: show}, clips: {file: show}, albums: {file: {album, artist}}, packs: {file: pack} }
    coverOverrides: {},        // album / series card id -> cover picture chosen or pasted by the user
    cardSize: {},              // view (kind, or 'coll') -> result size step 0-4 (XS..XL); missing = M
    // Settings → Appearance (empty / default = the stock look): accent colour, playhead (colour empty = follows accent), panel tone, card corners
    accent: '', playheadColor: '', playheadStyle: 'line', playheadWidth: 2, panelTone: 'charcoal', cardRound: 10,
    savedSearches: [], // the search box dropdown (core/savedsearches.js), in the user's order
    recentSearches: [],
    groupAppearance: GROUP_DEFAULTS, // independent artwork, density and secondary details for local groups
    uiScale: 'auto',           // auto | smaller | larger | fixed: Settings → General → Interface size
    theme: 'dark',             // dark | light: Settings → General → Interface colours
    animations: true,          // Settings → General → Animations: every animation on or off
    musicLayout: 'list',       // list | grid: Music albums and tracks as compact rows or as cards
    albumTracks: 'list',       // list | grid: the tracks inside an opened album as rows or as cards
    editContents: {},          // media kind -> names | thumbs: how an open group shows its members in edit mode
    onlineCovers: false,      // look up missing album covers on MusicBrainz / Cover Art Archive
    soundQuality: 'hq-mp3',    // hq-mp3 | original (needs Freesound login)
    reuseAnyQuality: true,     // already have it in another quality? use that instead of downloading
    movePlayhead: true,        // after "Add to timeline", jump the playhead to the end of the new clip
    disabledSources: [],       // sites switched off in Settings: no tab, not searched by "All"
    notInAll: ['folders', 'brave'], // sites that keep their tab but stay out of "All"
    noPreview: [],             // sites whose previews are off (nothing fetched ahead or on hover; the player shows only the picture)
    knownSources: [],          // sites seen before; new sites that start off are added to disabledSources once
    youtubeMode: 'av',         // av (video + audio) | video | audio
    youtubeAudioFormat: 'mp3', // mp3 | wav
    partOnlyDownload: false,   // an In / Out part of a YouTube / pasted-link clip: download only that part (default: the whole file, only the part is placed)
    shortAudioSoundSeconds: 0, // 0 = off; else audio with no known category and a known length under this many seconds shows only under Sound
    youtubeMaxMinutes: 30,     // YouTube results longer than this are left out of Sound and Music (0 = no limit)
    youtubePlaylists: true,    // show playlists on the YouTube tab (page 1 then costs 200 of the 10,000 daily units)
    hideHelp: false,           // hide the blue ? tips and the explanatory notes
    embedCovers: true,
    keyReminder: true,
    // Media Pool bins per type ('' = the default "Stock Library/..." one), or the bin open in the Media Pool;
    // projectBins: { <project id>: { bins, current } } for projects that have their own.
    poolBins: { video: '', sfx: '', music: '', image: '', gif: '' },
    poolBinsCurrent: false,
    projectBins: {},         // remind (above the results) while sites wait for a key         // put the thumbnail / album cover into downloaded MP3s and MP4s
    youtubeFolders: [],        // folders only checked for earlier yt-dlp downloads (not searchable, not in the library)
    ytdlpPath: '',             // empty = find it on PATH
    ytdlpCookies: '',          // '' | firefox | file: signed-in cookies yt-dlp may use for downloads and pasted links
    clipColors: { video: '', sfx: '', music: '', image: '', gif: '' }, // Resolve clip color per bin type ('' = none), for every project
    // Resolve's Normalize Audio Levels on clips added to the timeline, per type: off | peak | loudness
    normalizeMusic: 'off',
    normalizeSounds: 'off',
    normalizeVideo: 'off',
    convertVideo: '',          // '' | dnxhr | prores | mp4: videos are converted when added to the timeline / Media Pool (needs ffmpeg)
    convertAudio: '',          // '' | wav
    convertSaveTo: 'library',  // library (<library>Converted) | beside (next to the original; those copies are never cleaned up)
    cleanConverted: false,     // delete converted copies (whose original still exists) after 30 days without their project open
    ffmpegPath: '',            // empty = find it on PATH
    soundAdvanced: { ...SOUND_DEFAULTS }, // Settings → Browsing and Downloads: loudness / peak targets, skip-silence level
    openWithResolve: true,     // false: the panel quits at once when Resolve reopens it on start-up (Windows)
    quitWithResolve: false,    // true: the panel quits when Resolve closes (Windows)
    alwaysOnTop: false,        // the top bar's pin: the panel stays above Resolve
    filters: { hideAi: true, minQuality: '', maxLength: 0, sort: 'popular', exclude: '', gifType: 'gifs' },
    searchDefaults: null, // opt-in layered defaults; null keeps last-used filters
    hoverVolume: 0.5,
    smooth4kHover: false,      // true: hover and player videos use hardware decode (smoother 4K, ~190 MB more RAM); read at start-up
    previewDownloads: true,    // allow local hover playback even when site previews are off
    hoverPreviews: true,       // hover previews on/off
    gifAutoplay: true,         // GIFs on screen play by themselves (off: they play on hover)
    autoLoadMore: true,        // a Load more button on screen presses itself
    shortcuts: {},             // keys the user changed: action id -> chord (core/shortcuts.js); missing = default
    hoverKey: 'p',            // with hover previews off, this key previews the card under the pointer
    devMode: null,             // developer notices (e.g. normalize toasts); null = on in the dev build only
    levelPreviews: true,       // even out how loud sound previews play (hover + player)
    compressVolume: false,     // narrow the loud/quiet range of previews (hover + player; files unchanged)
    skipSilence: true,         // sound previews start at the first sound, not a silent run-up (only what you hear)
    updateChecks: true,        // look for a new version (at most once a day)
    updateCheckedAt: 0,
    updateLatest: null,        // { version, zip, sha256, notes } from the last check
    lastVersion: '',           // the version that ran last; a different one shows What's new once
    updateFeed: '',            // overrides the address in update.json (testing)
    lastCollection: '',        // the collection open on the Collections tab
    creditsStyle: 'youtube',   // youtube | endcard | lines: how the Credits dialog copies
    copySiteTags: false,       // downloads keep the tags their site lists for them
    showResultCount: true,     // the "N videos" count on the results line (hover it for a count per site)
    tagsOnCards: false,        // tags show on result cards too; off = only in the full preview
    showUngroupedPanel: true, // edit mode: list ungrouped files in a side panel instead of loose cards
    showUngroupedBelow: true,  // Library: files that fit no group show below the groups
    randomizerColorsOnly: true, // Custom Randomizer: season colors instead of video pictures (saves memory)
    textureTab: 'own',         // own | image: Textures get their own tab, or show as part of Image
    illustrationTab: 'own',    // own | image: same for Illustrations
    gifTab: 'own',             // own | image: same for GIFs
    musicCoverTitles: 'always', // always | hover: title and meta lines on music album covers
    showAppearancePage: false, // developer switch: brings the hidden Settings > Appearance page back
    pageColors: false, // developer switch: each Scope gets its own colors and a tinted header
    swapClip: false, // developer switch: swap the clip selected on the Resolve timeline
    focusGlow: false,          // developer option: the accent border / ring on a focused search bar and settings field
};

function defaultSettingsPath() {
    const base = process.env.APPDATA || path.join(os.homedir(), '.config');
    return path.join(base, 'StockBrowser', 'settings.json');
}

const EXTRA_SECRETS = new Set(['freesoundToken', 'freesoundClientId', 'shutterstockSubscription']);
const isSecret = k => k !== 'hoverKey' && (/Key$/.test(k) || EXTRA_SECRETS.has(k)); // hoverKey is a keyboard key
const LIBRARY_SETTINGS = ['libraryDir', 'saveDirs', 'localFolders', 'linkedPaths', 'linkSkip', 'folderUi', 'scanExclude',
    'folderTypes', 'youtubeFolders', 'groupOverrides', 'coverOverrides', 'savedSearches'];

// Settings of the vaulted automatic-organisation features (vault/organization). Never read, but
// rewritten as they were, so the choices and keys are still there if the features come back.
const VAULTED = ['autoFileNew', 'organizationAuthorization', 'organizationSpendSettlements', 'aiTagging', 'aiEngine', 'aiTagFolders', 'aiTagDetail', 'aiTagMinFiles',
    'lastfmKey', 'tmdbKey', 'aiExtraTags', 'aiProvider', 'aiKeys', 'aiModels', 'aiModelLists', 'aiBudgetK', 'aiSpend', 'aiServers', 'tvInfo', 'albumOnlineMatching',
    'librarySetup', 'librarySetupChoices', 'legacyFolderGrouping'];
const VAULTED_SECRETS = ['aiKeys', 'lastfmKey', 'tmdbKey'];
const pick = (from, keys) => Object.fromEntries(keys.filter(k => from && Object.hasOwn(from, k)).map(k => [k, from[k]]));

// Edit-mode presentation choices: anything unknown falls back to the default.
function editChoices(patch) {
    const out = {};
    if ('editContents' in patch) {
        const c = patch.editContents, o = {};
        if (c && typeof c === 'object' && !Array.isArray(c)) for (const [k, v] of Object.entries(c)) if (v === 'names' || v === 'thumbs') o[k] = v;
        out.editContents = o;
    }
    return out;
}

// Choice settings: anything unknown falls back to the default.
const CHOICES = { theme: ['dark', 'light'], textureTab: ['own', 'image'], illustrationTab: ['own', 'image'], gifTab: ['own', 'image'], musicCoverTitles: ['always', 'hover'], ytdlpCookies: ['', 'firefox', 'file'] };
function choiceValues(patch) {
    const out = {};
    for (const [k, ok] of Object.entries(CHOICES)) if (k in patch) out[k] = ok.includes(patch[k]) ? patch[k] : DEFAULTS[k];
    if ('showAppearancePage' in patch) out.showAppearancePage = patch.showAppearancePage === true;
    if ('pageColors' in patch) out.pageColors = patch.pageColors === true;
    if ('swapClip' in patch) out.swapClip = patch.swapClip === true;
    if ('savedSearches' in patch) out.savedSearches = clean(patch.savedSearches);
    if ('recentSearches' in patch) out.recentSearches = cleanRecent(patch.recentSearches);
    return out;
}

function readSettings(file, onBad) {
    const saved = readJson(file, {}, onBad);
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Saved settings are unreadable.');
    return saved;
}

class Settings {
    constructor(file = defaultSettingsPath()) {
        this.file = file;
        const existing = fs.existsSync(file);
        let saved = {};
        // A damaged file is kept under another name (jsonfile.js): the panel says which.
        try { saved = readSettings(file, copy => { if (fs.existsSync(copy)) this.damaged = copy; }); } catch { /* Start with defaults. Writes re-check the file. */ }
        this.data = { ...DEFAULTS };
        // Only keys this version knows are carried forward. Old releases left keys behind
        // (e.g. aiOrganizeAsked, 1,888 paths) and every later write paid for them.
        for (const [k, v] of Object.entries(saved)) if (k in DEFAULTS) this.data[k] = v;
        this.vaulted = pick(saved, VAULTED);
        Object.assign(this.data, editChoices(this.data), choiceValues(this.data));
        // normalizeSounds used to cover music too.
        if (Object.hasOwn(saved, 'normalizeSounds') && !Object.hasOwn(saved, 'normalizeMusic')) this.data.normalizeMusic = saved.normalizeSounds;
        if (existing && !Object.hasOwn(saved, 'groupAppearance')) this.data.groupAppearance = {};
        if (existing && !Object.hasOwn(saved, 'welcomeDone')) this.data.welcomeDone = true;
    }

    get(key) { return this.data[key]; }

    all() { return { ...this.data }; }

    resetToDefaults({ keepKeys, keepLibrary } = {}) {
        if (typeof keepKeys !== 'boolean' || typeof keepLibrary !== 'boolean') throw new Error('Choose what to keep before resetting.');
        const disk = readSettings(this.file, () => { throw new Error('Saved settings are unreadable.'); });
        const next = structuredClone(DEFAULTS);
        const kept = [...(keepKeys ? Object.keys(DEFAULTS).filter(isSecret) : []),
            ...(keepLibrary ? LIBRARY_SETTINGS : [])];
        for (const key of kept) if (Object.hasOwn(disk, key)) next[key] = disk[key];
        this.vaulted = keepKeys ? pick(disk, VAULTED_SECRETS) : {};
        if (keepLibrary) this.write(next);
        else require('./appdirs').resetLibraryData(this, () => this.write(next));
    }

    update(patch) {
        // Re-read so keys saved meanwhile by another running copy are kept.
        let bad = false;
        const disk = readSettings(this.file, () => { bad = true; });
        const known = {};
        for (const [k, v] of Object.entries(disk)) if (k in DEFAULTS) known[k] = v;
        const mine = {};
        for (const [k, v] of Object.entries(patch)) if (k in DEFAULTS) mine[k] = v;
        if ('groupAppearance' in mine) mine.groupAppearance = mergeGroupAppearance(known.groupAppearance || this.data.groupAppearance, mine.groupAppearance);
        Object.assign(mine, editChoices(mine), choiceValues(mine));
        if (!bad) this.vaulted = pick(disk, VAULTED); // a corrupt file keeps the vaulted keys read earlier
        const next = { ...this.data, ...known, ...mine };
        Object.assign(next, editChoices(next), choiceValues(next));
        this.write(next);
        return this.all();
    }

    write(next) {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        writeFileAtomic(this.file, JSON.stringify({ ...next, ...this.vaulted }, null, 2));
        this.data = next;
    }
}

module.exports = { Settings, DEFAULTS, defaultSettingsPath, isSecret };
