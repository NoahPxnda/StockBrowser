// Settings live in one JSON file per user. The library folder is NOT stored
// per project, so every Resolve project shares the same downloads.
const fs = require('fs');
const path = require('path');
const os = require('os');
const { SOUND_DEFAULTS } = require('./normalize');
const { readJson, replaceFileSync } = require('./jsonfile');
const { GROUP_DEFAULTS, mergeGroupAppearance } = require('./appearance');

const DEFAULTS = {
    pexelsKey: '',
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
    saveDirs: { video: '', sfx: '', music: '', image: '', texture: '', gif: '' }, // '' preserves legacy defaults
    videoQuality: '1080p',     // sd | 720p | 1080p | 1440p | 4k | best
    imageQuality: 'large',     // large | original
    textureQuality: '2k',      // 1k | 2k | 4k | 8k
    localFolders: [],          // your own folders, searchable as the "Folders" site
    folderUi: {},              // Folders view: { open: [folders left open], pins: [folders], sort, dir, view, rail, width, pinsHidden }
    scanExclude: [],           // "Do not include": subfolder paths or names/patterns (* ?) the folder scan skips
    folderTypes: {},           // folder -> what it holds: sound | music | video | image (missing = auto)
    tvInfo: true,              // episode info for series folders from TVmaze (the show name is sent)
    groupOverrides: {},        // what "Organize with AI" decided: { shows: {series folder: show}, clips: {file: show}, albums: {file: {album, artist}}, packs: {file: pack} }
    coverOverrides: {},        // album / series card id -> cover picture chosen or pasted by the user
    cardSize: {},              // view (kind, or 'coll') -> result size step 0-4 (XS..XL); missing = M
    // Settings → Appearance (empty / default = the stock look): accent colour, playhead (colour empty = follows accent), panel tone, card corners
    accent: '', playheadColor: '', playheadStyle: 'line', playheadWidth: 2, panelTone: 'charcoal', cardRound: 10,
    groupAppearance: GROUP_DEFAULTS, // independent artwork, density and secondary details for local groups
    uiScale: 'auto',           // auto | smaller | larger | fixed: Settings → General → Interface size
    musicLayout: 'list',       // list | grid: Music albums and tracks as compact rows or as cards
    albumTracks: 'list',       // list | grid: the tracks inside an opened album as rows or as cards
    editView: 'grid',          // grid | list | row: the whole edit-mode page (chunk 209)
    editContents: {},          // media kind -> names | thumbs: how an open group shows its members in edit mode
    onlineCovers: false,      // look up missing album covers on MusicBrainz / Cover Art Archive
    albumOnlineMatching: false, // explicit album evidence review only; never enables scan/download lookups
    soundQuality: 'hq-mp3',    // hq-mp3 | original (needs Freesound login)
    reuseAnyQuality: true,     // already have it in another quality? use that instead of downloading
    movePlayhead: true,        // after "Add to timeline", jump the playhead to the end of the new clip
    disabledSources: [],       // sites switched off in Settings: no tab, not searched by "All"
    notInAll: ['folders', 'brave'], // sites that keep their tab but stay out of "All"
    noPreview: [],             // sites whose hover previews are off (nothing fetched ahead, nothing plays on hover)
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
    librarySetup: 'pending',   // pending | offered | skipped | completed | legacy: optional first-use organization
    legacyFolderGrouping: false, // older installs keep their folder-derived groups
    librarySetupChoices: null, // preferences only; consent and execution stay in library-setup.json
    // Media Pool bins per type ('' = the default "Stock Library/..." one), or the bin open in the Media Pool;
    // projectBins: { <project id>: { bins, current } } for projects that have their own.
    poolBins: { video: '', sfx: '', music: '', image: '', gif: '' },
    poolBinsCurrent: false,
    projectBins: {},         // remind (above the results) while sites wait for a key         // put the thumbnail / album cover into downloaded MP3s and MP4s
    youtubeFolders: [],        // folders only checked for earlier yt-dlp downloads (not searchable, not in the library)
    ytdlpPath: '',             // empty = find it on PATH
    normalizeSounds: 'off',    // off | peak | loudness (needs ffmpeg)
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
    hoverPreviews: true,       // hover previews on/off
    gifAutoplay: true,         // GIFs on screen play by themselves (off: they play on hover)
    shortcuts: {},             // keys the user changed: action id -> chord (core/shortcuts.js); missing = default
    hoverKey: 'p',            // with hover previews off, this key previews the card under the pointer
    devMode: null,             // developer notices (e.g. normalize toasts); null = on in the dev build only
    levelPreviews: true,       // even out how loud sound previews play (hover + player)
    compressVolume: false,     // narrow the loud/quiet range of previews (hover + player; files unchanged)
    skipSilence: true,         // sound previews start at the first sound, not a silent run-up (only what you hear)
    updateChecks: true,        // look for a new version (at most once a day)
    updateCheckedAt: 0,
    updateLatest: null,        // { version, zip, sha256, notes } from the last check
    updateFeed: '',            // overrides the address in update.json (testing)
    lastSite: 'all',
    lastKind: 'video',
    lastCollection: '',        // the collection open on the Collections tab
    creditsStyle: 'youtube',   // youtube | endcard | lines: how the Credits dialog copies
    // AI (Settings → AI and tagging): optional, everything works without it.
    autoFileNew: true,         // file new downloads into an existing group by themselves
    organizationAuthorization: null, // versioned metadata-only consent, written only by explicit Start
    organizationSpendSettlements: [], // atomic usage acknowledgment for recoverable organization requests
    aiTagging: false,          // tag the library and your folders in the background
    aiEngine: 'local',         // local (the panel's own models) | provider (the AI connection below)
    aiTagFolders: true,        // also your folders, after the library
    showResultCount: true,     // the "N videos" count on the results line (hover it for a count per site)
    tagsOnCards: false,        // tags show on result cards too; off = only in the full preview
    showUngroupedPanel: true, // edit mode: list ungrouped files in a side panel instead of loose cards
    showUngroupedBelow: true,  // Library: files that fit no group show below the groups
    textureTab: 'own',         // own | image: Textures get their own tab, or show as part of Image
    illustrationTab: 'own',    // own | image: same for Illustrations
    musicCoverTitles: 'always', // always | hover: title and meta lines on music album covers
    showAppearancePage: false, // developer switch: brings the hidden Settings > Appearance page back
    focusGlow: false,          // developer option: the accent border / ring on a focused search bar and settings field
    aiTagDetail: 'normal',     // few | normal | lots: how many tags a file gets (2 / 3 / 5)
    aiTagMinFiles: '3',        // '2' | '3' | '5' | '10' (a select, so text): AI tags used by fewer files are dropped after tagging
    lastfmKey: '',             // free Last.fm API key: music tags and moods from real data
    tmdbKey: '',               // each user's own free TMDB key (v3 key or read token): film details and posters
    aiExtraTags: '',         // own words the AI may pick, comma-separated
    aiProvider: '',            // '' | anthropic | openai | gemini | deepseek | ollama | lmstudio
    aiKeys: {},                // provider -> API key
    aiModels: {},              // provider -> model name
    aiModelLists: {},          // provider -> model names from its last Test (fills the model pop-up)
    aiBudgetK: 0,              // monthly limit for the AI connection in thousands of tokens (0 = none); tagging pauses when reached
    aiSpend: {},               // { month, input, output, calls }: tokens used this month (core/aispend.js)
    aiServers: {},             // ollama / lmstudio -> server address ('' = the default)
};

function defaultSettingsPath() {
    const base = process.env.APPDATA || path.join(os.homedir(), '.config');
    return path.join(base, 'StockBrowser', 'settings.json');
}

const EXTRA_SECRETS = new Set(['aiKeys', 'freesoundToken', 'freesoundClientId', 'shutterstockSubscription']);
const isSecret = k => /Key$/.test(k) || EXTRA_SECRETS.has(k);
const LIBRARY_SETTINGS = ['libraryDir', 'saveDirs', 'localFolders', 'folderUi', 'scanExclude',
    'folderTypes', 'youtubeFolders', 'groupOverrides', 'coverOverrides', 'legacyFolderGrouping'];

// Edit-mode presentation choices: anything unknown falls back to the default.
const EDIT_VIEWS = ['grid', 'list', 'row'];
function editChoices(patch) {
    const out = {};
    if ('editView' in patch) out.editView = EDIT_VIEWS.includes(patch.editView) ? patch.editView : 'grid';
    if ('editContents' in patch) {
        const c = patch.editContents, o = {};
        if (c && typeof c === 'object' && !Array.isArray(c)) for (const [k, v] of Object.entries(c)) if (v === 'names' || v === 'thumbs') o[k] = v;
        out.editContents = o;
    }
    return out;
}

// Choice settings: anything unknown falls back to the default.
const CHOICES = { textureTab: ['own', 'image'], illustrationTab: ['own', 'image'], musicCoverTitles: ['always', 'hover'] };
function choiceValues(patch) {
    const out = {};
    for (const [k, ok] of Object.entries(CHOICES)) if (k in patch) out[k] = ok.includes(patch[k]) ? patch[k] : DEFAULTS[k];
    if ('showAppearancePage' in patch) out.showAppearancePage = patch.showAppearancePage === true;
    return out;
}

class Settings {
    constructor(file = defaultSettingsPath()) {
        this.file = file;
        const existing = fs.existsSync(file);
        let saved = {};
        try { saved = readJson(file, {}); } catch { /* locked: start with defaults; update() re-reads and refuses to overwrite */ }
        this.data = { ...DEFAULTS };
        // Only keys this version knows are carried forward. Old releases left keys behind
        // (e.g. aiOrganizeAsked, 1,888 paths) and every later write paid for them.
        for (const [k, v] of Object.entries(saved)) if (k in DEFAULTS) this.data[k] = v;
        Object.assign(this.data, editChoices(this.data), choiceValues(this.data));
        if (existing && !Object.hasOwn(saved, 'groupAppearance')) this.data.groupAppearance = {};
        if (existing && !Object.hasOwn(saved, 'legacyFolderGrouping')) this.data.legacyFolderGrouping = true;
        if (existing && !['pending', 'offered', 'skipped', 'completed', 'legacy'].includes(saved?.librarySetup)) this.data.librarySetup = 'legacy';
        if (this.data.librarySetupChoices !== null) {
            try { this.data.librarySetupChoices = require('./librarysetup').choices(this.data.librarySetupChoices); }
            catch { this.data.librarySetupChoices = null; }
        }
    }

    get(key) { return this.data[key]; }

    all() { return { ...this.data }; }

    resetToDefaults({ keepKeys, keepLibrary } = {}) {
        if (typeof keepKeys !== 'boolean' || typeof keepLibrary !== 'boolean') throw new Error('Choose what to keep before resetting.');
        const disk = readJson(this.file, {}, () => { throw new Error('Saved settings are unreadable.'); });
        const next = structuredClone(DEFAULTS);
        const kept = [...(keepKeys ? Object.keys(DEFAULTS).filter(key => key !== 'hoverKey' && isSecret(key)) : []),
            ...(keepLibrary ? LIBRARY_SETTINGS : [])];
        for (const key of kept) if (Object.hasOwn(disk, key)) next[key] = disk[key];
        if (keepLibrary) this.write(next);
        else require('./appdirs').resetLibraryData(this, () => this.write(next));
    }

    update(patch) {
        if ('librarySetupChoices' in patch && patch.librarySetupChoices !== null) {
            const selected = require('./librarysetup').choices(patch.librarySetupChoices);
            if (Object.keys(patch.librarySetupChoices).some(k => !['jobs', 'divisions', 'future', 'mode', 'pools'].includes(k))) throw new Error('Invalid Library setup choices');
            patch = { ...patch, librarySetupChoices: selected };
        }
        if ('organizationAuthorization' in patch && patch.organizationAuthorization !== null) {
            const a = patch.organizationAuthorization;
            if (!a || a.version !== 1 || typeof a.provider !== 'string' || a.provider.length > 80
                || a.policy !== 'metadata-only-v1' || !/^[a-f0-9]{64}$/.test(a.endpoint)) throw new Error('Invalid organization authorization');
        }
        // Re-read so keys saved meanwhile by another running copy are kept.
        const disk = readJson(this.file, {});
        const known = {};
        for (const [k, v] of Object.entries(disk)) if (k in DEFAULTS) known[k] = v;
        const mine = {};
        for (const [k, v] of Object.entries(patch)) if (k in DEFAULTS) mine[k] = v;
        const valid = ['pending', 'offered', 'skipped', 'completed', 'legacy'];
        if (!valid.includes(known.librarySetup)) delete known.librarySetup; // keep the grandfathered state
        if ('groupAppearance' in mine) mine.groupAppearance = mergeGroupAppearance(known.groupAppearance || this.data.groupAppearance, mine.groupAppearance);
        Object.assign(mine, editChoices(mine), choiceValues(mine));
        const next = { ...this.data, ...known, ...mine };
        Object.assign(next, editChoices(next), choiceValues(next));
        this.write(next);
        return this.all();
    }

    write(next) {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const tmp = `${this.file}.${process.pid}.${Date.now()}.tmp`;
        try {
            fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
            replaceFileSync(tmp, this.file);
        } finally {
            fs.rmSync(tmp, { force: true });
        }
        this.data = next;
    }
}

function poolOptions(settings, division, pool = {}) {
    const light = ['image', 'texture', 'gif'].includes(division);
    return { ...pool, organisation: { depth: light ? 'light' : 'balanced', ...pool.organisation },
        tagging: { detail: light ? 'few' : settings.get('aiTagDetail'), minFiles: String(settings.get('aiTagMinFiles') || '3'), ...pool.tagging } };
}

module.exports = { Settings, DEFAULTS, poolOptions, defaultSettingsPath, isSecret };
