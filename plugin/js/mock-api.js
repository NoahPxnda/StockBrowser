// Fake stockAPI for working on the UI in a normal browser (no Electron, no keys, no Resolve).
// Never loaded inside the plugin: boot.js only pulls it in when the real bridge is missing.
(() => {
    const COLORS = ['#3b6e9e', '#8a5a3c', '#4f7d4a', '#6b4f8a', '#9e3b55', '#3c8a85'];
    let organizationReset = false, organizationUndo = null, organizationMode = 'organize';
    // ?resolve=off: in Resolve, no project. ?resolve=solo: standalone.
    const mockParams = new URLSearchParams(location.search);
    let organizeProgress = () => {}, organizationStatus = () => {};
    let organizationJob = { state: 'idle', pending: 0, total: 0, processed: 0 };

    // Deterministic UI fixtures only; never issue provider requests or simulate elapsed progress.
    const setupListeners = new Set();
    const setupJobs = ['organise', 'details', 'tags'], setupDivisions = ['video', 'music', 'sfx', 'image', 'texture', 'gif'];
    let setupRun = { state: 'idle', revision: 0, stages: [], queued: 0 };
    if (['running', 'paused', 'completed-with-exceptions'].includes(mockParams.get('setupRun'))) {
        setupRun = { state: mockParams.get('setupRun'), runId: 'fixture-library-run', revision: 3, jobs: setupJobs, divisions: setupDivisions, future: true, total: 48, job: 'details', queued: 0,
            stages: setupJobs.map((id, i) => ({ id, state: i === 0 ? 'completed' : i === 1 ? 'running' : 'pending', total: 48, processed: i === 0 ? 48 : i === 1 ? 12 : 0, exceptions: 0 })) };
        if (setupRun.state === 'completed-with-exceptions') { setupRun.job = null; setupRun.stages = setupRun.stages.map(s => ({ ...s, state: 'completed-with-exceptions', processed: 48, exceptions: 1, outcomes: { changed: 47, review: 1 } })); }
    }
    const setupCopy = () => JSON.parse(JSON.stringify(setupRun));
    const setupPublish = () => { const result = setupCopy(); for (const listener of setupListeners) listener(result); return result; };
    let organizeRows = [];
    const mockResolve = mockParams.get('resolve');
    // Explicit setup fixtures keep only onboarding state and folder registration across reloads.
    const mockSetup = mockParams.get('setup');
    const setupStorage = mockSetup === 'fresh' || mockSetup === 'existing' ? `stock-browser:setup:${mockSetup}` : null;
    const persistSetup = () => {
        if (setupStorage) localStorage.setItem(setupStorage, JSON.stringify({ librarySetup: settings.librarySetup, localFolders: settings.localFolders }));
    };
    const mockResolveInfo = () => mockResolve === 'off' ? { connected: true, project: null } : mockResolve === 'solo' ? { connected: false } : { connected: true, project: 'Mock Project', projectId: 'P1', timeline: 'Timeline 1' };
    const SOURCES = [
        { name: 'brave', label: 'Brave', kinds: ['image'], keyUrl: 'https://api-dashboard.search.brave.com/', needsKey: true, keySetting: 'braveKey' },
        { name: 'pexels', label: 'Pexels', kinds: ['video', 'image'], keyUrl: 'https://www.pexels.com/api/new/', needsKey: true, keySetting: 'pexelsKey' },
        { name: 'pixabay', label: 'Pixabay', kinds: ['video', 'image', 'illustration'], keyUrl: 'https://pixabay.com/api/docs/', needsKey: true, keySetting: 'pixabayKey' },
        { name: 'unsplash', label: 'Unsplash', kinds: ['image'], keyUrl: 'https://unsplash.com/oauth/applications', needsKey: true, keySetting: 'unsplashKey' },
        { name: 'flickr', label: 'Flickr', kinds: ['image'], keyUrl: 'https://www.flickr.com/services/apps/create/apply/', needsKey: true, keySetting: 'flickrKey' },
        { name: 'smithsonian', label: 'Smithsonian', kinds: ['image'], keyUrl: 'https://api.data.gov/signup/', needsKey: true, keySetting: 'smithsonianKey' },
        { name: 'coverr', label: 'Coverr', kinds: ['video', 'music'], keyUrl: 'https://coverr.co/developers', needsKey: true, paid: false, keySetting: 'coverrKey' },
        { name: 'europeana', label: 'Europeana', kinds: ['video'], keyUrl: 'https://pro.europeana.eu/pages/get-api', needsKey: true, paid: false, keySetting: 'europeanaKey' },
        { name: 'sfxmint', label: 'SFXMint', kinds: ['audio'], keyUrl: '', needsKey: false, paid: false, aiOnly: true, keySetting: null },
        { name: 'magnific', label: 'Magnific Music', kinds: ['music'], keyUrl: 'https://www.magnific.com/api', needsKey: true, paid: false, keySetting: 'magnificKey' },
        { name: 'ccmixter', label: 'ccMixter', kinds: ['music'], keyUrl: '', needsKey: false, paid: false, keySetting: null },
        { name: 'loc', label: 'Library of Congress', kinds: ['video'], keyUrl: '', needsKey: false, paid: false, keySetting: null },
        { name: 'shutterstock', label: 'Shutterstock', kinds: ['image'], keyUrl: 'https://www.shutterstock.com/developers/apps', needsKey: true, paid: true, keySetting: 'shutterstockKey' },
        { name: 'cleveland', label: 'Cleveland Museum of Art', kinds: ['image'], keyUrl: '', needsKey: false },
        { name: 'giphy', label: 'GIPHY', kinds: ['gif'], keyUrl: 'https://developers.giphy.com/dashboard/', needsKey: true, keySetting: 'giphyKey' },
        { name: 'klipy', label: 'KLIPY', kinds: ['gif'], keyUrl: 'https://partner.klipy.com/', needsKey: true, keySetting: 'klipyKey' },
        { name: 'jamendo', label: 'Jamendo', kinds: ['music'], keyUrl: 'https://devportal.jamendo.com/', needsKey: true, keySetting: 'jamendoKey' },
        { name: 'freesound', label: 'Freesound', kinds: ['audio'], keyUrl: 'https://freesound.org/apiv2/apply/', needsKey: true, keySetting: 'freesoundKey' },
        { name: 'youtube', label: 'YouTube', kinds: ['video', 'audio', 'music'], keyUrl: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com', needsKey: true, keySetting: 'youtubeKey' },
        { name: 'nasa', label: 'NASA', kinds: ['video', 'image', 'audio'], keyUrl: '' },
        { name: 'archive', label: 'Internet Archive', kinds: ['video', 'audio', 'music'], keyUrl: '' },
        { name: 'openverse', label: 'Openverse', kinds: ['image', 'audio', 'music', 'illustration'], keyUrl: '' },
        { name: 'polyhaven', label: 'Poly Haven', kinds: ['texture'], keyUrl: '' },
        { name: 'texel3d', label: '3DTexel', kinds: ['texture'], keyUrl: 'https://3dtexel.com/', needsKey: true, paid: false, keySetting: 'texel3dKey' },
        { name: 'matlib', label: 'GPUOpen MatLib', kinds: ['texture'], keyUrl: '', needsKey: false, paid: false, keySetting: null },
        { name: 'ambientcg', label: 'ambientCG', kinds: ['texture'], keyUrl: '' },
        { name: 'wikimedia', label: 'Wikimedia Commons', kinds: ['video', 'image', 'audio', 'illustration'], keyUrl: '' },
        { name: 'met', label: 'The Met', kinds: ['image'], keyUrl: '' },
        { name: 'folders', label: 'Your folders', kinds: ['video', 'image', 'audio', 'music', 'texture'], keyUrl: '' },
    ];
    const settings = {
        devMode: mockParams.has('organizer'),
        librarySetup: mockSetup === 'fresh' ? 'pending' : 'legacy',
        uiScale: 'auto', hoverPreviews: true, hoverKey: 'p', hideHelp: false, updateChecks: true, albumOnlineMatching: false, shutterstockSubscription: '', shutterstockSandbox: false,
        accent: '', playheadColor: '', playheadStyle: 'line', playheadWidth: 2, panelTone: 'charcoal', cardRound: 10,  showResultCount: true,
        pexelsKey: '', pixabayKey: 'x', braveKey: '', freesoundKey: 'x', freesoundClientId: '', freesoundToken: null,
        libraryDir: 'C:\\Users\\you\\Videos\\Stock Library', saveDirs: { video: '', sfx: 'D:\\SFX', music: '', image: '', texture: '', gif: '' },
        unsplashKey: '', flickrKey: 'x', smithsonianKey: 'x', shutterstockKey: 'x', youtubeKey: 'x', jamendoKey: 'x', giphyKey: 'x', youtubePlaylists: true, embedCovers: true, keyReminder: true, poolBins: { video: '', sfx: 'SFX', music: '', image: '', gif: '' }, poolBinsCurrent: false, projectBins: {}, notInAll: ['folders', 'brave'], youtubeMode: 'av', youtubeAudioFormat: 'mp3', youtubeFolders: ['C:/Users/you/Videos/yt-dlp'], ytdlpPath: '', videoQuality: '1080p', imageQuality: 'large',
        soundQuality: 'hq-mp3', reuseAnyQuality: true, movePlayhead: true, searchDefaults: null, hoverVolume: 0.5, aiTagMinFiles: '3', lastSite: 'all', lastKind: 'video', cardSize: {},
        disabledSources: ['unsplash', 'cleveland', 'shutterstock', 'wikimedia', 'met'], knownSources: [], levelPreviews: true, compressVolume: false, normalizeSounds: 'off', ffmpegPath: '', textureQuality: '2k', localFolders: ['C:/Textures/Texturelabs', 'D:/Music', 'D:/Anime'], folderTypes: { 'D:/Music': 'music' }, onlineCovers: false, filters: { hideAi: true, minQuality: '', maxLength: 0, sort: 'popular', exclude: '' },
        // Chunk 219 defaults.
        textureTab: 'own', illustrationTab: 'own', musicCoverTitles: 'always', gifAutoplay: true, showUngroupedBelow: true, showAppearancePage: false,
    };
    const settingsDefaults = JSON.parse(JSON.stringify(settings)); // what Reset page puts back
    if (mockSetup === 'fresh') settings.localFolders = [];

    // ?fixture=browse|images|sounds (chunk 216): the sample results of the redesign boards, for reports/redesign-check.cjs.
    // Only the board's sites are on, the day for result mixing is pinned, and the lists below are split between sites
    // so that the seeded mix of that day comes out in the board's order.
    const fixtureName = mockParams.get('fixture');
    const libFixture = ['library', 'edit', 'setup', 'dialogs'].includes(fixtureName); // chunk 217, see below
    const editFx = fixtureName === 'edit' || fixtureName === 'dialogs'; // chunk 221: Dialogs board = the Edit library data plus a 6-track album
    const grey = (w, h, shade = '#2a2a30') => 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="${shade}"/></svg>`);
    // A CSS linear-gradient as an SVG picture, so the fixture thumbnails stand in for the boards' art (v1..v8).
    const gradient = (w, h, deg, stops) => {
        const a = (deg - 90) * Math.PI / 180, len = Math.abs(w * Math.sin((deg * Math.PI) / 180)) + Math.abs(h * Math.cos((deg * Math.PI) / 180));
        const cx = w / 2, cy = h / 2, dx = Math.cos(a) * len / 2, dy = Math.sin(a) * len / 2;
        const body = stops.map(([c, p], i) => `<stop offset="${p ?? i / (stops.length - 1)}" stop-color="${c}"/>`).join('');
        return 'data:image/svg+xml;utf8,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}"><defs><linearGradient id="g" gradientUnits="userSpaceOnUse" x1="${cx - dx}" y1="${cy - dy}" x2="${cx + dx}" y2="${cy + dy}">${body}</linearGradient></defs><rect width="${w}" height="${h}" fill="url(#g)"/></svg>`);
    };
    const ART = [[180, [['#6d8aa8', 0], ['#2d3e52', .55], ['#1a1f26', 1]]], [160, [['#e3a45c', 0], ['#5a2f2a', .6], ['#1c1416', 1]]], [180, [['#1f3b2f', 0], ['#4f7a4a', .6], ['#9db36b', 1]]], [200, [['#202850', 0], ['#6a4c8f', .55], ['#e08a70', 1]]],
        [170, [['#9cc9d9', 0], ['#3b6f86', .6], ['#163242', 1]]], [190, [['#3a3a40', 0], ['#8a8a90', .5], ['#2a2a30', 1]]], [160, [['#c94f3c', 0], ['#3d1612', 1]]], [170, [['#2f5f8f', 0], ['#0f1f33', .7]]]];
    const art = (n, w, h) => gradient(w, h, ART[n - 1][0], ART[n - 1][1]);
    const FIXTURE = (() => {
        if (!['browse', 'images', 'sounds'].includes(fixtureName)) return null;
        const video = ([title, source, side, fps, d, extra], i) => ({ key: `${source}:video:fx${i}`, source, id: `fx${i}`, kind: 'video', title, tags: '', author: '', pageUrl: 'https://example.com/', thumb: art([4, 1, 7, 5, 8, 2, 6, 3][i] || 1, 320, 180), get preview() { return fixtureClip; },
            duration: d, width: side === 2160 ? 3840 : side === 1080 ? 1920 : 1280, height: side, fps, license: source === 'youtube' ? 'Standard YouTube license (not free to reuse)' : 'Free license', credit: source === 'youtube',
            downloaded: null, ready: false, inProject: false, ...(extra || {}) });
        const sound = ([title, source, format, license, d], i) => ({ key: `${source}:audio:fx${i}`, source, id: `fx${i}`, kind: 'audio', title, tags: '', author: '', pageUrl: 'https://example.com/', thumb: thumb('wave', i, 'audio'), get preview() { return TONE; },
            duration: d, width: 0, height: 0, format, license, credit: false, category: 'sfx', downloaded: null, ready: false, inProject: false });
        const image = (ratio, i) => ({ key: `pexels:image:fx${i}`, source: 'pexels', id: `fx${i}`, kind: 'image', title: `Mountain lake ${i + 1}`, tags: '', author: '', pageUrl: 'https://example.com/', thumb: art([5, 3, 1, 8, 6, 4, 7, 2, 1, 5, 3, 8][i], 300, Math.round(300 / ratio)), preview: '',
            duration: 0, width: Math.round(1000 * ratio), height: 1000, format: 'jpg', license: 'Free license', downloaded: null, ready: false, inProject: false });
        const cards = {
            browse: [['Neon street in the rain', 'pexels', 2160, 25, 18], ['Umbrellas crossing, top down', 'pixabay', 2160, 30, 12], ['Wet asphalt with tail lights', 'archive', 1080, 0, 22], ['Window rain, city bokeh', 'pexels', 2160, 25, 31, { downloaded: '4k', ready: true, author: 'Ana Lima', tags: 'rain, night, bokeh, city', codec: 'H.264', variants: [{ quality: '4k', width: 3840, height: 2160, bytes: 84000000 }],
                    aiTags: ['rain', 'night', 'bokeh', 'city'].map(name => ({ name, ai: false })) }],
                ['Tokyo crossing timelapse', 'pexels', 2160, 30, 15], ['Rainy night drive POV', 'youtube', 1080, 0, 222], ['Puddle reflections, close', 'pixabay', 2160, 60, 9], ['Taxi passing in the rain', 'pexels', 2160, 25, 14]].map(video).concat([{
                // Only the YouTube tab lists it: a playlist card for the right-click menu.
                key: 'youtube:playlist:PLfx', source: 'youtube', id: 'PLfx', kind: 'video', playlist: { id: 'PLfx', count: 24 }, title: 'City rain, long takes', tags: '', author: 'Night Roads', pageUrl: 'https://example.com/',
                thumb: art(2, 320, 180), embed: 'https://www.youtube-nocookie.com/embed/videoseries?list=PLfx', ytdlp: true, license: 'Standard YouTube license (not free to reuse)', credit: true, duration: 0, width: 0, height: 0 }]),
            sounds: [['Whoosh, fast air pass', 'freesound', 'WAV', 'CC0', 1.8], ['Cinematic swoosh transition', 'pixabay', 'MP3', 'Pixabay Content License', 2.4], ['Reverse cymbal whoosh', 'freesound', 'FLAC', 'CC BY', 3.1], ['Sword swing whoosh set', 'openverse', 'WAV', 'CC BY', 4],
                ['Low boom transition', 'freesound', 'WAV', 'CC0', 2.9], ['Glitch whoosh', 'pixabay', 'MP3', 'Pixabay Content License', 1.2], ['Wind gust pass by', 'freesound', 'WAV', 'CC BY', 5.6], ['Riser into hit', 'openverse', 'MP3', 'CC0', 6.3],
                ['Paper flip whoosh', 'freesound', 'WAV', 'CC0', 0.9], ['Spaceship fly-by', 'pixabay', 'MP3', 'Pixabay Content License', 4.8], ['Ambient swell, long', 'freesound', 'WAV', 'CC0', 12], ['Tape stop whoosh', 'pixabay', 'MP3', 'Pixabay Content License', 1.6],
                ['Arrow fly-by', 'freesound', 'WAV', 'CC BY', 1.1], ['Air release hiss', 'openverse', 'WAV', 'CC0', 2.2], ['Magic sparkle sweep', 'freesound', 'WAV', 'CC0', 3.4]].map(sound),
            images: [1.5, 0.67, 1.5, 1.33, 1, 1.78, 0.75, 1.5, 1.33, 0.8, 1.78, 1].map(image),
        };
        // Which site's answer carries which card (positions in the board's order), from tools: the seeded mix of that day.
        const split = {
            browse: { pixabay: [0, 4, 6], pexels: [1, 3, 5], archive: [2], nasa: [7], youtube: [8] },
            sounds: { pixabay: [1, 6, 10, 13], freesound: [0, 2, 3, 4, 5, 7, 8, 9, 11, 12, 14] },
            images: { pexels: [0, 3, 6, 9, 11], unsplash: [1, 8], pixabay: [2, 4, 7, 10], nasa: [5] },
        };
        const totals = {
            browse: { pexels: 412, pixabay: 388, nasa: 96, archive: 144 },
            sounds: { freesound: 204, pixabay: 71 },
            images: { pexels: 900, pixabay: 800, unsplash: 410, nasa: 200 },
        };
        const kind = { browse: 'video', sounds: 'audio', images: 'image' }[fixtureName];
        const sites = { browse: ['pexels', 'pixabay', 'nasa', 'archive', 'youtube', 'vimeo'], sounds: ['freesound', 'pixabay', 'openverse'], images: ['pexels', 'pixabay', 'unsplash', 'nasa', 'wikimedia', 'brave'] }[fixtureName];
        const notInAll = { browse: ['youtube', 'vimeo', 'folders'], sounds: ['openverse', 'folders'], images: ['wikimedia', 'brave', 'folders'] }[fixtureName];
        const extra = { browse: { nasa: { vimeo: 200 } }, sounds: { freesound: { openverse: 43 } }, images: {} }[fixtureName]; // totals of sites outside All still count in the footer
        return { kind, extra, cards: cards[fixtureName], split: split[fixtureName], totals: totals[fixtureName], sites: [...sites, 'giphy'], notInAll };
    })();
    if (FIXTURE) {
        if (!SOURCES.some(x => x.name === 'vimeo')) SOURCES.push({ name: 'vimeo', label: 'Vimeo', kinds: ['video'], keyUrl: 'https://vimeo.com/', needsKey: true, keySetting: 'vimeoKey' });
        SOURCES.find(x => x.name === 'pixabay').kinds.push('audio');
        Object.assign(settings, {
            uiScale: 'fixed', hoverVolume: 0.64, lastKind: FIXTURE.kind, lastSite: 'all', notInAll: FIXTURE.notInAll, pexelsKey: 'x', unsplashKey: 'x', keyReminder: false, skipSilence: true, localFolders: [], librarySetup: 'completed',
            disabledSources: SOURCES.map(x => x.name).filter(n => !FIXTURE.sites.includes(n) && n !== 'folders'),
        });
        window.__mixDay = '2026-11-20';
    }
    // ?fixture=keys (chunk 219): the SitesKeys board. Keys for Pexels, YouTube, Freesound, Unsplash and Last.fm; none for Pixabay, Brave, TMDB.
    if (fixtureName === 'keys') { // only the board's sites, in its order; Your folders stays for the search machinery
        const keep = ['pexels', 'pixabay', 'nasa', 'youtube', 'unsplash', 'brave', 'freesound', 'archive', 'openverse', 'polyhaven', 'giphy', 'folders'];
        const all = SOURCES.splice(0, SOURCES.length);
        keep.forEach(n => { const x = all.find(y => y.name === n); if (x) SOURCES.push(x); });
        const gp = SOURCES.find(y => y.name === 'giphy'); if (gp) gp.needsKey = false; // the board lists no GIPHY key row
    }
    if (fixtureName === 'keys') Object.assign(settings, { disabledSources: ['brave'], notInAll: ['folders', 'youtube', 'openverse'], noPreview: ['unsplash'], pexelsKey: 'fixture-key-pexels', pixabayKey: '', braveKey: '', youtubeKey: 'fixture-key-youtube', freesoundKey: 'fixture-key-freesound', unsplashKey: 'fixture-key-unsplash', flickrKey: '', smithsonianKey: '', shutterstockKey: '', jamendoKey: '', giphyKey: 'fixture-key-giphy', lastfmKey: 'fixture-key-lastfm', tmdbKey: '',
        // SearchSet board: Video max length 1 min; Pexels and YouTube video have their own minimum resolution.
        searchDefaults: { version: 1, common: { hideAi: true, commercialOnly: false, hideShortForm: false, orientation: '', minQuality: '', maxLength: 0, sort: 'popular', cc0Only: false, exclude: '', gifType: 'gifs' },
            media: { video: { maxLength: 60 } }, sites: {}, siteMedia: { pexels: { video: { minQuality: '4k' } }, youtube: { video: { minQuality: '1080p' } } } } });
    // ?fixture=folders (chunk 218): the Folders board, your disk read-only. Roots: the library and two folders.
    if (fixtureName === 'folders') Object.assign(settings, { uiScale: 'fixed', hoverVolume: 0.64, lastSite: 'disk', lastKind: 'video', keyReminder: false, libraryDir: 'C:\\Stock Library', localFolders: ['D:\\Projects', 'E:\\Samples'], librarySetup: 'completed' });
    if (libFixture) Object.assign(settings, { uiScale: 'fixed', hoverVolume: 0.64, lastKind: 'music', lastSite: 'folders', showUngroupedPanel: true, keyReminder: false, localFolders: ['C:\\Music'], librarySetup: 'completed' });
    // ?fixture=setup: the Organize your library question screen (Setup board). Answers change this list.
    const setupFx = fixtureName === 'setup';
    if (setupFx) Object.assign(settings, { uiScale: 'fixed', hoverVolume: 0.64, keyReminder: false, aiProvider: 'mock', aiModels: { mock: 'mock' }, librarySetup: 'completed', localFolders: [], lastKind: 'music', lastSite: 'folders' });
    let setupGroups = [];
    if (setupFx) {
        const mem = (parentId, names, flag) => names.map((name, i) => ({ id: parentId + '-' + i, name, division: 'music', parentId, role: 'set', more: 9 + i, ...(flag === i ? { needsLook: true, why: 'folder-name' } : {}) }));
        const fr = (id, name, division = 'music') => ({ id, name, division, role: 'umbrella' });
        const albums = ['Lo-fi Beds Vol. 2', 'Cinematic Rises', 'Chiptune Pack', 'Nordic Ambience', 'Trailer Hits', 'Hope Piano'];
        const sounds = [['Transitions', 140, 'sfx'], ['Ambience', 62, 'sfx'], ['Interview B-roll', 34, 'video'], ['Risers', 28, 'sfx'], ['Drone shots', 19, 'video'], ['UI clicks', 41, 'sfx']];
        const counts = [24, 18, 30, 11, 20, 9];
        setupGroups = [
            { id: 'j-sbr', name: 'Steel Ball Run Fan OST', division: 'music', parentId: 'j', role: 'set', more: 14, folder: 'Downloads/fan', needsLook: true, why: 'series-by-title' },
            fr('j', "JoJo's Bizarre Adventure"), ...mem('j', ['Stardust Crusaders', 'Diamond Is Unbreakable', 'Golden Wind', 'Stone Ocean', 'Phantom Blood']),
            fr('d', 'Danganronpa'), ...mem('d', ['Danganronpa OST', 'Goodbye Despair', 'Danganronpa V3', 'Despair Remixed', 'Hope Piano II']),
            fr('f', 'FNAF fan soundtracks'), ...mem('f', ['Night One', 'Night Two', 'Night Three', 'Night Four'], 1),
            ...albums.map((name, i) => ({ id: 'a' + i, name, division: 'music', role: 'set', more: counts[i], ...(name === 'Chiptune Pack' ? { needsLook: true, why: 'folder-name' } : {}) })),
            ...Array.from({ length: 18 }, (_, i) => ({ id: 'x' + i, name: 'Album ' + (i + 7), division: 'music', role: 'set', more: 8 + i })),
            ...sounds.map(([name, n, division], i) => ({ id: 's' + i, name, division, role: 'set', more: n })),
            ...Array.from({ length: 5 }, (_, i) => ({ id: 'sx' + i, name: 'Sound set ' + (i + 7), division: 'sfx', role: 'set', more: 12 + i }))
        ];
    }
    const setupOverview = () => {
        const divisions = { video: [], image: [], texture: [], gif: [], music: [], sfx: [] };
        for (const g of setupGroups) divisions[g.division].push({ ...g });
        return { revision: 1, canUndo: false, organized: 62, ungrouped: 22, needsLook: setupGroups.filter(g => g.needsLook).length, divisions };
    };
    const setupAnswer = (key, how) => {
        const id = String(key).split(':').pop(), g = setupGroups.find(x => x.id === id);
        if (!g) return;
        g.needsLook = false; delete g.why;
        if (how === 'remove') g.parentId = null;
        if (how === 'ungroup') setupGroups = setupGroups.filter(x => x !== g);
    };
    if (setupStorage) {
        try {
            const saved = JSON.parse(localStorage.getItem(setupStorage));
            if (saved && ['pending', 'offered', 'skipped', 'completed', 'legacy'].includes(saved.librarySetup)) settings.librarySetup = saved.librarySetup;
            if (Array.isArray(saved?.localFolders) && saved.localFolders.every(folder => typeof folder === 'string')) settings.localFolders = saved.localFolders;
        } catch { /* An unavailable or stale browser fixture starts from its defaults. */ }
    }
    const library = new Map(); // key -> quality
    const mockTags = new Map(); // key -> [{ name, ai }]
    const inProject = new Set();
    let collections = [{ id: 'c1', name: 'whooshes', items: [] }]; // { id, name, items: [asset] }
    const collList = () => collections.map(c => ({ id: c.id, name: c.name, keys: c.items.map(i => i.key) }));
    let progressFn = () => {};

    function thumb(label, i, kind) {
        const c = COLORS[i % COLORS.length];
        const svg = kind === 'audio'
            ? `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 100" preserveAspectRatio="none"><rect width="400" height="100" fill="#000"/>${Array.from({ length: 80 }, (_, j) => {
                const hgt = 8 + Math.abs(Math.sin(j * 0.37 + i) * 70) * Math.exp(-j / (30 + i * 5));
                return `<rect x="${j * 5}" y="${50 - hgt / 2}" width="3" height="${hgt}" fill="#555"/>`;
            }).join('')}</svg>`
            : `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 180"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c}"/><stop offset="1" stop-color="#111"/></linearGradient></defs><rect width="320" height="180" fill="url(#g)"/><text x="16" y="164" font-family="Segoe UI" font-size="18" fill="rgba(255,255,255,.55)">${label}</text></svg>`;
        return 'data:image/svg+xml;utf8,' + encodeURIComponent(svg);
    }

    function fake(site, asKind, query, page, n) {
        const texture = asKind === 'texture';
        const gif = asKind === 'gif';
        const music = asKind === 'music';
        const illustration = asKind === 'illustration';
        const kind = texture || illustration ? 'image' : gif ? 'video' : music ? 'audio' : asKind;
        const q = query || 'popular';
        return Array.from({ length: n }, (_, j) => {
            const i = (page - 1) * n + j;
            const id = `${q.length}${i}${site.length}`;
            const key = `${site}:${kind}:${id}`;
            const vertical = kind !== 'audio' && i % 5 === 3;
            return {
                key, source: site, id, kind,
                title: kind === 'audio' ? `${q} ${['whoosh', 'hit', 'ambience', 'click', 'rise'][i % 5]} ${i + 1}` : `${q} ${['timelapse', 'clouds', 'drone shot', 'sunset', 'close up'][i % 5]}`,
                tags: q, author: ['Ana Lee', 'Jonas K', 'Pixel Studio', 'sound_ninja', 'Marta'][i % 5], authorUrl: 'https://example.com/',
                pageUrl: 'https://example.com/', thumb: thumb(`${site} ${kind} ${i + 1}`, i + site.length, kind), preview: kind === 'audio' ? TONE : '', previewLarge: '',
                duration: kind === 'video' ? 8 + (i * 7) % 40 : kind === 'audio' ? 0.4 + (i * 1.7) % 12 : 0,
                width: kind === 'audio' ? 0 : vertical ? 1080 : 3840, height: kind === 'audio' ? 0 : vertical ? 1920 : 2160,
                license: site === 'freesound' ? (i % 3 ? 'CC0' : 'CC BY') : `${site === 'pexels' ? 'Pexels' : 'Pixabay Content'} License`,
                credit: site === 'freesound' && i % 3 === 0,
                ...(site === 'brave' ? { author: '', rightsUnknown: true, credit: true, license: 'Web image: check the rights at the source' } : {}),
                texture, ...(illustration ? { illustration: true, tags: `${q}, ${i % 2 ? 'vector' : 'illustration'}` } : {}), ...(site === 'shutterstock' ? { paid: true, license: 'Shutterstock licence (paid)' } : {}), ...(site === 'folders' ? { localFile: 'C:/Textures/x.jpg' } : {}),
                ...(site === 'youtube' ? { embed: 'https://www.youtube-nocookie.com/embed/jNQXAC9IVRw', thumbIsArt: kind === 'audio', preview: '' } : {}),
                ...(site === 'archive' && kind === 'audio' ? { thumbIsArt: true, thumb: thumb('cover', i, 'video') } : {}),
                ...(kind === 'audio' ? { category: music ? 'music' : 'sfx' } : {}),
                ...(site === 'youtube' ? { ytdlp: true } : {}),
                ...(site === 'jamendo' ? { thumbIsArt: true, thumb: thumb('album', i, 'video'), nc: i % 2 === 0, credit: true, license: 'CC BY-NC-SA', peaks: Array.from({ length: 160 }, (_, b) => Math.round(120 + 120 * Math.sin(b / 7 + i))) } : {}),
                ...(gif ? { gif: true, sticker: i % 4 === 3, rightsUnknown: true, credit: true, license: 'GIPHY: check the rights yourself', duration: 0, ...(i % 4 === 3 ? { stillPreview: thumb('sticker', i, 'video'), hoverImage: thumb('sticker!', i, 'video') } : {}) } : {}),
                downloaded: site === 'folders' ? 'on disk' : library.get(key) || null, ready: library.has(key), inProject: inProject.has(key),
            };
        });
    }

    const wait = ms => new Promise(r => setTimeout(r, ms));

    // Albums, a series and its seasons from "your folders" (they open like playlists).
    function folderGroup(type, id, title, count, extra = {}) {
        const kind = type === 'album' ? 'audio' : 'video';
        const unit = { album: 'track', series: 'season', season: 'episode' }[type];
        return {
            key: `folders:${kind}:g${id}`, source: 'folders', id: `g${id}`, kind, title, author: '', tags: '', thumb: thumb(title, id.length, 'video'),
            playlist: { count, unit: extra.unit || unit, folder: type, ...(extra.parts ? { parts: extra.parts } : {}) }, group: { type, id: `mock-group-${id}`, ai: true }, license: 'Your file', duration: 0, width: 0, height: 0, variants: [],
            ...(type === 'album' ? { category: 'music' } : {}), ...extra,
        };
    }
    function folderGroups(kind) {
        const list = kind === 'music'
            ? [folderGroup('album', 'a1', 'Discovery', 14, { author: 'Daft Punk' }), folderGroup('album', 'a2', 'Random Access Memories', 13, { author: 'Daft Punk', group: { type: 'album', id: 'mock-group-a2', needsLook: true, lookReasons: ['folder-name'] } })]
            : [folderGroup('series', 's1', 'Cowboy Bebop', 3, { parts: { seasons: 3, episodes: 26, extras: 0, clips: 0 } }), folderGroup('series', 's2', "JoJo's Bizarre Adventure", 6, { group: { type: 'series', franchise: true, tag: 'JOJO', music: 24 }, parts: { seasons: 3, episodes: 113, extras: 2, clips: 19 } })];
        for (const g of list) all.set(g.key, g);
        return list;
    }
    async function openFolderGroup(key) {
        await wait(300);
        const g = all.get(key);
        let items;
        if (g.id === 'gs2') items = [['Episodes', 'Season 1 · Phantom Blood', 26], ['Episodes', 'Season 2 · Stardust Crusaders', 48], ['Episodes', 'Season 3 · Diamond Is Unbreakable', 39], ['OVA & Movies', 'OVA · Phantom Blood', 2], ['Clips', 'Clips', 14], ['Clips', 'Fan edits', 5]].map(([section, t, n], i) => ({ ...folderGroup('season', `s2-${i}`, t, n, { unit: section === 'Clips' ? 'clip' : section === 'Episodes' ? 'episode' : 'video' }), section, show: "JoJo's Bizarre Adventure", title: section === 'Episodes' ? `JoJo's Bizarre Adventure · ${t}` : t }));
        else if (g.playlist.folder === 'series') items = [1, 2, 3].map(n => ({ ...folderGroup('season', `s1-${n}`, `Cowboy Bebop · Season ${n}`, 9 - n), section: 'Episodes', show: 'Cowboy Bebop' }));
        else items = fake('folders', g.kind === 'audio' ? 'music' : 'video', g.title, 1, g.playlist.count)
            .map((i, n) => ({ ...i, key: `${g.key}-${n}`, title: g.kind === 'audio' ? `${n + 1}. Track ${n + 1}` : `Episode ${n + 1}`, ...(g.kind === 'audio' ? { thumb: g.thumb, thumbIsArt: true, ...(n === 0 ? { divider: 'Disc 1' } : n === 7 ? { divider: 'Disc 2' } : {}) } : {}) }));
        for (const it of items) all.set(it.key, it);
        return { title: g.title, items };
    }

    // A 3 s test tone as a playable preview URL (sites' previews are plain URLs too).
    const TONE = (() => {
        const sr = 8000, len = sr * 3;
        const v = new DataView(new ArrayBuffer(44 + len * 2));
        const str = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
        str(0, 'RIFF'); v.setUint32(4, 36 + len * 2, true); str(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
        v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, len * 2, true);
        for (let i = 0; i < len; i++) v.setInt16(44 + i * 2, Math.round(8000 * Math.sin(2 * Math.PI * 440 * i / sr) * Math.exp(-i / len)), true);
        return URL.createObjectURL(new Blob([v.buffer], { type: 'audio/wav' }));
    })();
    // A ~3 s counter clip for the video fixture files (no video is bundled), recorded once from a canvas
    // so frame stepping is visible (chunk 212). Resolves to null where MediaRecorder is missing.
    const COUNTER_CLIP = (() => {
        if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) return Promise.resolve(null);
        return new Promise(resolve => {
            const c = Object.assign(document.createElement('canvas'), { width: 320, height: 180 }), g = c.getContext('2d');
            const rec = new MediaRecorder(c.captureStream(30)), chunks = [];
            rec.ondataavailable = e => chunks.push(e.data);
            rec.onstop = () => resolve(URL.createObjectURL(new Blob(chunks, { type: 'video/webm' })));
            const t0 = performance.now();
            const draw = () => {
                const t = (performance.now() - t0) / 1000;
                g.fillStyle = '#123'; g.fillRect(0, 0, 320, 180);
                g.fillStyle = '#fff'; g.font = '72px sans-serif'; g.fillText(t.toFixed(1), 70, 110);
                if (t < 3) requestAnimationFrame(draw); else rec.stop();
            };
            rec.start(); draw();
        });
    })();
    let fixtureClip = ''; // the fixture videos' hover preview, once the counter clip is recorded
    COUNTER_CLIP.then(url => { fixtureClip = url || ''; });
    let all = new Map();

    // Opt-in organization fixture (?orgFixture=repair) for visual drag-and-drop checks: a small
    // deterministic two-level store (umbrellas, sets, revision and undo) in its own namespace.
    // ?fixture=library|edit|setup (chunk 217): a small music library on the same store, for reports/redesign-check.cjs.
    const orgFixture = mockParams.get('orgFixture') === 'repair' || libFixture;
    let orgState = null;
    const resetOrgFixture = () => { orgState = {
        revision: 1, undo: null,
        groups: [
            { id: 'mu1', name: 'Music Library', division: 'music', role: 'umbrella', parentId: null },
            { id: 'mu2', name: 'Anime Music', division: 'music', role: 'umbrella', parentId: null },
            { id: 'ms1', name: 'Discovery', division: 'music', role: 'set', parentId: 'mu1' },
            { id: 'ms2', name: 'Random Access Memories', division: 'music', role: 'set', parentId: 'mu1' },
            { id: 'ms3', name: 'Cowboy Bebop OST', division: 'music', role: 'set', parentId: 'mu2' },
            { id: 'vu1', name: 'Cowboy Bebop', division: 'video', role: 'umbrella', parentId: null },
            { id: 'vu2', name: 'JoJo', division: 'video', role: 'umbrella', parentId: null },
            { id: 'vs1', name: 'Season 1', division: 'video', role: 'set', parentId: 'vu1' },
            { id: 'vs2', name: 'Season 2', division: 'video', role: 'set', parentId: 'vu1' },
            // Chunk 209: a Sounds collection of two packs, a loose pack, and a music franchise with two sections.
            { id: 'su1', name: 'Transitions', division: 'sfx', role: 'umbrella', parentId: null },
            { id: 'ss1', name: 'Whooshes', division: 'sfx', role: 'set', parentId: 'su1' },
            { id: 'ss2', name: 'Risers', division: 'sfx', role: 'set', parentId: 'su1' },
            { id: 'ss3', name: 'Door sounds', division: 'sfx', role: 'set', parentId: null },
        ] };
        // Chunk 211: dividers are records owned by a franchise; a group points at its divider by id.
        orgState.sections = [{ id: 'sec-main', groupId: 'mu1', label: 'Main series', order: 0 }, { id: 'sec-spin', groupId: 'mu1', label: 'Spin-offs', order: 1 }];
        for (const g of orgState.groups) if (g.id === 'ms1') g.sectionId = 'sec-main'; else if (g.id === 'ms2') g.sectionId = 'sec-spin';
        // Chunk 210: one coloured group and one hidden group for the manual check.
        orgState.groups.find(g => g.id === 'ms1').color = 2;
        orgState.groups.find(g => g.id === 'ss2').hidden = true;
    };
    if (libFixture) {
        // Neutral names. Shapes match the Library and Edit library boards: an indigo franchise with sections of 3 and 2 albums
        // (the third has two discs and 13 tracks), a second franchise, 5 loose albums and ungrouped tracks.
        const g = (id, name, extra = {}) => ({ id, name, division: 'music', role: 'set', parentId: null, ...extra });
        const cv = { a1: ['#d9544a', '#5b1630'], a2: ['#e9c25a', '#8a4a12'], a3: ['#56b8a3', '#163e4a'], a4: ['#7c78e8', '#241d55'], a5: ['#e07ab0', '#4a1a44'], a6: ['#9fb0c0', '#2a3440'], a7: ['#6fbf5a', '#1e3d1c'], a8: ['#f08a3c', '#4a1f10'], a9: ['#4aa0e8', '#10284a'], a10: ['#c8b8a0', '#3d3226'] };
        orgState = { revision: 1, undo: null, sections: [
            { id: 'sec-off', groupId: 'fa', label: fixtureName === 'dialogs' ? 'Trigger Happy Havoc' : 'Official', order: 0 }, ...(fixtureName === 'dialogs' ? [{ id: 'sec-gd', groupId: 'fa', label: 'Goodbye Despair', order: 1 }] : []), { id: 'sec-fan', groupId: 'fa', label: fixtureName === 'dialogs' ? 'V3' : 'Fan albums', order: 2 },
            { id: 'sec-b1', groupId: 'fb', label: 'Part one', order: 0 }, { id: 'sec-b2', groupId: 'fb', label: 'Part two', order: 1 }, { id: 'sec-b3', groupId: 'fb', label: 'Part three', order: 2 }],
        groups: [
            g('fa', 'Danganronpa', { role: 'umbrella', color: 5, order: 0, art: 'a4' }), g('fb', "JoJo's Bizarre Adventure", { role: 'umbrella', color: 3, order: 1, art: 'a2' }),
            g('a1', 'Danganronpa OST', { parentId: 'fa', sectionId: 'sec-off', order: 0, art: 'a4', year: '2010', tracks: 48 }),
            g('a2', 'Goodbye Despair', { parentId: 'fa', sectionId: fixtureName === 'dialogs' ? 'sec-gd' : 'sec-off', order: 1, art: 'a5', year: '2012', tracks: fixtureName === 'dialogs' ? 6 : editFx ? 12 : 52, ...(fixtureName === 'dialogs' ? { artist: 'Masafumi Takada' } : {}) }),
            g('a3', 'Danganronpa V3', { parentId: 'fa', sectionId: 'sec-off', order: 2, art: 'a1', year: '2017', fullTitle: 'Danganronpa V3 Original Soundtrack', artist: 'Masafumi Takada', tracks: 13, discs: [8, 'Disc 2'] }),
            g('a4', 'Despair Remixed', { parentId: 'fa', sectionId: fixtureName === 'dialogs' ? 'sec-gd' : 'sec-fan', order: 3, art: 'a6', year: '2021', tracks: 14 }),
            g('a5', 'Hope Piano', { parentId: 'fa', sectionId: 'sec-fan', order: 4, art: 'a10', year: '2023', tracks: 12 }),
            ...[['b1', 'Lumen Dawn', 'sec-b1', 'a2'], ['b2', 'Lumen Noon', 'sec-b1', 'a8'], ['b3', 'Lumen Dusk', 'sec-b2', 'a3'], ['b4', 'Lumen Night', 'sec-b2', 'a9'], ['b5', 'Lumen Echo', 'sec-b3', 'a5'], ['b6', 'Lumen Finale', 'sec-b3', 'a1']]
                .map(([id, n, sec, a], i) => g(id, n, { parentId: 'fb', sectionId: sec, order: 10 + i, art: a, year: String(2001 + i), tracks: 3 })),
            ...(fixtureName === 'dialogs' ? [g('u1', 'Ultra Despair Girls OST', { order: 30, art: 'a7', tracks: 22 }), g('u2', 'Ultra Despair Remixes', { parentId: 'fb', sectionId: 'sec-b3', order: 31, art: 'a9', tracks: 8 })] : []),
            ...[['l1', 'Lo-fi Beds Vol. 2', 'a3', 24], ['l2', 'Cinematic Rises', 'a9', 18], ['l3', 'Chiptune Pack', 'a7', 30], ['l4', 'Nordic Ambience', 'a6', 11], ['l5', 'Trailer Hits', 'a8', 20]].map(([id, n, a, t], i) => g(id, n, { order: 20 + i, art: a, tracks: t })),
        ] };
        const names = ['Welcome to the Killing Game', 'Discussion -BREAK-', 'Truth or Lies', 'Ultimate Academy for Gifted Juveniles', 'Mind Mine', 'Climax Reasoning', 'Hope Is Despair', 'Thriller Act', 'Dangan V3 Opening', 'Trial Underground', 'Discussion -HEAT UP-', 'Despair Syndrome', 'Rebuttal Showdown'], durs = [134, 182, 167, 118, 211, 140, 245, 104, 129, 192, 175, 158, 200];
        orgState.files = [];
        for (const grp of orgState.groups) {
            grp.cover = cv[grp.art] ? gradient(132, 132, 150, [[cv[grp.art][0], 0], [cv[grp.art][1], 1]]) : '';
            for (let n = 0; n < (grp.tracks || 0); n++) orgState.files.push({
                key: `folders:music:${grp.id}-${n}`, title: grp.discs || grp.tracks < 20 ? names[n % names.length] : `${grp.name} ${n + 1}`, source: 'folders', kind: 'audio', division: 'music', category: 'music', downloaded: 'on disk',
                groupId: grp.id, order: n, ...(editFx && grp.id === 'a2' ? { title: ['New World Order', 'Beautiful Days', 'Island Ruins', 'Ekoro Kun', 'Daily Life', 'Box 15', 'Monomi Theme', 'Trial Start', 'Nonstop Debate', 'Logic Dive', 'Panic Talk Action', 'Closing Argument'][n] } : {}), duration: grp.id === 'a3' && n === 2 ? 62 : durs[n % durs.length], preview: TONE, ...(fixtureName === 'dialogs' && grp.id === 'a2' ? { duration: [151, 184, 132, 115, 160, 178][n], thumb: grp.cover } : {}), ...(grp.discs && n === 0 ? { divider: 'Disc 1' } : grp.discs && n === grp.discs[0] ? { divider: grp.discs[1] } : {}) });
        }
        const loose = editFx ? [['Monokuma Rap (fan cover).mp3', 192], ['dr2_ost_bonus_07.flac', 108], ['Trial theme orchestral.wav', 260], ['untitled_track_03.mp3', 122], ['Hope remix extended.mp3', 341], ['Lo-fi despair beat.mp3', 175], ['ambient_rain_loop.wav', 60], ['V3 piano medley.mp3', 374], ['Opening TV size.mp3', 90], ['bgm_school_day.ogg', 138], ['Killing harmony live.mp3', 242], ['Boss rush mix.mp3', 453]]
            : [['rain_loop_soft.wav', 72], ['Untitled theme demo', 160], ['crowd_murmur_bed.mp3', 185], ['piano_sketch_03.wav', 58], ['Boss Fight (cut)', 104], ['wind_low_drone.wav', 130]];        loose.forEach(([title, duration], n) => orgState.files.push({ key: `folders:music:u${n}`, title, source: 'folders', kind: 'audio', division: 'music', category: 'music', downloaded: 'on disk', groupId: null, duration, preview: TONE, order: n }));
    }
    if (orgFixture && !libFixture) {
        resetOrgFixture();
        orgState.files = setupDivisions.flatMap(division => Array.from({ length: 95 }, (_, n) => ({
            key: `folders:${division}:${n}`, title: `${division === 'music' ? 'Unsorted track' : 'Unsorted clip'} ${String(n + 1).padStart(3, '0')}`,
            source: 'folders', kind: ['music', 'sfx'].includes(division) ? 'audio' : division, division, category: division,
            downloaded: 'on disk', groupId: null, ...(['music', 'sfx'].includes(division) ? { preview: TONE } : {}),
        })));
        COUNTER_CLIP.then(url => { if (url) orgState.files.filter(f => f.kind === 'video').forEach(f => { f.preview = url; }); });
        // Give the sets some members so opened groups are not empty.
        for (const [id, n] of [['ms1', 6], ['ms2', 5], ['ms3', 4], ['ss1', 6], ['ss2', 5], ['ss3', 4], ['vs1', 4], ['vs2', 3]]) {
            const g = orgState.groups.find(x => x.id === id);
            orgState.files.filter(f => f.division === g.division && !f.groupId).slice(0, n).forEach(f => { f.groupId = id; });
        }
        try { const saved = JSON.parse(sessionStorage.getItem('stock-corrections-fixture')); if (saved?.files && saved?.groups && saved?.sections) orgState = saved; } catch { /* fresh fixture */ }
    }
    const orgSnap = () => ({ groups: structuredClone(orgState.groups), files: structuredClone(orgState.files), sections: structuredClone(orgState.sections) });
    const saveOrgFixture = () => sessionStorage.setItem('stock-corrections-fixture', JSON.stringify(orgState));
    const fixtureGroupCard = g => ({ key: 'folders:group:' + g.id, title: g.name, source: 'folders', parentId: g.parentId || null,
        kind: ['music', 'sfx'].includes(g.division) ? 'audio' : g.division, category: g.division,
        playlist: { folder: g.role === 'umbrella' ? 'franchise' : g.division === 'music' ? 'album' : g.division === 'sfx' ? 'pack' : 'collection', count: editFx && g.id === 'a2' ? 52 : editFx && g.id === 'a3' ? 62 : orgState.files.filter(f => f.groupId === g.id).length },
        group: { stable: true, id: g.id, role: g.role, division: g.division, type: g.role === 'umbrella' ? 'franchise' : 'collection', ...(g.color ? { color: g.color } : {}), ...(g.hidden ? { hidden: true } : {}), ...(g.collage ? { collage: g.collage } : {}) },
        ...(g.sectionId ? { sectionId: g.sectionId, section: orgState.sections.find(x => x.id === g.sectionId)?.label } : {}), author: g.artist || '', tags: [], thumb: g.cover || '', ...(g.year ? { albumInfo: { year: g.year, ...(g.fullTitle ? { title: g.fullTitle } : {}) } } : {}), variants: [], duration: 0 });

    const cancelled = new Set();
    async function fakeDownload(key) {
        if (library.has(key)) return { quality: library.get(key), reused: true };
        cancelled.delete(key);
        for (let f = 0; f <= 1; f += 0.1) {
            if (cancelled.has(key)) throw new Error('Download cancelled.');
            progressFn({ key, fraction: f }); await wait(90);
        }
        const q = key.startsWith('brave:') ? 'original' : key.includes(':audio:') ? 'hq-mp3' : key.includes(':image:') ? 'large' : '1080p';
        library.set(key, q);
        progressFn({ key, fraction: 1, done: true, quality: q });
        return { quality: q, reused: false };
    }

    window.stockAPI = {
        state: async () => ({ settings: { ...settings }, indexFolder: 'C:\Users\you\AppData\Roaming\StockBrowser\libraries\0d1738b8ec86', sources: SOURCES, resolve: mockResolveInfo(), inResolve: mockResolve !== 'solo', version: '1.1.0' }),
        settingsDefaults: async () => JSON.parse(JSON.stringify(settingsDefaults)),
        resolveStatus: async () => mockResolveInfo(),
        restoreConversions: async () => ({ done: 2, failed: [] }),
        search: async ({ query, site, kind, page, skip = [], filters }) => {
            if (orgFixture && site === 'folders') {
                const division = kind === 'audio' ? 'sfx' : kind;
                const items = [...orgState.groups.filter(g => g.division === division && !g.parentId).sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity)).map(fixtureGroupCard),
                    ...orgState.files.filter(f => f.division === division && !f.groupId).slice(0, 12)].filter(i => !query || i.title.toLowerCase().includes(query.toLowerCase()));
                items.forEach(i => all.set(i.key, i));
                return { items, errors: [], hasMore: false, exhausted: [] };
            }
            window.__mockFilters = filters;
            if (FIXTURE && kind === FIXTURE.kind) {
                await wait(350);
                if (site === 'folders' && kind === 'video') { // Library: one group the organizer was not sure about
                    const groups = folderGroups('video').map((g, i) => (i ? g : { ...g, group: { ...g.group, needsLook: true } }));
                    const shown = filters?.needsLook ? groups.filter(g => g.group.needsLook) : groups;
                    for (const it of shown) all.set(it.key, it);
                    return { items: shown, errors: [], hasMore: false, exhausted: [site], totals: {} };
                }
                const mine = page === 1 && FIXTURE.split[site] ? FIXTURE.split[site].map(i => FIXTURE.cards[i]) : [];
                for (const it of mine) all.set(it.key, it);
                return { items: mine, errors: [], hasMore: false, exhausted: [site], totals: FIXTURE.totals[site] ? { [site]: FIXTURE.totals[site], ...(FIXTURE.extra[site] || {}) } : {} };
            }
            await wait(site === 'openverse' ? 1800 : 350);
            const names = (site === 'all' ? SOURCES.map(s => s.name).filter(n => !settings.notInAll.includes(n)) : [site]).filter(n => SOURCES.find(s => s.name === n).kinds.includes(kind));
            if (!names.length) return { items: [], errors: [], hasMore: false, exhausted: [], unsupported: `${site} offers no ${kind}.` };
            const lists = names.filter(n => !skip.includes(n)).map(n => fake(n, kind, query, page, site === 'all' ? 12 : 24));
            // YouTube's own tab, page 1: two playlists first.
            if (site === 'youtube' && page === 1) lists[0].unshift(...[0, 1].map(j => ({
                key: `youtube:playlist:PL${j}`, source: 'youtube', id: `PL${j}`, kind: kind === 'video' ? 'video' : 'audio', playlist: { id: `PL${j}`, count: 38 - j * 20 },
                title: j ? 'Ape Escape 3' : 'Ape Escape Soundtrack (HQ)', author: 'chaffXgrenade', pageUrl: 'https://example.com/', thumb: thumb('playlist', j, 'video'), thumbIsArt: true,
                embed: 'https://www.youtube-nocookie.com/embed/videoseries?list=PL06360565CFC0FAC0', category: kind === 'music' ? 'music' : 'sfx', ytdlp: true,
                license: 'Standard YouTube license (not free to reuse)', credit: true, nc: true, duration: 0, width: 0, height: 0,
            })));
            // Your folders, page 1: albums (Music) or a series (Video) first.
            if (site === 'folders' && page === 1 && (kind === 'music' || kind === 'video')) lists[0].unshift(...folderGroups(kind));
            const items = [];
            for (let i = 0; i < 24; i++) for (const l of lists) if (l[i]) items.push(l[i]);
            for (const it of items) all.set(it.key, it);
            // Every 7th result pretends to be tagged AI-generated, to see the filter work.
            const shown = items.filter((it, i) => !(window.__mockFilters?.hideAi !== false && i % 7 === 6));
            return { items: shown, hidden: items.length - shown.length, errors: [], hasMore: site !== 'brave' && page < 3, exhausted: site === 'brave' || page >= 3 ? names : [], totals: Object.fromEntries(names.map(n => [n, 1234])) };
        },
        disk: async ({ path: dir, kind, query = '' } = {}) => {
            const D = (path, name, count, kids = [], up = null) => ({ path, name, count, kids, up });
            const dirs = [D('C:\\Stock Library', 'Stock Library', 1900, ['Videos', 'Music', 'Sound Effects'].map(n => 'C:\\Stock Library\\' + n)),
                ...['Videos', 'Music', 'Sound Effects'].map(n => D('C:\\Stock Library\\' + n, n, 640, [], 'C:\\Stock Library')),
                D('D:\\Projects', 'D:\\Projects', 140, ['D:\\Projects\\Footage', 'D:\\Projects\\Music beds']),
                D('D:\\Projects\\Footage', 'Footage', 96, ['D:\\Projects\\Footage\\B-roll', 'D:\\Projects\\Footage\\Interviews'], 'D:\\Projects'),
                D('D:\\Projects\\Footage\\B-roll', 'B-roll', 42, ['Drone', 'City nights', 'Rejected'].map(n => 'D:\\Projects\\Footage\\B-roll\\' + n), 'D:\\Projects\\Footage'),
                ...[['Drone', 14], ['City nights', 9], ['Rejected', 13]].map(([n, c]) => D('D:\\Projects\\Footage\\B-roll\\' + n, n, c, [], 'D:\\Projects\\Footage\\B-roll')),
                D('D:\\Projects\\Footage\\Interviews', 'Interviews', 12, [], 'D:\\Projects\\Footage'), D('D:\\Projects\\Music beds', 'Music beds', 0, [], 'D:\\Projects'),
                D('E:\\Samples', 'E:\\Samples', 31, [])];
            const by = Object.fromEntries(dirs.map(d => [d.path, d]));
            const open = by[dir] ? dir : 'D:\\Projects\\Footage\\B-roll'; // the board's open folder
            const trail = []; for (let d = by[open]; d; d = d.up && by[d.up]) trail.unshift(d);
            const tree = [];
            const add = (d, depth) => { tree.push({ path: d.path, name: d.name, depth, count: d.count, on: d.path === open, parent: d.up, kids: d.kids.length, empty: d.count === 0, added: d.path === 'D:\\Projects\\Footage' }); for (const k of d.kids) by[k] ? add(by[k], depth + 1) : null; };
            for (const r of ['C:\\Stock Library', 'D:\\Projects', 'E:\\Samples']) add(by[r], 0);
            const subs = by[open].kids.map(k => by[k] ? { path: k, name: by[k].name, files: by[k].count, folders: by[k].kids.length, mtime: 1.76e12 - k.length * 7e8 } : { path: k, name: k.split('\\').pop(), files: { Drone: 14, 'City nights': 9, Rejected: 6 }[k.split('\\').pop()], folders: 0, mtime: 1.75e12 });
            const F = ([name, sub, art_, d, k = 'video'], i) => ({ key: `${open}\\${name}`, path: `${open}\\${name}`, source: 'folders', id: `d${i}`, kind: k, title: name, tags: '', author: '', pageUrl: '', thumb: art(art_, 320, 180), get preview() { return fixtureClip; },
                duration: d, width: k === 'image' ? 6000 : 3840, height: k === 'image' ? 4000 : 2160, fps: 50, mtime: 1.74e12 + i * 3e9, license: '', credit: false, downloaded: null, ready: true, inProject: false });
            const files = open === 'D:\\Projects\\Footage\\B-roll' ? [['C0042.MP4', '4K', 3, 24], ['C0043.MP4', '4K', 1, 21], ['bridge_wide.mov', '4K', 8, 40], ['market_pan.mp4', '1080p', 2, 16], ['sunset_tl.mp4', '4K', 4, 12], ['still_01.jpg', '6000', 5, 0, 'image']].map(F) : [];
            const crumb = trail.flatMap((d, i) => i ? [{ path: d.path, name: d.name }] : d.path.startsWith('D:') ? [{ path: d.path, name: 'D:' }, { path: d.path, name: 'Projects' }] : [{ path: d.path, name: d.name }]);
            const words = query.toLowerCase().split(/\s+/).filter(Boolean), hit = f => words.every(w => f.title.toLowerCase().includes(w));
            return { path: open, up: by[open].up, crumb, tree, subs: words.length ? [] : subs, total: by[open].count, searched: words.length > 0, files: files.filter(f => (!kind || f.kind === kind) && hit(f)) };
        },
        library: async ({ kind, query }) => ({
            items: [...all.values()].filter(i => library.has(i.key) && (kind === 'music' ? i.kind === 'audio' && i.category === 'music' : kind === 'audio' ? i.kind === 'audio' && i.category !== 'music' : kind === 'gif' ? i.gif : i.kind === kind && !i.gif) && (!query || i.title.includes(query)))
                .map(i => ({ ...i, downloaded: library.get(i.key), ready: true, inProject: inProject.has(i.key) })),
            errors: [], hasMore: false, exhausted: [],
        }),
        randomItems: async ({ kind, count }) => {
            const items = fake('pexels', kind || 'video', 'random', 1 + Math.floor(Math.random() * 50), Math.min(Number(count) || 20, 200));
            return { items: items.map(i => ({ ...i, downloaded: null, ready: false })), total: 1240 };
        },
        startup: () => {},
        collections: async () => collList(),
        collectionItems: async ({ id, query }) => ({
            items: ((collections.find(c => c.id === id) || {}).items || []).filter(i => !query || i.title.includes(query))
                .map(i => ({ ...i, downloaded: library.get(i.key) || null, ready: library.has(i.key), inProject: inProject.has(i.key) })),
            errors: [], hasMore: false, exhausted: [],
        }),
        createCollection: async (name, key) => {
            const id = `c${Date.now()}`;
            collections.push({ id, name, items: key && all.get(key) ? [all.get(key)] : [] });
            return { id, list: collList() };
        },
        renameCollection: async (id, name) => { collections.find(c => c.id === id).name = name; return collList(); },
        deleteCollection: async id => { collections = collections.filter(c => c.id !== id); return collList(); },
        collect: async (id, key, on) => {
            const c = collections.find(x => x.id === id);
            c.items = c.items.filter(i => i.key !== key);
            if (on) c.items.push(all.get(key));
            return collList();
        },
        refreshFlags: async keys => keys.map(k => ({ key: k, downloaded: library.get(k) || null, ready: library.has(k), inProject: inProject.has(k) })),
        saveSettings: async patch => {
            if (patch.librarySetup && (mockParams.get('setupSave') === 'failed' || (mockParams.get('setupSave') === 'completed-failed' && patch.librarySetup === 'completed'))) throw new Error('Mock setup save failed.');
            Object.assign(settings, patch);
            persistSetup();
            return { ...settings };
        },
        download: fakeDownload,
        cancelDownload: async key => { cancelled.add(key); return true; },
        addToTimeline: async key => {
            const r = await fakeDownload(key);
            const imported = !inProject.has(key);
            inProject.add(key);
            return { ...r, imported, track: 1 + (inProject.size % 2), trackType: key.includes(':audio:') ? 'audio' : 'video', timeline: 'Timeline 1' };
        },
        importToPool: async key => {
            const r = await fakeDownload(key);
            const imported = !inProject.has(key);
            inProject.add(key);
            return { ...r, imported };
        },
        showInFolder: async () => {},
        openExternal: async url => console.log('openExternal', url),
        chooseLibraryDir: async () => ({ ...settings }),
        addLocalFolder: async () => {
            if (mockParams.get('setupPicker') === 'cancel') return { ...settings };
            const folder = mockParams.get('setupPicker') === 'duplicate' ? settings.localFolders[0] || 'C:/Packs/Overlays' : 'C:/Packs/Overlays';
            if (!settings.localFolders.includes(folder)) settings.localFolders = [...settings.localFolders, folder];
            persistSetup();
            return { ...settings };
        },
        rescanFolders: async () => ({}),
        folderCounts: async () => Object.fromEntries(settings.localFolders.map((f, i) => [f, { shown: [24, 36, 11, 8][i % 4], skipped: 0 }])),
        diagnosticsStatus: async () => ({ storageError: false, dir: 'Sample diagnostics (mock)', lastWrite: 0 }),
        addExcludeFolder: async () => { settings.scanExclude = [...(settings.scanExclude || []), 'D:/Music/Old']; return { ...settings }; },
        exportSetup: async () => ({ saved: false }),
        importSetup: async () => ({ imported: false, settings: { ...settings } }),
        addKnownFolder: async () => { settings.youtubeFolders = [...settings.youtubeFolders, 'D:/Old downloads/SFX']; return { ...settings }; },
        knownDownloads: async () => Object.fromEntries([...settings.localFolders, ...settings.youtubeFolders].map((f, i) => [f, i * 7])),
        openLibraryFolder: async () => {},
        // Test tones at very different volumes, so playback levelling can be checked in a browser.
        previewBytes: async key => {
            if (!key.includes(':audio:')) return null;
            const n = Number(String(key).replace(/\D/g, '').slice(-2)) || 0;
            const amp = [0.01, 0.05, 0.3, 0.9][n % 4];
            const sr = 22050, len = sr;
            const data = new DataView(new ArrayBuffer(44 + len * 2));
            const str = (o, t) => [...t].forEach((c, i) => data.setUint8(o + i, c.charCodeAt(0)));
            str(0, 'RIFF'); data.setUint32(4, 36 + len * 2, true); str(8, 'WAVEfmt ');
            data.setUint32(16, 16, true); data.setUint16(20, 1, true); data.setUint16(22, 1, true);
            data.setUint32(24, sr, true); data.setUint32(28, sr * 2, true); data.setUint16(32, 2, true); data.setUint16(34, 16, true);
            str(36, 'data'); data.setUint32(40, len * 2, true);
            for (let i = 0; i < len; i++) data.setInt16(44 + i * 2, Math.round(amp * 32767 * Math.exp(-3 * i / len) * (0.6 + 0.4 * Math.sin(i / (300 + n * 40))) * Math.sin(2 * Math.PI * 440 * i / sr)), true);
            return new Uint8Array(data.buffer);
        },
        testKey: async (site, key) => (key && key.length > 3 ? { ok: true, message: 'Works' } : { ok: false, message: key ? 'Key not accepted. Check that you copied all of it (no spaces).' : 'Paste a key first.' }),
        toolStatus: async () => ({ ffmpeg: { ok: true, message: 'ffmpeg found' }, ytdlp: { ok: true, message: 'yt-dlp found (version 2026.08.19)' } }),
        installYtdlp: async () => ({ installed: true, path: 'C:/Users/me/AppData/Local/StockBrowser/bin/yt-dlp.exe' }),
        updateYtdlp: async () => ({ ok: false, message: 'yt-dlp was installed with winget. Update it with: winget upgrade yt-dlp' }),
        timelineCredits: async () => ({ timeline: 'Timeline 1', otherClips: 3, list: [
            { title: 'Thunder 01', author: 'Jo', site: 'Wikimedia Commons', license: 'CC BY-SA 4.0', ...(fixtureName === 'dialogs' ? { title: 'Neon street in the rain', author: 'Jonas K.', site: 'Openverse', license: 'CC BY' } : {}), link: 'https://commons.wikimedia.org/', credit: true, onTimeline: true },
            { title: fixtureName === 'dialogs' ? 'Window rain' : 'Popular Timelapse', author: 'Ana Lee', site: 'Pexels', license: 'Pexels License', link: 'https://example.com/', credit: false, ...(fixtureName === 'dialogs' ? { onTimeline: true } : {}) },
            { title: 'Calm Piano', author: 'Marta', site: 'Pixabay', license: 'Pixabay Content License', ...(fixtureName === 'dialogs' ? { title: 'Reverse cymbal whoosh', author: 'user cmh', site: 'Freesound', license: 'CC BY' } : {}), link: 'https://example.com/', credit: true, ...(fixtureName === 'dialogs' ? {} : { usage: 'Music by Marta from Pixabay' }), ...(fixtureName === 'dialogs' ? { onTimeline: true } : {}) },
            ...(fixtureName === 'dialogs' ? [{ title: 'Rainy night drive POV', author: '', site: 'YouTube', license: '', link: '', credit: false, onTimeline: true }, ...['Umbrellas crossing', 'Street Hum', 'Soft Pad', 'Birdsong', 'Wind Bed'].map(t => ({ title: t, author: 'Ana Lee', site: 'Pexels', license: 'Pexels License', link: 'https://example.com/', credit: false, onTimeline: true }))] : []),
        ] }),
        copyText: async () => {},
        checkUpdate: async force => (force ? { available: false, current: '1.1.0', reason: 'This copy has no update address (it was not made by the installer).' } : { available: true, current: '1.1.0', version: '1.2.0', notes: '' }),
        installUpdate: async () => { await wait(800); return { updated: true, version: '1.2.0' }; },
        localWave: async () => null,
        localThumb: async () => null,
        setCover: async () => undefined,
        coverImage: async () => undefined,
        coverChoices: async () => [],
        coverSearch: async () => [],
        organizeStatus: async () => ({ ...organizationJob }),
        librarySetupStatus: async () => setupCopy(),
        librarySetupInfo: async opts => ({ ...opts, jobs: opts?.pools ? setupJobs.filter(id => Object.values(opts.pools).some(p => p.jobs.includes(id))) : opts?.jobs || setupJobs, divisions: opts?.pools ? Object.keys(opts.pools) : opts?.divisions || setupDivisions, future: opts?.future === true,
            roots: [{ id: 'library', name: 'Downloads' }, ...settings.localFolders.map((folder, i) => ({ id: 'fixture-root-' + i, name: folder }))],
            poolCounts: { video: 35, image: 12, music: 36, sfx: 8, texture: 0, gif: 3 },
            provider: 'Fixture AI', model: 'Sample model', engine: 'local', budgetK: 20, usage: {}, authorization: 'a'.repeat(64),
            disclosures: (opts?.jobs || setupJobs).map(id => ({ id, available: true, sent: ({ organise: 'Fixture disclosure: file names, folders and metadata go to the selected AI.', details: 'Music query text goes to MusicBrainz and Cover Art Archive; TV show names go to TVmaze; film titles and years go to TMDB with your key. No AI requests.', tags: 'Local CLIP/CLAP inference; models may download from Hugging Face. Music catalogs may receive artist and title.' })[id] })) }),
        librarySetupStart: async opts => {
            const jobs = opts.pools ? setupJobs.filter(id => Object.values(opts.pools).some(p => p.jobs.includes(id))) : opts.jobs;
            const divisions = opts.pools ? setupDivisions.filter(id => id in opts.pools) : opts.divisions;
            setupRun = { ...opts, choices: opts.pools ? { mode: opts.mode, pools: opts.pools } : opts, jobs, divisions,
                runId: 'fixture-library-run', revision: setupRun.revision + 1, state: 'running', division: divisions[0], job: jobs[0], total: 48, queued: 0,
                stages: jobs.map(id => ({ id, state: 'pending', total: 0, processed: 0, exceptions: 0 })) };
            settings.librarySetupChoices = setupRun.choices; return setupPublish();
        },
        librarySetupScope: async () => { throw Error('Use reports/organisation-guide-check.cjs for exact scoped host checks.'); },
        librarySetupRebuild: async () => { throw Error('Use reports/organisation-guide-check.cjs for exact scoped host checks.'); },
        librarySetupMaintenance: async () => { throw Error('Use reports/organisation-guide-check.cjs for exact scoped host checks.'); },
        librarySetupPause: async () => { setupRun = { ...setupRun, revision: setupRun.revision + 1, state: 'paused', reason: 'paused' }; return setupPublish(); },
        librarySetupContinue: async () => { setupRun = { ...setupRun, revision: setupRun.revision + 1, state: 'running', reason: null }; return setupPublish(); },
        librarySetupCancel: async () => { setupRun = { ...setupRun, revision: setupRun.revision + 1, state: 'cancelled', reason: 'cancelled' }; return setupPublish(); },
        librarySetupResume: async () => { setupRun = { ...setupRun, revision: setupRun.revision + 1, state: 'running', reason: null }; return setupPublish(); },
        onLibrarySetupStatus: fn => { setupListeners.add(fn); return () => setupListeners.delete(fn); },
        organizeStart: async opts => {
            if (opts?.mode === 'leftovers') return opts.estimate ? { requests: 2, tokens: 3400, divisions: ['music', 'video'], sent: 'File and folder names, cached media metadata, and group labels go to your AI without your user name. Media content is not uploaded. Nothing is moved or renamed.' } : { requests: 2, applied: 1, skipped: 0 };
            organizationJob = { ...organizationJob, state: 'completed' }; organizationStatus(organizationJob); return { ...organizationJob };
        },
        organizePause: async () => { organizationJob = { ...organizationJob, state: 'paused' }; organizationStatus(organizationJob); return { ...organizationJob }; },
        onOrganizationStatus: fn => { organizationStatus = fn; },
        organizationUngrouped: async ({ division, query = '', offset = 0, limit = 40, expectedRevision } = {}) => {
            const revision = orgFixture ? orgState.revision : 1, restart = expectedRevision !== undefined && expectedRevision !== revision;
            const loose = orgFixture ? orgState.files.filter(f => f.division === division && !f.groupId) : [];
            const matching = loose.filter(f => query.toLowerCase().trim().split(/\s+/).every(w => f.title.toLowerCase().includes(w)));
            if (restart) offset = 0;
            const items = matching.slice(offset, offset + limit);
            items.forEach(i => all.set(i.key, i));
            return { revision, canUndo: orgFixture && !!orgState.undo, restart, offset, limit, total: loose.length + (editFx ? 2 : 0), matching: matching.length + (editFx && !query.trim() ? 2 : 0), items, hasMore: offset + items.length < matching.length };
        },
        organizationReview: async ({ division }) => {
            const groups = orgFixture ? orgState.groups.filter(g => g.division === division) : [];
            const files = orgFixture ? orgState.files.filter(f => f.division === division) : [];
            return { division, revision: orgFixture ? orgState.revision : 1, canUndo: orgFixture && !!orgState.undo, tags: [], ungrouped: files.filter(f => !f.groupId).length,
                groups: groups.map(g => ({ id: g.id, key: 'folders:mock:' + g.id, name: g.name, role: g.role, parentId: g.parentId || null, cover: g.cover || '', artist: g.artist || '', year: '', genre: '', more: 0,
                    files: files.filter(f => f.groupId === g.id).map(f => ({ key: f.key, name: f.title, tags: [] })) })) };
        },
        organizationOverview: async () => setupFx ? setupOverview() : ({ ...(libFixture ? { bytes: 19757000000 } : {}), revision: 1, canUndo: false, organized: 62, ungrouped: 20, needsLook: 2, needsLookBy: { music: 1, video: 1 }, divisions: {
            video: [{ name: 'Anime' }, { name: 'Nature clips' }, { name: 'Ungrouped files', unassigned: true, files: [{}, {}], more: 4 }],
            music: [{ name: 'Album one' }, { name: 'Album two' }, { name: 'Album three' }], sfx: [], image: [{ name: 'Ungrouped files', unassigned: true, files: [{}], more: 9 }], texture: [], gif: [] } }),
        organizeInfo: async () => ({ fixes: 2, sent: 'File names, folder names, cached metadata and group labels go to your AI. Media files stay on disk.', rules: { instructions: 'Use clear names and keep manual decisions.' },
            enrich: { sent: 'Review album details and covers sends your AI only each music album\'s group label, the album and album artist its tracks agree on, and opaque tokens. No paths, file names, media, images or credentials.', allowance: 'At most 20 albums, 400 tracks and 2 AI calls. Accepting replaces the previous undo.' } }),
        organizePreview: async ({ mode, scope, includeProtected, useFixes, experiment }) => {
            const progress = fields => organizeProgress({ phaseName: 'preparation', label: 'Preparing inventory…', step: 0, steps: 1, ...fields });
            organizeRows = [];
            if (mode !== 'remove' && mode !== 'enrich') progress({});
            await wait(mode === 'remove' ? 100 : 400);
            if (mode === 'enrich') {
                if (mockParams.get('setupReview') === 'failed') throw new Error('Mock organization failed.');
                organizationMode = mode;
                const unit = (id, name, before, after, count) => ({ id, name, type: 'proposal', status: 'changed', count, evidence: [], before: [before], after: [after], why: `All ${count} tracks' embedded tags agree.`, tree: [{ label: 'Affected albums', items: [name] }] });
                return { id: 'mock-enrich', suppressed: [], coverage: null, usage: { calls: 1, input: 420, output: 30, estimated: false },
                    outcomes: { changed: 2, unchanged: 1, uncertain: 2, skipped: 0, failed: 0 },
                    proposals: [unit('enrich-1', 'Disc One (source label)', 'Album title: Disc One (source label)', 'Album title: Midnight Drive', 12),
                        { ...unit('enrich-2', 'Compilation Hits', 'Album artist: None', 'Album artist: Various Artists', 18), fields: [{ field: 'artist', before: '', after: 'Various Artists' }], before: ['Album artist: None', 'Cover: None'], after: ['Album artist: Various Artists', 'Cover: Compilation Hits · MusicBrainz · 2004'], cover: { source: 'MusicBrainz', thumb: 'data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 96 96%22%3E%3Crect width=%2296%22 height=%2296%22 fill=%22%23536%22/%3E%3C/svg%3E' } }] };
            }
            if (mockParams.get('setupReview') === 'failed') throw new Error('Mock organization failed.');
            if (mockParams.get('setupReview') === 'cancelled') throw new Error('Organization cancelled.');
            let coverage;
            if (mode !== 'remove') {
                const size = experiment?.batchSize || 80;
                const failed = mockParams.get('organizer') === 'failed';
                const partial = mockParams.get('organizer') === 'partial' && (!experiment?.maxBatches || experiment.maxBatches >= 3);
                const totalFiles = 240, totalBatches = Math.ceil(totalFiles / size);
                const completedBatches = failed ? 0 : partial ? 1 : Math.min(experiment?.maxBatches || totalBatches, totalBatches);
                const processedFiles = completedBatches * size;
                progress({ phaseName: 'grouping', label: `Groups: ${scope} (batch 1 of ${totalBatches})`, phase: 1, division: scope, batch: 1, totalBatches, processedFiles: 0, totalFiles });
                organizeRows = [{ t: new Date().toISOString(), event: 'organize.batch', batch: 1, kind: scope, ms: 420 },
                    { t: new Date().toISOString(), event: 'organize.reply', batch: 1, why: failed ? 'unreadable' : 'parsed', count: failed ? 0 : 1, finish: failed ? 'length' : 'complete', reason: failed ? 'output-limit' : undefined, textBytes: failed ? 0 : 500 }];
                if (partial || failed) {
                    for (let batch = partial ? 2 : 1; batch <= (partial ? 3 : Math.min(2, experiment?.maxBatches || 2)); batch++) {
                        progress({ phaseName: 'grouping', label: `Groups: ${scope} (batch ${batch} of ${totalBatches})`, phase: 1, batch, totalBatches });
                        organizeRows.push({ t: new Date().toISOString(), event: 'organize.reply', batch, why: 'unreadable', finish: 'length', reason: 'output-limit', count: 0, textBytes: 0 });
                    }
                }
                if (failed) throw new Error(experiment?.maxBatches === 1 ? 'Invalid organization proposal: model response. Check response diagnostics and try a smaller developer trial.' : 'Stopped after two consecutive unreadable AI responses. Try “Try 20 files” in developer mode and inspect response diagnostics before running again.');
                coverage = { completedBatches, totalBatches, attemptedBatches: completedBatches + (partial ? 2 : 0), processedFiles, totalFiles,
                    remainingFiles: totalFiles - processedFiles, failedFiles: partial ? size * 2 : 0, failedBatches: partial ? 2 : 0, unreadableStop: partial,
                    partialReason: partial ? 'unreadable-responses' : processedFiles < totalFiles ? 'batch-cap' : null,
                    globalReview: experiment?.globalReview === false ? 'disabled' : partial ? 'partial' : 'completed', calls: experiment?.globalReview === false || partial ? 0 : 1 };
                progress({ phaseName: 'validation', label: 'Validating completed suggestions…', step: completedBatches, steps: totalBatches, phase: 1 });
            }
            organizationMode = mode;
            const changed = mode === 'remove' ? 'Reset organization' : mode === 'rebuild' ? 'Rebuild AI organization' : 'Group related items';
            return { id: 'mock-preview', coverage, fixed: useFixes ? 3 : 0, suppressed: organizationReset && mode === 'organize' ? [{ id: 'example-01', name: 'Example 01' }, { id: 'example-02', name: 'Example 02' }] : [],
                outcomes: { changed: 1, unchanged: 0, uncertain: 0, skipped: 0, failed: 0 },
                proposals: [{ id: mode === 'remove' ? 'remove-scope' : 'mock-change', name: changed, type: 'proposal', status: 'changed', editable: mode !== 'remove',
                    count: 2, evidence: ['example-01', 'example-02'], why: mode === 'remove' ? `2 items in scope; ${includeProtected ? 2 : 1} become ungrouped; 1 group and 0 sections removed; ${includeProtected ? 0 : 1} protected placements retained.` : 'Names and current group evidence',
                    before: { division: scope, group: mode === 'remove' ? 'Example group' : 'Ungrouped', section: 'None', order: 'File order', aliases: 'None' },
                    after: { division: scope, group: mode === 'remove' ? includeProtected ? 'Ungrouped' : '1 ungrouped, 1 protected placement retained' : 'Example group', section: 'None', order: 'File order', aliases: 'None' },
                    tree: [{ label: 'Affected files', items: ['Example 01', 'Example 02'], more: 0 }] }] };
        },
        organizeRefine: async ({ text }) => ({ applied: text ? 1 : 0, skipped: 0, reasons: [], proposals: [{
            id: 'mock-change', name: 'Refined group', type: 'proposal', status: 'changed', editable: true, count: 2,
            why: 'Updated from your instruction', before: { group: 'Loose files' }, after: { group: 'Refined group' },
            tree: [{ label: 'Affected files', items: ['Example 01', 'Example 02'] }] }] }),
        organizeApply: async ({ picks }) => { organizationUndo = organizationReset; organizationReset = organizationMode === 'remove'; return { changes: picks.length, ...(['organize', 'rebuild'].includes(organizationMode) ? { affectedAssetKeys: ['folders:audio:ga1-0', 'folders:audio:ga1-1'], affectedGroupIds: ['mock-group-a1'] } : {}) }; },
        organizeCancel: async () => true,
        ungroup: async key => {
            if (setupFx) { setupAnswer(key, 'ungroup'); return true; }
            if (!orgFixture) return true;
            const id = String(key).replace('folders:group:', '');
            orgState.undo = orgSnap(); orgState.redo = null;
            for (const g of orgState.groups) if (g.parentId === id) g.parentId = null;
            for (const f of orgState.files) if (f.groupId === id) f.groupId = null;
            orgState.sections = orgState.sections.filter(x => x.groupId !== id);
            orgState.groups = orgState.groups.filter(g => g.id !== id); orgState.revision++; saveOrgFixture();
            return true;
        },
        confirmGroup: async key => { if (setupFx) setupAnswer(key, 'confirm'); return true; },
        groupEditChoices: async () => orgFixture ? { revision: orgState.revision, canUndo: !!orgState.undo, canRedo: !!orgState.redo, groups: [...orgState.groups].sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity) || a.name.localeCompare(b.name)).map(g => ({ ...g })) } : { revision: 1, canUndo: organizationUndo !== null, groups: [] },
        editGroups: async edit => {
            if (setupFx && edit.action === 'remove') { for (const k of edit.keys || []) setupAnswer(k, 'remove'); return true; }
            if (!orgFixture) return true;
            if (edit.expectedRevision !== orgState.revision) throw new Error('Stale organization revision. Refresh and try again.');
            orgState.undo = orgSnap();
            orgState.redo = null;
            if (edit.action === 'details') {
                const g = orgState.groups.find(x => x.id === edit.keys[0]);
                if (!g) { const f = orgState.files.find(f => f.key === edit.keys[0]); if (f) f.title = edit.label; }
                else for (const k of edit.keys) {
                    const x = orgState.groups.find(y => y.id === k);
                    if (edit.label !== undefined) x.name = edit.label;
                    if (edit.color !== undefined) { if (edit.color) x.color = edit.color; else delete x.color; }
                    if (edit.hidden !== undefined) { if (edit.hidden) x.hidden = true; else delete x.hidden; }
                    if (edit.collage !== undefined) { if (edit.collage.length) x.collage = edit.collage; else delete x.collage; }
                    if (edit.members) edit.members.forEach((fk, i) => { const f = orgState.files.find(f => f.key === fk); if (f) f.order = i; });
                }
            }
            if (edit.action === 'ungroup') {
                for (const k of edit.keys) {
                    orgState.groups.filter(c => c.parentId === k).forEach(c => { c.parentId = null; delete c.sectionId; });
                    orgState.files.filter(f => f.groupId === k).forEach(f => { f.groupId = null; });
                    orgState.sections = orgState.sections.filter(x => x.groupId !== k);
                    orgState.groups = orgState.groups.filter(g => g.id !== k);
                }
            }
            if (edit.action === 'merge') {
                for (const k of edit.keys) { orgState.groups.filter(c => c.parentId === k).forEach(c => { c.parentId = edit.targetId; }); orgState.sections.filter(x => x.groupId === k).forEach(x => { x.groupId = edit.targetId; }); orgState.files.filter(f => f.groupId === k).forEach(f => { f.groupId = edit.targetId; }); orgState.groups = orgState.groups.filter(g => g.id !== k); }
                if (edit.label) orgState.groups.find(g => g.id === edit.targetId).name = edit.label;
            }
            if (edit.action === 'create') {
                const first = orgState.files.find(f => f.key === edit.keys?.[0]);
                const made = { id: 'mock-' + orgState.revision, name: edit.label, division: edit.division || first?.division, role: edit.role || 'set', parentId: edit.parentId || null };
                orgState.groups.push(made);
                for (const f of orgState.files) if (edit.keys?.includes(f.key)) f.groupId = made.id;
            }
            for (const key of edit.keys || []) {
                const g = orgState.groups.find(x => x.id === key);
                if (!g) {
                    const f = orgState.files.find(f => f.key === key);
                    if (f && ['move', 'remove'].includes(edit.action)) f.groupId = edit.action === 'remove' ? null : edit.targetId;
                    continue;
                }
                if (edit.action === 'rename') g.name = edit.label;
                else if (edit.action === 'move') { if (g.parentId !== edit.targetId) delete g.sectionId; g.parentId = edit.targetId; }
                else if (edit.action === 'remove') { g.parentId = null; delete g.sectionId; }
            }
            if (edit.action === 'move' && 'sectionId' in edit) {
                const peers = orgState.groups.filter(g => g.parentId === edit.targetId && !edit.keys.includes(g.id) && (g.sectionId || null) === edit.sectionId);
                let next = Math.max(-1, ...peers.map(g => g.order ?? -1)) + 1;
                for (const k of edit.keys) { const g = orgState.groups.find(x => x.id === k); if (g) { if (edit.sectionId) g.sectionId = edit.sectionId; else delete g.sectionId; g.order = next++; } }
            }
            if (edit.action === 'move' && edit.members) edit.members.forEach((fk, i) => { const f = orgState.files.find(f => f.key === fk); if (f) f.order = i; });
            if (edit.action === 'reorder' || edit.order) {
                const siblings = orgState.groups.filter(g => g.division === (edit.division || orgState.groups.find(g => g.id === edit.keys?.[0])?.division) && (g.parentId || null) === (edit.action === 'move' ? edit.targetId || null : edit.parentId || null));
                [...edit.order, ...siblings.map(g => g.id).filter(id => !edit.order.includes(id))].forEach((id, i) => { const g = orgState.groups.find(g => g.id === id); if (g) g.order = i; });
            }
            orgState.revision++; saveOrgFixture();
            return true;
        },
        editSections: async edit => {
            if (!orgFixture) return true;
            if (edit.expectedRevision !== orgState.revision) throw new Error('Stale organization revision. Refresh and try again.');
            const owner = orgState.groups.find(g => g.id === edit.groupId);
            if (!owner) throw new Error('Group changed. Refresh and try again.');
            const sec = orgState.sections.find(x => x.id === edit.sectionId && x.groupId === owner.id);
            const mine = orgState.sections.filter(x => x.groupId === owner.id);
            const members = [...orgState.groups.filter(g => g.parentId === owner.id), ...orgState.files.filter(f => f.groupId === owner.id)];
            const idOf = m => m.key || m.id;
            orgState.undo = orgSnap(); orgState.redo = null;
            if (edit.action === 'create') orgState.sections.push({ id: 'sec-' + orgState.revision, groupId: owner.id, label: edit.label, order: mine.length });
            else if (edit.action === 'rename' && sec) sec.label = edit.label;
            else if (edit.action === 'remove' && sec) {
                for (const m of members.filter(m => m.sectionId === sec.id)) { if (edit.destinationId) m.sectionId = edit.destinationId; else delete m.sectionId; }
                orgState.sections = orgState.sections.filter(x => x.id !== sec.id);
            } else if (edit.action === 'assign') for (const m of members.filter(m => edit.keys.includes(idOf(m)))) { if (edit.destinationId) m.sectionId = edit.destinationId; else delete m.sectionId; }
            else if (edit.action === 'reorderSections') edit.order.forEach((id, i) => { const x = mine.find(x => x.id === id); if (x) x.order = i; });
            else if (edit.action === 'reorderMembers') {
                const inSec = members.filter(m => (m.sectionId || null) === (edit.sectionId || null));
                [...edit.order, ...inSec.map(idOf).filter(k => !edit.order.includes(k))].forEach((k, i) => { const m = inSec.find(m => idOf(m) === k); if (m) m.order = i; });
            }
            orgState.revision++; saveOrgFixture();
            return true;
        },
        undoOrganizeRun: async () => true,
        startOver: async () => true,
        undoOrganization: async () => {
            if (orgFixture) { if (!orgState.undo) throw new Error('No organization undo available.'); orgState.redo = { groups: orgState.groups, files: orgState.files, sections: orgState.sections }; orgState.groups = orgState.undo.groups; orgState.files = orgState.undo.files; orgState.sections = orgState.undo.sections; orgState.undo = null; orgState.revision++; saveOrgFixture(); return true; }
            organizationReset = organizationUndo ?? organizationReset; organizationUndo = null; return true;
        },
        redoOrganization: async () => {
            if (!orgFixture || !orgState.redo) throw new Error('No organization redo available.');
            orgState.undo = { groups: orgState.groups, files: orgState.files, sections: orgState.sections }; orgState.groups = orgState.redo.groups; orgState.files = orgState.redo.files; orgState.sections = orgState.redo.sections; orgState.redo = null; orgState.revision++; saveOrgFixture(); return true;
        },
        setVideoKind: async () => true,
        setFranchise: async () => true,
        setFranchiseTag: async () => true,
        setSection: async () => true,
        renameSection: async () => true,
        removeSection: async () => true,
        setDivider: async () => true,
        groupNames: async () => ({ names: [{ id: 'group:jojo', division: 'video', name: "JoJo's Bizarre Adventure", artist: '', revision: 1 }, { id: 'group:bebop', division: 'video', name: 'Cowboy Bebop', artist: '', revision: 1 }], franchises: [{ id: 'group:danganronpa', division: 'music', name: 'Danganronpa', artist: '', revision: 1 }] }),
        onOrganizeProgress: fn => { organizeProgress = fn; },
        onAutoFiled: cb => { (window.__fire ||= {}).autoFiled = cb; }, // test hook: raises the Filed toast
        lookupAgain: async () => true,
        previewWave: async () => null,
        previewLevel: async () => null,
        previewStream: async () => { await wait(300); return null; },
        dropPreviewQueue: () => {},
        previewFile: async () => null,
        resolveLink: async (text, kind) => {
            await wait(600);
            if (/nothing/.test(text)) throw new Error('Nothing that can be downloaded was found at this link.');
            const yt = /youtu/.test(text);
            const items = fake(yt ? 'youtube' : 'link', kind, 'pasted', 1, 1).map(i => ({ ...i, fromLink: true, rightsUnknown: !yt, ...(yt ? {} : { site: 'Vimeo', ytdlp: true, hasVideo: true, preview: '' }) }));
            if (/list=/.test(text)) items.push({ ...items[0], key: 'youtube:playlist:PLx', playlist: { id: 'PLx', count: 12 }, title: 'Pasted playlist', id: 'PLx' });
            for (const it of items) all.set(it.key, it);
            return { items };
        },
        healthScan: async () => ({
            missing: [{ key: 'pexels:video:42', title: 'Blue sky clouds', file: 'Videos/pexels/sky.mp4' }],
            offline: [{ root: 'E:\\Footage', keys: ['a', 'b', 'c'] }],
            poolBroken: [{ path: 'D:\\Old\\beach.mp4', name: 'beach.mp4' }],
        }),
        dupScan: async () => {
            const copy = (key, source, quality, used = []) => ({ key, title: 'Beach at dusk', source, quality, bytes: 90e6, used, thumb: '' });
            const g1 = { id: 'x|y', kind: 'exact', copies: [copy('pexels:video:1', 'pexels', '1280x720'), copy('pixabay:video:2', 'pixabay', '1280x720', ['Media Pool'])] };
            const g2 = { id: 'p|q', kind: 'near', copies: [copy('pexels:video:3', 'pexels', '1920x1080'), copy('coverr:video:4', 'coverr', '1280x720')] };
            return { poolChecked: true, groups: [
                { ...g1, suggest: { keep: 'pixabay:video:2', remove: ['pexels:video:1'], reason: 'Same quality: keeps the oldest download.' } },
                { ...g2, suggest: { keep: null, remove: [], reason: 'Different quality: choose which to keep.' } },
            ] };
        },
        dupApply: async ({ remove = [] } = {}) => ({ removed: remove.length, bytes: remove.length * 90e6 }),
        healthFix: async ({ keys = [], paths = [] } = {}) => ({ done: keys.length || paths.length }),
        setCategory: async (key, category) => {
            const i = all.get(key);
            if (i) i.category = category;
            return { downloaded: library.has(key), moved: library.has(key) && !inProject.has(key), inUse: inProject.has(key) };
        },
        downloadPlaylist: async key => {
            for (let f = 0; f <= 1; f += 0.05) { progressFn({ key, fraction: f }); await wait(60); }
            progressFn({ key, fraction: 1, done: true });
            return { folder: 'C:\Users\you\Videos\Stock Library\Music\Ape Escape', total: 38, downloaded: 35, already: 2, failed: [{ title: 'Track 17', reason: 'This video is private or no longer available.' }] };
        },
        openPlaylist: async key => {
            if (orgFixture && key.startsWith('folders:group:')) {
                const g = orgState.groups.find(g => 'folders:group:' + g.id === key);
                if (!g) throw new Error('Group changed. Refresh.');
                const sections = orgState.sections.filter(x => x.groupId === g.id).sort((a, b) => a.order - b.order);
                const rank = id => (id ? sections.findIndex(x => x.id === id) : sections.length);
                const byOrder = (a, b) => (a.order ?? Infinity) - (b.order ?? Infinity);
                const kids = orgState.groups.filter(c => c.parentId === g.id).sort((a, b) => rank(a.sectionId) - rank(b.sectionId) || byOrder(a, b));
                const items = [...kids.map(fixtureGroupCard), ...orgState.files.filter(f => f.groupId === g.id).sort(byOrder)];
                items.forEach(i => all.set(i.key, i));
                return { title: g.name, group: fixtureGroupCard(g), items, sections: sections.map(x => ({ id: x.id, label: x.label })) };
            }
            if (key.startsWith('folders:')) return openFolderGroup(key);
            await wait(700);
            const pl = all.get(key);
            const items = fake('youtube', pl.kind === 'audio' ? (pl.category === 'music' ? 'music' : 'sfx') : 'video', pl.title, 1, Math.min(18, pl.playlist.count || 12))
                .map((i, n) => ({ ...i, key: `youtube:${pl.kind}:${pl.id}-${n}`, kind: pl.kind, title: `${pl.title} – track ${n + 1}`, inPlaylist: { key, name: pl.title } }));
            for (const it of items) all.set(it.key, it);
            return { title: pl.title, items };
        },
        openPlaylistFolder: async () => {},
        chooseSaveDir: async (g, reset) => { if (!['video', 'sfx', 'music', 'image', 'texture', 'gif'].includes(g)) throw new Error('Unknown download destination.'); settings.saveDirs = { ...settings.saveDirs, [g]: reset ? '' : 'E:\\Stock' }; return { ...settings }; },
        freesoundLogin: async () => ({ ...settings }),
        freesoundLogout: async () => ({ ...settings }),
        startDrag: key => console.log('startDrag', key),
        // AI tags: a small in-memory store; no models run here.
        aiStep: async () => (settings.aiTagging ? { idle: true, total: 41, done: 41 } : { off: true }),
        aiSave: async () => ({ shown: [] }), aiFail: async () => {}, aiRelease: async () => {},
        aiApprove: async () => true,
        aiProgress: async () => ({ total: 41, done: 41, engine: settings.aiEngine || 'local', error: '' }),
        aiRetagAll: async () => ({ total: 41, done: 0 }),
        log: () => {},
        rendererError: () => {},
        openLog: async () => {},
        restart: async () => {},
        openReport: async () => {},
        resolvePreview: async () => ({}),
        previewGroupEdit: async () => ({ confirmation: 'mock' }),
                        organizeStopHere: async () => false,
        organizeLog: async () => organizeRows,
        aiRetag: async key => mockTags.get(key) || [],
        tagAdd: async (key, name) => { const l = (mockTags.get(key) || []).filter(t => t.name !== name); l.unshift({ name, ai: false }); mockTags.set(key, l); return l; },
        tagRemove: async (key, name) => { const l = (mockTags.get(key) || []).filter(t => t.name !== name); mockTags.set(key, l); return l; },
        projectList: async () => [{ id: 'p2', name: 'Other film', count: 3 }],
        tagTidy: async apply => ({ removed: 83, merged: 4, rare: [], merges: [] }),
        tagList: async () => [{ name: 'Nature', count: 12, ai: true }, { name: 'Anime', count: 5, ai: true }, { name: 'Intro', count: 2, ai: false }],
        aiTest: async () => { await wait(400); return { ok: true, models: ['claude-haiku-5-5', 'claude-sonnet-5-5'] }; },
                        aiModelFile: async () => ({ status: 404, bytes: null }),
        onAiDownload: () => {},
        onProgress: fn => { progressFn = fn; },
        onYtdlpNotice: cb => { (window.__fire ||= {}).ytdlp = cb; }, // test hook: raises the bot notice
    };
})();
