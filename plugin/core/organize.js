// "Organize with AI": the AI is asked which of your series, clips, loose tracks and loose sounds belong
// together. It answers with NAMES only (a show, an album, a pack); the panel then shows them as one card.
// No file is ever moved, renamed or written (tests/ai_never_reorganizes.test.js): the answers are kept as
// settings (groupOverrides) and applied when the cards are built (core/foldergroups.js).

const { throwIfCancelled } = require('./cancel');
const { planEpisodes, seasonDirsOf, seasonLabel, showKey, splitDisc } = require('./foldergroups');

// File and folder PATHS go to the AI, and they can hold the user's name: C:\Users\Name\x -> ~\x
const stripProfile = s => String(s || '').replace(/^(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/]+/i, '~');
const WHAT_IS_SENT = 'Only file names and folder names (without your user name) go to your AI. Nothing is moved, renamed or uploaded.';

// Entries go to the AI numbered, so the answer can't name a file that isn't there.
// What makes a run slow is the ANSWER (output tokens), not the question: so files that sit together and read alike go
// as ONE line ("24 files like ...") and get one answer for all of them (see unitsOf). A line whose files turn out to
// be different things is answered "mixed" and only those files are asked one by one in a second round.
const BATCH = 40;
const CLIP_BATCH = 60; // video lines (series folders + groups of loose videos) per question
const MUSIC_BATCH = 100; // track / sound lines per question
const PARALLEL = 4; // questions in flight at once, all types together (the SDKs retry on a rate limit)
const SLOW = 240000; // a long answer from a slow or local model can take minutes: the client's usual 60 s is too short
const MAX_CHECKS = 20; // MusicBrainz allows one request a second: only this many albums are checked (guesses first)

function chunk(list, n = BATCH) {
    const out = [];
    for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
    return out;
}

// Entries that read the same to the AI (same name and folder) are sent once; `same` lists every file behind the one sent.
function dedupe(list, keyOf) {
    const seen = new Map();
    const out = [];
    for (const x of list) {
        const k = keyOf(x);
        if (seen.has(k)) seen.get(k).same.push(x);
        else { const u = { ...x, same: [x] }; seen.set(k, u); out.push(u); }
    }
    return out;
}
const count = list => list.reduce((n, u) => n + u.same.length, 0);

const clean = (s, max = 80) => String(s || '').replace(/["*`#]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

function parseObject(text) {
    const m = String(text || '').match(/\{[\s\S]*\}/);
    if (!m) return {};
    try { const o = JSON.parse(m[0]); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

const norm = s => String(s || '').toLowerCase().replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const lower = p => String(p).toLowerCase();
// Names the AI makes up for files it can't place ("Misc", "Unsorted videos", "No franchise"): read as no answer, so
// those files stay loose. Whole-name match: "The Others" or "Other World" are real titles.
const CATCH_ALL = /^(?:(?:misc|miscellaneous|other|others|various|unknown|unsorted|unorganized|unorganised|uncategorized|uncategorised|loose|leftovers?|random|assorted|unidentified)(?: (?:files|videos|clips|tracks|songs|music|sounds|sfx|audio|stuff|items))?|no (?:franchise|album|pack|show|series|group))$/;
const isCatchAll = name => CATCH_ALL.test(norm(name));
// A name from an answer, or '' for none (empty or a catch-all).
const named = (v, max = 80) => { const n = clean(v, max); return n && !isCatchAll(n) ? n : ''; };
// Fixed (never editable) so it holds when the user changed the rules.
const NO_CATCH_ALL = 'Never invent a catch-all group such as Misc, Other, Unsorted or Unknown: leave files you cannot place out of the answer.';
// Sound files that say they are a soundtrack go to the music flow (albums), not to sound packs.
const OST = /\b(ost|o\.s\.t|soundtrack|bgm|original score|main theme|theme song)\b/i;
const STOP = new Set(['the', 'a', 'an', 'of', 'and']);
const JUNK = /\b(?:\d{3,4}p|[xh]\.?26[45]|hevc|avc|aac|flac|opus|10 ?bit|web(?:-?dl|rip)?|bluray|blu-ray|bdrip|bd|hdtv|dvdrip|remux|dual[ -]audio|multi[ -]?subs?|subbed|dubbed|uncensored|final)\b/g;
// What a file name says apart from its number, release tags and extension: "[Subs] Jujutsu Kaisen - 05 (1080p).mkv" -> "jujutsu kaisen".
// Files in one folder with the same stem are the same thing (episodes of one show, one recording session...).
function stemOf(name) {
    const n = String(name || '').toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '')
        .replace(/\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g, ' ')
        .replace(JUNK, ' ')
        .replace(/\bs\d{1,2}\s?e\d{1,3}\b|\b\d{1,2}x\d{1,3}\b|\b(?:episode|ep|e|part|vol|season|s)\.?\s?\d+\b/g, ' ')
        .replace(/\d+/g, ' ');
    return norm(n).split(' ').filter(w => w && !STOP.has(w)).slice(0, 3).join(' ');
}
// Loose files -> lines for the AI: files with the same groupKey (folder and stem, folder and artist...) are ONE line;
// a file without a folder is only joined with identical entries (sameKey). Each unit: { ...first file, same: [files] }.
function unitsOf(list, groupKey, sameKey) {
    const map = new Map();
    const out = [];
    for (const x of list) {
        const k = x.folder ? `g|${groupKey(x)}` : `s|${sameKey(x)}`;
        let u = map.get(k);
        if (!u) { u = { ...x, same: [] }; map.set(k, u); out.push(u); }
        u.same.push(x);
    }
    return out;
}
// A few names of a unit, spread over it (first, middle, last...), so the AI sees what the line holds.
function spread(names, n) {
    const uniq = [...new Set(names)];
    if (uniq.length <= n) return uniq;
    return Array.from({ length: n }, (_, i) => uniq[Math.round(i * (uniq.length - 1) / (n - 1))]);
}
const quoted = list => list.map(s => `"${s}"`).join(', ');
// How a unit reads in the question: one file as its name, several as "12 files like ...".
function unitText(u, nameOf = x => x.name, n = 5, what = 'files') {
    const names = u.same ? u.same.map(nameOf) : [nameOf(u)];
    const uniq = [...new Set(names)];
    if (uniq.length <= 1) return `"${uniq[0] || nameOf(u)}"`;
    return `${names.length} ${what} like ${quoted(spread(uniq, n))}`;
}
// "mixed" answers: a list {"mixed":[3,"c4"]} or a line answered "mixed". -> set of 0-based indexes.
function mixedOf(answer, size, prefix = '') {
    const out = new Set();
    const add = k => { const i = Number(String(k).replace(prefix ? new RegExp(`^${prefix}`, 'i') : /^/, '')) - 1; if (Number.isInteger(i) && i >= 0 && i < size) out.add(i); };
    for (const k of Array.isArray(answer.mixed) ? answer.mixed : []) add(k);
    return out;
}
const isMixed = v => v === 'mixed' || (v && typeof v === 'object' && (v.mixed === true || v.kind === 'mixed' || v.album === 'mixed'));
const MIXED_NOTE = (key) => `A line with several files is a group of files that sit together in one folder: answer ONCE for the whole group. Only when its files clearly belong to different ${key}, list it under "mixed" instead; its files are then asked about one by one.`;

// The instructions the AI gets. Each type has editable RULES (general, for any library; the user can change them and reset
// them to these defaults in the dialog) plus a fixed part (the data and the answer format) that is never editable,
// so a changed rule can't break how the answer is read.
const DEFAULT_RULES = {
    videos: 'You organize a personal media library of TV shows, anime, films and loose video files. The goal: everything of one franchise ends up in ONE place.\n' +
        'The folder paths show how the owner sorted their files, so treat them as strong evidence: a folder named after a show (or holding its seasons or parts) marks everything inside as that show, and sub-folders such as "Openings", "Intros", "Outros", "OP/ED", "Extras", "Movies" or "OVA" hold the material of that show.\n' +
        '1) Series entries that belong to the same franchise (every season, part such as "Part 6", spin-off, OVA, movie, spelling or abbreviation) go together under the franchise\'s usual English title.\n' +
        '2) A loose video that belongs to a franchise gets that franchise\'s title and a kind: "episode" (a regular episode), "ova" (OVA / OAD / special / extra), "movie", or "clip" (trailer, scene, AMV or fan edit, often from YouTube). Openings, endings, intros and outros of a show are "clip" of that show. If you are not sure of the franchise or of the kind, use the kind "unsure" or leave the video out; never guess "clip".\n' +
        '3) A series entry that is one season of a franchise gets its season number in the official order and the season\'s own subtitle when it has one. Leave it out when you do not know the number or it is not a regular season (an OVA, a movie or a compilation).',
    tracks: 'You organize a personal music library. For each track whose album you know (including game, anime and film soundtracks), give the album title and the album artist. Leave out tracks you are not sure about.',
    sounds: 'You organize a personal library of sound effect files. Find the files that come from ONE real sound pack, sound library, game or product (the same source, not merely the same kind of sound) and give each pack a short name. Files that only share a theme, such as "Footsteps" or "UI clicks", are NOT a pack: list those as themes instead. Leave out everything else.',
    franchises: 'You organize a personal music library. Find the albums that belong to ONE franchise (the soundtracks of one game series, anime, show or film series) and give the franchise its usual English title. Only group albums that clearly belong together; leave out everything else. A franchise needs at least 3 albums. Also fix albums that are wrong, split over several folders or duplicated.',
};
const rulesOf = (rules, k) => (rules && String(rules[k] || '').trim().slice(0, 4000)) || DEFAULT_RULES[k];

function showsPrompt(sList, cList, known = [], rules = null) {
    return `${rulesOf(rules, 'videos')}

Series folders:
${sList || '(none)'}

Loose videos:
${cList || '(none)'}

` +
        (known.length ? `Franchise names already used for earlier videos (reuse them exactly when it is the same franchise): ${known.map(n => `"${n}"`).join(', ')}.

` : '') +
        'People write franchise names in many ways: abbreviations ("JJBA", "JoJo" for "JoJo\'s Bizarre Adventure"), romaji or translated titles, with or without subtitles, years, release-group tags or punctuation. Series folders and videos with different spellings of the same franchise go together; check EVERY series folder against the other names before you leave it out. For each franchise also list the "aliases" it appears under in the list (abbreviations and alternative titles). ' +
        'For each show also give "franchise": true when it is a known media franchise (anime, game, film or TV series), false for a personal or channel collection, and for a franchise a short "tag" in capitals ("JOJO", "FF7"). ' +
        '"series" holds ONLY numbers from the Series folders list; every loose video line (c1, c2...) is answered in "clips", also a line that holds a whole folder of episodes (then its kind is "episode"). ' +
        'Kinds: "episode" is a normal numbered episode (a number in the name, S01E05, "Episode 5", or it sits in a season folder); "clip" is ONLY a trailer, opening/ending, scene, AMV or fan edit that says so; a plain numbered file is an episode, never a clip. For a group of loose videos give the kind most of them are; a file whose own name says OVA, movie or opening is sorted by its name. ' +
        `${MIXED_NOTE('franchises')} ` +
        'Answer with a JSON object only, no explanation: {"shows":[{"name":"Franchise title","aliases":["JJBA"],"franchise":true,"tag":"JOJO","series":[1,2],"seasons":{"2":{"number":2,"title":"Subtitle"}}}],"clips":{"c1":{"show":"Franchise title","kind":"ova"}},"mixed":["c7"]}. Add "sure":false to a video only when you are guessing the franchise. A franchise with only one series entry can be left out of "shows", unless that entry is a numbered season of a longer franchise (then list it, so it gets its season). ' +
        '"seasons" is keyed by the series entry\'s number: {"3":{"number":5,"title":"Stone Ocean"}} and is ONLY for entries of the Series folders list. ' +
        'For a loose line of kind "episode" also give the season it belongs to when you know it: {"c12":{"show":"Franchise title","kind":"episode","season":3,"seasonTitle":"Diamond is Unbreakable"}}. ' +
        `${NO_CATCH_ALL} ` +
        'Answer on ONE line, compact JSON, no pretty-printing.';
}

// series: [{ title, count }]; clips: [{ name, folder, same? }] (a unit: several files as one line); known: franchise names an earlier batch already used.
// -> { shows: [{ name, members: [series index] }], clips: { clip index: show name }, kinds: { clip index: kind }, unsure: count, mixed: [clip index] }
// A video with no clear kind is left out (it stays where it is), never guessed to be a clip.
async function askShows(client, series, clips, known = [], rules = null) {
    const sList = series.map((s, i) => `${i + 1}. "${s.title}" (${s.count} videos${s.folder ? `, folder: ${stripProfile(s.folder)}` : ''})`).join('\n');
    const cList = clips.map((c, i) => `c${i + 1}. ${unitText(c)}${c.folder ? ` (folder: ${stripProfile(c.folder)})` : ''}`).join('\n');
    const text = showsPrompt(sList, cList, known, rules);
    const answer = parseObject(await client.ask(text, null, Math.max(1500, 800 + clips.length * 30 + series.length * 30), { effort: 'low' }));
    const shows = [];
    const asClip = {}; // loose-video lines the AI put under a show's "series" ("c12"): a folder of episodes it took for a season
    let unsure = 0;
    for (const s of Array.isArray(answer.shows) ? answer.shows : []) {
        const name = named(s.name);
        for (const n of Array.isArray(s.series) ? s.series : []) {
            const k = String(n).trim().toLowerCase();
            const c = /^c\d+$/.test(k) && clips[Number(k.slice(1)) - 1];
            if (name && c) asClip[k] = { show: name, kind: kindFromName(c.name, c.folder) || 'episode' };
            else if (c && clean(s.name)) unsure += 1; // a catch-all "show": that line stays loose
        }
        const members = (Array.isArray(s.series) ? s.series : []).filter(n => !/^c/i.test(String(n).trim())).map(n => Number(n) - 1).filter(i => Number.isInteger(i) && i >= 0 && i < series.length);
        const seasons = {};
        for (const [k, v] of Object.entries(s.seasons && typeof s.seasons === 'object' ? s.seasons : {})) {
            const i = Number(k) - 1, n = Number(v && v.number);
            if (members.includes(i) && Number.isInteger(n) && n >= 1 && n <= 99) seasons[i] = { n, title: clean(v.title, 80) };
        }
        const aliases = (Array.isArray(s.aliases) ? s.aliases : []).map(a => clean(a)).filter(Boolean).slice(0, 12);
        if (name && members.length) shows.push({ name, aliases, members: [...new Set(members)], seasons, franchise: typeof s.franchise === 'boolean' ? s.franchise : null, tag: clean(s.tag, 24) });
    }
    const out = {};
    const kinds = {};
    const guess = {};
    const seasons = {}; // clip index -> { n, title }: the season the AI gave an episode line
    const mixed = mixedOf(answer, clips.length, 'c');
    const answered = { ...asClip, ...(answer.clips && typeof answer.clips === 'object' ? answer.clips : {}) };
    for (const [k, v] of Object.entries(answered)) {
        const i = Number(String(k).replace(/^c/i, '')) - 1;
        if (!Number.isInteger(i) || i < 0 || i >= clips.length) continue;
        if (isMixed(v)) { mixed.add(i); continue; }
        const raw = v && typeof v === 'object' ? v.show : v;
        const name = named(raw);
        if (!name) { if (clean(raw)) unsure += 1; continue; }
        const kind = v && typeof v === 'object' ? String(v.kind || '').toLowerCase() : '';
        if (!['episode', 'ova', 'movie', 'special', 'clip'].includes(kind)) { unsure += 1; continue; } // unsure or no kind: stays ungrouped
        out[i] = name;
        // The AI calls plain numbered files "clip" too often: a name that reads like an episode wins over that.
        const hint = kind === 'clip' ? kindFromName(clips[i].name, clips[i].folder) : '';
        kinds[i] = hint && hint !== 'clip' ? hint : kind;
        if (v && typeof v === 'object' && v.sure === false) guess[i] = true;
        const sn = v && typeof v === 'object' ? Number(v.season) : NaN;
        if (kinds[i] === 'episode' && Number.isInteger(sn) && sn >= 1 && sn <= 99) seasons[i] = { n: sn, title: clean(v.seasonTitle, 80) };
    }
    // A line that holds only one file can't be mixed.
    const many = [...mixed].filter(i => clips[i].same && clips[i].same.length > 1 && !(i in out));
    return many.length ? { shows, clips: out, kinds, guess, seasons, unsure, mixed: many } : { shows, clips: out, kinds, guess, seasons, unsure };
}

function albumsPrompt(list, rules = null) {
    return `${rulesOf(rules, 'tracks')}\n\nTracks (a track may already carry an album tag, which can be wrong):\n${list}\n\n` +
        `${MIXED_NOTE('albums')}\n${NO_CATCH_ALL}\n` +
        'Answer with a JSON object only, no explanation, like {"1":{"album":"Album title","artist":"Artist"},"mixed":[4]}. Add "sure":false only when you are guessing. When an album has several discs, give the album title without the disc and add "disc":2 (the disc number).';
}

// tracks: [{ name, artist, title, folder, same? }] -> { index: { album, artist } } (+ non-enumerable `mixed`). The album a
// track is really on (game and anime soundtracks too), judged from everything known about it, not from the file name alone.
// A unit (the tracks of one folder and artist) lists every title, so the AI can tell one album from a mix.
async function askAlbums(client, tracks, rules = null) {
    const title = t => t.title || t.name;
    const tagOf = t => { const a = [...new Set((t.same || [t]).map(x => x.album).filter(Boolean))]; return a.length ? ` [album tag: ${a.slice(0, 3).join(' / ')}]` : ''; };
    const line = t => {
        const n = t.same ? t.same.length : 1;
        if (n <= 1) return `"${title(t)}"${t.artist ? ` by ${t.artist}` : ''}${t.name && t.title && t.name !== t.title ? ` (file: ${t.name})` : ''}${tagOf(t)}`;
        const titles = [...new Set(t.same.map(title))];
        return `${n} tracks${t.artist ? ` by ${t.artist}` : ''}: ${quoted(titles.slice(0, 30))}${titles.length > 30 ? ` and ${titles.length - 30} more` : ''}${tagOf(t)}`;
    };
    const list = tracks.map((t, i) => `${i + 1}. ${line(t)}${t.folder ? ` (folder: ${stripProfile(t.folder)})` : ''}`).join('\n');
    const text = albumsPrompt(list, rules);
    const answer = parseObject(await client.ask(text, null, Math.max(1500, 300 + tracks.length * 40)));
    const out = {};
    const mixed = mixedOf(answer, tracks.length);
    for (const [k, v] of Object.entries(answer)) {
        const i = Number(k) - 1;
        if (!Number.isInteger(i) || i < 0 || i >= tracks.length) continue;
        if (isMixed(v)) { mixed.add(i); continue; }
        const album = v && named(v.album, 120);
        const disc = Number(v && v.disc);
        if (album) out[i] = { album, artist: clean(v.artist, 120), guess: v.sure === false, ...(Number.isInteger(disc) && disc >= 1 && disc <= 99 ? { disc } : {}) };
    }
    const many = [...mixed].filter(i => tracks[i].same && tracks[i].same.length > 1 && !(i in out));
    if (many.length) Object.defineProperty(out, 'mixed', { value: many, enumerable: false });
    return out;
}

function packsPrompt(list, rules = null) {
    return `${rulesOf(rules, 'sounds')}\n\nSound files:\n${list}\n\n` +
        `${MIXED_NOTE('packs or themes')}\n${NO_CATCH_ALL}\n` +
        'Soundtrack, OST, BGM and theme music of games, anime and films is music, not a sound effect: list it under "music" with its album.\n' +
        'Answer with a JSON object only, no explanation: {"packs":{"1":"Sci-fi UI Kit","2":"Sci-fi UI Kit"},"themes":{"3":"Footsteps","4":"Footsteps"},"music":{"6":{"album":"Hollow Knight OST","artist":"Christopher Larkin"}},"mixed":[5]}.';
}

// sounds: [{ name, folder, same? }] -> { index: pack name }. Only REAL packs (one sound library, game or product).
// A theme such as "Footsteps" is a tag, not a pack: it comes back as the non-enumerable `themes` (name -> file count) and
// `themeFiles` (name -> indexes); lines answered "mixed" as the non-enumerable `mixed`.
async function askPacks(client, sounds, rules = null) {
    const list = sounds.map((s, i) => `${i + 1}. ${unitText(s, x => x.name, 8)}${s.folder ? ` (folder: ${stripProfile(s.folder)})` : ''}`).join('\n');
    const text = packsPrompt(list, rules);
    const answer = parseObject(await client.ask(text, null, Math.max(1500, 300 + sounds.length * 20)));
    const flat = !answer.packs && !answer.themes; // a plain {"1":"name"} answer is read as packs
    const mixed = mixedOf(answer, sounds.length);
    const read = obj => {
        const out = {};
        for (const [k, v] of Object.entries(obj && typeof obj === 'object' ? obj : {})) {
            const i = Number(k) - 1;
            if (!Number.isInteger(i) || i < 0 || i >= sounds.length) continue;
            if (isMixed(v)) { mixed.add(i); continue; }
            const name = named(v);
            if (name) out[i] = name;
        }
        return out;
    };
    // Soundtrack files the AI recognised as music: { index: { album, artist } }; they never go to a pack.
    const music = {};
    for (const [k, v] of Object.entries(answer.music && typeof answer.music === 'object' ? answer.music : {})) {
        const i = Number(k) - 1;
        const album = Number.isInteger(i) && i >= 0 && i < sounds.length && v && named(v.album, 120);
        if (album) music[i] = { album, artist: clean(v.artist, 120) };
    }
    const out = read(flat ? answer : answer.packs);
    for (const i of Object.keys(music)) delete out[i];
    const themes = {};
    const themeFiles = {};
    for (const [i, name] of Object.entries(read(answer.themes))) {
        if (i in out || i in music) continue; // a pack (or music) wins over a theme
        themes[name] = (themes[name] || 0) + (sounds[i].same ? sounds[i].same.length : 1);
        (themeFiles[name] = themeFiles[name] || []).push(Number(i));
    }
    const many = [...mixed].filter(i => sounds[i].same && sounds[i].same.length > 1 && !(i in out));
    Object.defineProperty(out, 'themes', { value: themes, enumerable: false });
    Object.defineProperty(out, 'themeFiles', { value: themeFiles, enumerable: false });
    Object.defineProperty(out, 'music', { value: music, enumerable: false });
    if (many.length) Object.defineProperty(out, 'mixed', { value: many, enumerable: false });
    return out;
}

function albumSetPrompt(list, rules = null, known = [], existing = [], hint = []) {
    return `${rulesOf(rules, 'franchises')}\n\nAlbums:\n${list}\n\n${NO_CATCH_ALL}\n` +
        (known.length ? `Video franchises already in the library: ${known.map(n => `"${n}"`).join(', ')}. When albums are the soundtrack of one of these, use that name exactly; then one album is enough.\n` : '') +
        (existing.length ? `Music franchises that already exist in the library: ${existing.map(n => `"${n}"`).join(', ')}. To add an album to one of these use its name exactly; then one album is enough. Albums marked [franchise: X] are already in X.\n` : '') +
        (hint.length ? `Franchise names already used for earlier albums (reuse them exactly): ${hint.map(n => `"${n}"`).join(', ')}.\n` : '') +
        'Answer with a JSON object only, no explanation: {"albums":{"4":{"title":"Right title","artist":"Right artist"},"7":{"same":4,"disc":2},"9":"mixed"},"franchises":[{"name":"Franchise title","tag":"SHORT","albums":[1,2,3],"sections":[{"name":"Show","albums":[1,2]},{"name":"Games","albums":[3]}]}]}. ' +
        'Only when a franchise has 4 or more albums of clearly different kinds (the show, the games, the films): add "sections", 2 to 6 short section names, each with the album numbers in it. Otherwise leave "sections" out. ' +
        'In "albums" list ONLY albums that need fixing: give the right "title" and/or "artist"; or "same":N when it is the same album as line N (split over folders, a duplicate, another disc: add "disc":2); or "mixed" when its tracks are really several albums. Leave good albums out, and never touch lines marked (set by you). The "tag" of a franchise is a short name in capitals ("JOJO"), optional.';
}

const ALBUM_BATCH = 150; // album lines per question
const sameTop = (a, b) => !a.top || !b.top || lower(a.top) === lower(b.top);
const albumLine = (a, i) => {
    const n = a.tracks ? a.tracks.length : (a.paths || []).length;
    const eg = (a.samples || []).slice(0, 3);
    return `${i + 1}. "${a.title}"${a.artist ? ` by ${a.artist}` : ''}${n ? ` - ${n} tracks` : ''}${a.folder ? ` (folder: ${stripProfile(a.folder)})` : ''}${a.franchise ? ` [franchise: ${a.franchise}${a.section ? ` · section: ${a.section}` : ''}]` : ''}${a.mine ? ' (set by you)' : ''}${eg.length ? ` e.g. ${quoted(eg)}` : ''}`;
};

// albums: [{ title, artist, top?, folder?, franchise?, mine?, samples?, tracks? }] ->
// { regroups: [{ members: [album index], title, artist, discs }], mixed: [album index], franchises: [{ name, members, tag, linked, existing }] }.
// Only the grouping can change, never a file tag: an album can be renamed, merged with another album of the same top folder
// (union-find, so chains work), declared "mixed" (its tracks are asked one by one) or filed in a franchise (new or existing).
async function askAlbumSet(client, albums, rules = null, known = [], existing = [], hint = []) {
    const text = albumSetPrompt(albums.map(albumLine).join('\n'), rules, known, existing, hint);
    const knownKeys = new Set(known.map(k => norm(k)));
    const existingKeys = new Set(existing.map(k => norm(k)));
    const answer = parseObject(await client.ask(text, null, Math.max(1500, 300 + albums.length * 20)));
    const n = albums.length;
    const idx = k => { const i = Number(k) - 1; return Number.isInteger(i) && i >= 0 && i < n ? i : -1; };
    const parent = albums.map((_, i) => i);
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const renames = {};
    const discs = {};
    const mixed = [];
    const ans = answer.albums && typeof answer.albums === 'object' && !Array.isArray(answer.albums) ? answer.albums : {};
    for (const [k, v] of Object.entries(ans)) {
        const i = idx(k);
        if (i < 0 || albums[i].mine) continue; // a hand answer is never changed
        if (isMixed(v)) { mixed.push(i); continue; }
        if (!v || typeof v !== 'object') continue;
        const j = v.same != null ? idx(v.same) : -1;
        if (j >= 0 && j !== i && sameTop(albums[i], albums[j])) {
            const ri = find(i), rj = find(j);
            if (ri !== rj) parent[ri] = rj;
            const d = Number(v.disc);
            if (Number.isInteger(d) && d >= 1 && d <= 99) discs[i] = d;
            continue;
        }
        const title = named(v.title, 120) || albums[i].title;
        const artist = clean(v.artist, 120) || albums[i].artist || '';
        if (norm(title) === norm(albums[i].title) && norm(artist) === norm(albums[i].artist || '')) continue; // an echo is no change
        renames[i] = { title, artist };
    }
    const sets = new Map();
    for (let i = 0; i < n; i++) { const r = find(i); (sets.get(r) || sets.set(r, []).get(r)).push(i); }
    const regroups = [];
    for (const [root, all] of sets) {
        const members = all.filter(i => !albums[i].mine);
        const to = renames[root] || { title: albums[root].title, artist: albums[root].artist || '' };
        if (!members.length || (all.length === 1 && !renames[root])) continue;
        regroups.push({ members, title: to.title, artist: to.artist, discs: Object.fromEntries(members.filter(i => discs[i]).map(i => [i, discs[i]])) });
    }
    const franchises = [];
    for (const f of Array.isArray(answer.franchises) ? answer.franchises : []) {
        const name = named(f.name);
        const key = norm(name);
        const listed = (Array.isArray(f.albums) ? f.albums : []).map(idx).filter(i => i >= 0);
        // Sections: first section wins for an album listed twice; an album listed only in a section joins the franchise.
        const sectionOf = {};
        const order = [];
        for (const sec of Array.isArray(f.sections) ? f.sections : []) {
            const sn = sec && named(sec.name, 40);
            if (!sn || order.some(o => norm(o) === norm(sn))) continue;
            const got = (Array.isArray(sec.albums) ? sec.albums : []).map(idx).filter(i => i >= 0 && !(i in sectionOf));
            if (!got.length) continue;
            for (const i of got) sectionOf[i] = sn;
            order.push(sn);
        }
        if (order.length < 2) { for (const i of Object.keys(sectionOf)) delete sectionOf[i]; order.length = 0; }
        const inSame = i => albums[i].franchise && norm(albums[i].franchise) === key;
        // An album already in this franchise stays in the proposal only when its section changes.
        const members = [...new Set([...listed, ...Object.keys(sectionOf).map(Number)])]
            .filter(i => !inSame(i) || (i in sectionOf && norm(sectionOf[i]) !== norm(albums[i].section || '')));
        if (name && members.length) franchises.push({ name, members, tag: clean(f.tag, 24), linked: knownKeys.has(key), existing: existingKeys.has(key), sections: order, sectionOf });
    }
    return { regroups, mixed, franchises };
}

// Older callers: just the franchise part. -> [{ name, members, tag, linked }]
async function askFranchises(client, albums, rules = null, known = []) {
    return (await askAlbumSet(client, albums, rules, known)).franchises;
}

// What Organize sends, with a placeholder where the file names go: shown before it starts.
function organizeInfo() {
    return { sent: WHAT_IS_SENT, rules: { ...DEFAULT_RULES } };
}

const KIND_LABEL = { episode: 'Episodes', ova: 'OVAs and specials', special: 'OVAs and specials', movie: 'Movies', clip: 'Clips' };
// A group needs at least this many files: one or two are not worth a group or a tag.
const MIN_GROUP = 3;
// What a loose video's own name (and folder) says about its kind. Returns 'episode' | 'ova' | 'movie' | 'clip' | '' (no idea).
// A video is only a "clip" when it SAYS so (trailer, opening, AMV...); an unremarkable name is never guessed to be one.
function kindFromName(name, folder = '') {
    const n = String(name || '').toLowerCase().replace(/\.[a-z0-9]{2,4}$/, '');
    const f = String(folder || '').toLowerCase();
    if (/\b(ova|oad|oav|special|specials|extra|extras)\b/.test(n)) return 'ova';
    if (/\bmovie\b|\bfilm\b/.test(n)) return 'movie';
    if (/\b(trailer|teaser|amv|pv|opening|ending|creditless|nced|ncop|clip|scene|edit|mv|promo|op\d*|ed\d*)\b/.test(n)) return 'clip';
    if (/\bs\d{1,2}\s?e\d{1,3}\b|\b\d{1,2}x\d{1,3}\b|\bepisodes?\b|\bep\.?\s?\d+\b|\be\d{2,3}\b|\s-\s\d{1,3}(v\d)?(\b|\s|$|\[)|\[\d{1,3}(v\d)?\]|(?:^|\s)#\d{1,3}\b/.test(n)) return 'episode';
    if (/\b(season|seasons|episodes|part \d+|s\d{1,2})\b/.test(f)) return 'episode'; // lives in a season / episodes folder
    return '';
}
// Other ways to write a franchise name: what the AI listed plus an initials form ("JoJo's Bizarre Adventure" -> "jba").
function aliasKeys(name, aliases = []) {
    const out = new Set([norm(name), ...aliases.map(norm)].filter(k => k.length >= 4));
    const words = norm(name).split(' ').filter(w => w && !['the', 'of', 'a', 'an', 'no', 'wa', 'to'].includes(w));
    if (words.length >= 4) out.add(words.map(w => w[0]).join('')); // only long enough initials: 3 letters match too much
    return [...out].filter(k => k.length >= 4);
}
const sample = (list, n = 6) => ({ items: list.slice(0, n), more: Math.max(0, list.length - n) });
// Up to PARALLEL questions in flight at once (the client wrapper enforces the shared cap); answers come back in item order.
async function pool(items, fn) {
    const out = new Array(items.length);
    let next = 0;
    const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); } };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
    return out;
}
// A proposal keeps structured lists of what it holds; everything shown (lines, counts, tree, why) is derived by finish().
//   show: series [{ title, count, keys, season?, by }] and clips [{ path, name, kind, season?, top?, by, guess? }]
//   album: tracks [{ path, artist, name, by, guess? }] · pack: sounds [path] + soundNames { path: name } · franchise: albumList [{ title, paths }]
// by: 'ai' (the AI's answer), 'name' (joined by the franchise name), 'folder' (joined by its folder).
const LISTS = ['series', 'clips', 'tracks', 'sounds', 'albumList'];
function blank(id, type, init = {}) {
    return { id, type, ...init, series: [], clips: [], tracks: [], sounds: [], soundNames: {}, albumList: [], sections: [], shows: [], seasons: [], paths: [], members: [], lines: {}, albums: 0, guesses: 0, videos: 0, count: 0 };
}
// One proposal takes over another (same franchise under two names): every list moves across.
function absorb(into, from) {
    for (const k of LISTS) into[k].push(...from[k]);
    if (into.franchise == null && from.franchise != null) into.franchise = from.franchise;
    if (!into.tag && from.tag) into.tag = from.tag;
    if (from.regroup) into.regroup = true;
    if (from.existing) into.existing = true;
    for (const n of from.sections || []) if (!(into.sections || []).some(o => norm(o) === norm(n))) (into.sections = into.sections || []).push(n);
    if (from.from) into.from = [...(into.from || []), ...from.from];
    Object.assign(into.soundNames, from.soundNames);
}
const videosOf = p => p.series.reduce((n, s) => n + (s.count || 1), 0) + p.clips.length;
const sizeOf = p => LISTS.reduce((n, k) => n + p[k].length, 0);
const baseName = x => String(x).split(/[\\/]/).pop();
// Rebuilds what a proposal shows from its lists: members, lines, count, items/more, tree and why.
function finish(p, input = {}) {
    const lines = {};
    const members = [];
    const why = { ai: 0, name: 0, folder: 0 };
    const line = (label, text, member = text) => { (lines[label] = lines[label] || []).push(text); members.push(member); };
    const by = x => { why[x.by || 'ai'] = (why[x.by || 'ai'] || 0) + 1; };
    if (p.type === 'show') {
        why.kinds = { episode: 0, ova: 0, movie: 0, clip: 0 };
        p.shows = p.series.flatMap(s => s.keys);
        p.seasons = p.series.flatMap(s => (s.season ? s.keys.map(key => ({ key, n: s.season.n, title: s.season.title })) : []));
        for (const s of p.series) { line('Seasons and series folders', `${s.title} (${s.count} videos)${s.season ? ` → Season ${s.season.n}${s.season.title ? `: ${s.season.title}` : ''}` : ''}`); by(s); }
        for (const c of p.clips) {
            const k = c.kind === 'special' ? 'ova' : c.kind;
            line(KIND_LABEL[c.kind] || 'Clips', c.name, `${c.name} (${c.kind})`);
            by(c);
            why.kinds[k] = (why.kinds[k] || 0) + 1;
        }
        p.videos = videosOf(p);
        p.count = p.shows.length + p.clips.length;
    } else if (p.type === 'album') {
        const discs = new Set(p.tracks.map(t => t.disc || 0));
        const sorted = discs.size > 1 ? [...p.tracks].sort((a, b) => (a.disc || 0) - (b.disc || 0)) : p.tracks;
        for (const t of sorted) { line(discs.size > 1 && t.disc ? `Disc ${t.disc}` : 'Tracks', t.name); by(t); }
        p.count = p.tracks.length;
        const was = [...new Set(p.from || [])].filter(t => norm(t) !== norm(p.name));
        if (p.regroup && was.length) lines.Was = was; // what these tracks were grouped as (not counted as members)
    } else if (p.type === 'pack') {
        for (const x of p.sounds) { line('Sounds', p.soundNames[x] || baseName(x)); why.ai += 1; }
        p.count = p.sounds.length;
    } else {
        p.paths = p.albumList.flatMap(a => a.paths);
        p.albums = p.albumList.length;
        for (const a of p.albumList) { line(a.section || 'Albums', a.title); why.ai += 1; }
        p.count = p.albums;
    }
    p.guesses = p.clips.filter(c => c.guess).length + p.tracks.filter(t => t.guess).length;
    Object.assign(p, { members, lines, why }, sample(members));
    p.tree = treeOf(p, input);
    return p;
}

// The user's own instructions go under every question (they win over the rules).
function withNotes(text, notes = '') {
    const extra = String(notes || '').trim().slice(0, 2000);
    return extra ? `${text}

The user's own instructions (they win over the rules above): ${extra}` : text;
}

// Asks the AI and returns what it WOULD do, changing nothing:
// { proposals: [{ id, type: 'show'|'album'|'pack'|'franchise', name, artist, items, more, count, shows, clips, tracks, sounds }], unsure, themes }
// A proposal keeps the references it needs (series keys, file paths) so applyProposal can write it later under any name.
// Speed: loose files go as units (a folder's episodes, a folder's sounds, one artist's tracks in a folder: one line, one
// answer), every type runs at the same time (PARALLEL questions in total) and the MusicBrainz check runs while videos are
// still being asked. Correctness: lines are sorted by name so one franchise's folders land in the same question, later
// questions are told the names found so far, and names that are spellings or aliases of each other are merged at the end.
// input: the result of organizeInput; scope: 'all' | 'video' | 'music'. onProgress({ step, steps, label }); signal: AbortSignal.
// checkAlbum(album, artist) (optional) -> true / false / null: does the album exist (MusicBrainz)? false marks the proposal "check this".
async function planOrganize(client, input, { scope = 'all', onProgress = () => {}, signal = null, batch = BATCH, maxBatches = Infinity, checkAlbum = null, asked = null, reask = null, notes = '', rules = null } = {}) {
    const inner = client;
    let active = 0;
    const waiting = [];
    // At most PARALLEL questions in flight in total, whatever mix of videos, music and sounds is running.
    client = { ask: async (t, img, n, o) => {
        if (active >= PARALLEL) await new Promise(res => waiting.push(res));
        active += 1;
        try {
            return await inner.ask(withNotes(t, notes), img, n, { ...o, timeout: SLOW });
        } finally { active -= 1; const w = waiting.shift(); if (w) w(); }
    } };
    const video = scope !== 'music';
    const music = scope !== 'video';
    const own = batch !== BATCH; // a caller that sets its own batch size keeps it for every type
    const vBatch = own ? batch : CLIP_BATCH;
    const mBatch = own ? batch : MUSIC_BATCH;
    // Files the AI already answered about (even by leaving them out) are not sent again, unless `reask` names them.
    const fresh = f => !asked || !asked.has(lower(f.path)) || !!(reask && reask.has(lower(f.path)));
    const askedNow = new Set(); // lower-case paths this run sent to the AI: kept so the next run asks only about new files
    const sentBy = { clip: new Set(), track: new Set(), sound: new Set() }; // per type, for the "very large group" check
    const sent = type => u => u.same.forEach(f => { askedNow.add(lower(f.path)); sentBy[type].add(lower(f.path)); });
    // Loose files left out because they were asked before (shown when a run has nothing new to ask).
    const alreadyAsked = (video ? input.clips.filter(f => !fresh(f)).length : 0)
        + (music ? input.tracks.filter(t => !fresh(t)).length + input.sounds.filter(f => !fresh(f)).length : 0);

    // Videos: series folders and units of loose videos (same folder, same stem) in ONE list, sorted by name, so the
    // folders and loose videos of one franchise sit in the same question.
    const series = video ? input.series.slice(0, 600) : [];
    const uClips = video ? unitsOf(input.clips.filter(fresh), c => `${norm(c.folder)}|${stemOf(c.name)}`, c => norm(`${c.name}|${c.folder}`)) : [];
    const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
    const lines = [
        ...(series.length >= 2 ? series.map((s, i) => ({ stem: stemOf(s.title), folder: norm(s.folder), i, s })) : []),
        ...uClips.map((c, i) => ({ stem: stemOf(c.name), folder: norm(c.folder), i, c })),
    ].sort((a, b) => cmp(a.stem, b.stem) || cmp(a.folder, b.folder) || (a.s ? 0 : 1) - (b.s ? 0 : 1) || a.i - b.i);
    const allRounds = chunk(lines, vBatch).map(b => ({ list: b.filter(x => x.s).map(x => x.s), clips: b.filter(x => x.c).map(x => x.c) }));
    const rounds = allRounds.slice(0, maxBatches);
    // Tracks: the tracks without an album in one folder by one artist are one line. Sounds: one folder is one line.
    // Sounds whose name or folder says soundtrack / OST / BGM are asked as tracks (albums), never as a sound pack.
    const isOst = s => OST.test(`${s.name} ${s.folder || ''}`);
    const ostSounds = music ? input.sounds.filter(s => fresh(s) && isOst(s)).map(s => ({ ...s, title: s.name, artist: '', hasAlbum: false })) : [];
    const uTracks = music ? unitsOf([...input.tracks.filter(fresh), ...ostSounds], t => `${norm(t.folder)}|${norm(t.artist)}`, t => norm(`${t.title || t.name}|${t.artist}|${t.folder}`)) : [];
    const uSounds = music ? unitsOf(input.sounds.filter(s => fresh(s) && !isOst(s)), s => norm(s.folder), s => norm(`${s.name}|${s.folder}`)) : [];
    const allTracks = chunk(uTracks, mBatch);
    const allSounds = chunk(uSounds, mBatch);
    const trackBatches = allTracks.slice(0, maxBatches);
    const soundBatches = allSounds.slice(0, maxBatches);
    // Files that were not asked about this run (only when a caller sets maxBatches; by default every file is asked about, and Cancel stops a long run).
    const skipped = allRounds.slice(maxBatches).reduce((n, r) => n + count(r.clips), 0)
        + allTracks.slice(maxBatches).reduce((n, b) => n + count(b), 0) + allSounds.slice(maxBatches).reduce((n, b) => n + count(b), 0);
    // Albums (also those in a franchise already) are asked at album level, 150 lines per question, up to 600.
    const albumList = music ? (input.albums || []).slice().sort((a, b) => norm(a.title).localeCompare(norm(b.title))).slice(0, 600) : [];
    const knownVideo = series.map(s => s.title);
    const knownMusic = input.franchises || [];
    const albumBatches = albumList.length >= (knownVideo.length || knownMusic.length ? 1 : 2) ? chunk(albumList, ALBUM_BATCH) : [];
    let steps = rounds.length + trackBatches.length + soundBatches.length + albumBatches.length;
    let step = 0;
    let failed = null;
    const tick = label => { if (failed) throw failed; throwIfCancelled(signal); onProgress({ step, steps, label }); step += 1; };
    // Files of lines answered "mixed", as single lines for a second round.
    const split = units => units.flatMap(u => u.same.map(f => ({ ...f, same: [f] })));

    const byId = new Map();
    const get = (type, key, init) => { const id = `${type}:${key}`; if (!byId.has(id)) byId.set(id, blank(id, type, init)); return byId.get(id); };
    const names = new Map(); // normalised franchise name -> the name used first
    let unsure = 0;
    const themes = {};
    const themeFiles = {}; // theme name -> lower-case paths of the sounds it was named for

    const doVideo = async () => {
        if (!video) return;
        const aliasOf = new Map(); // normalised franchise name -> alias keys the AI (and the initials) gave it
        // Part 1 goes first alone, so every later part is told the franchise names it found; the rest run in parallel
        // (each told the names found so far) and are applied in order, so spellings still merge into ONE franchise.
        const hint = new Map();
        const note = n => { const k = norm(n); if (k && !hint.has(k)) hint.set(k, n); };
        const ask = label => async ({ list, clips }) => {
            if (!list.length && !clips.length) return null;
            tick(label);
            clips.forEach(sent('clip'));
            const r = await askShows(client, list, clips, [...hint.values()], rules);
            r.shows.forEach(m => note(m.name));
            Object.values(r.clips).forEach(note);
            return { r, clips, list };
        };
        const n = rounds.length;
        const first = n ? await ask(`Videos, part 1 of ${n}`)(rounds[0]) : null;
        const rest = await pool(rounds.slice(1), (r, i) => ask(`Videos, part ${i + 2} of ${n}`)(r));
        const results = [first, ...rest];
        // Second round: the files of groups the AI called "mixed", one line each.
        const mixed = split(results.flatMap(res => (res && res.r.mixed ? res.r.mixed.map(i => res.clips[i]) : [])));
        if (mixed.length) {
            const again = chunk(dedupe(mixed.map(({ same, ...f }) => f), c => norm(`${c.name}|${c.folder}`)), vBatch);
            steps += again.length;
            results.push(...await pool(again, (clips, i) => ask(`Videos, one by one ${i + 1} of ${again.length}`)({ list: [], clips })));
        }
        const show = name => { const k = norm(name); if (!names.has(k)) names.set(k, name); return get('show', k, { name: names.get(k) }); };
        for (const res of results) {
            if (!res) continue;
            const { r, clips, list } = res;
            unsure += r.unsure || 0;
            for (const m of r.shows) {
                const p = show(m.name);
                if (m.franchise != null && p.franchise == null) p.franchise = m.franchise;
                if (m.tag && !p.tag) p.tag = m.tag;
                aliasOf.set(norm(p.name), [...new Set([...(aliasOf.get(norm(p.name)) || []), ...aliasKeys(p.name, m.aliases)])]);
                for (const i of m.members) {
                    const sn = m.seasons && m.seasons[i];
                    p.series.push({ title: list[i].title, count: list[i].count || 1, keys: list[i].keys, ...(sn ? { season: sn } : {}), by: 'ai' });
                }
            }
            for (const [i, name] of Object.entries(r.clips)) {
                const p = show(name);
                const u = clips[i];
                const many = new Set(u.same.map(f => f.name)).size > 1;
                for (const f of u.same) {
                    // One answer for a group: a file whose own name says OVA / movie / opening is sorted by its name.
                    const byName = many ? kindFromName(f.name) : '';
                    const kind = byName || r.kinds[i];
                    const season = kind === 'episode' && r.seasons ? r.seasons[i] : null;
                    p.clips.push({ path: lower(f.path), name: f.name, kind, ...(season ? { season } : {}), ...(f.top ? { top: f.top } : {}), by: 'ai', ...(r.guess && r.guess[i] ? { guess: true } : {}) });
                }
            }
        }
        // One franchise under two names ("JoJo" in one question, "JoJo's Bizarre Adventure" with the alias "JoJo" in
        // another): the smaller joins the bigger.
        const all = [...byId.values()].filter(p => p.type === 'show').sort((a, b) => videosOf(b) - videosOf(a));
        for (const big of all) {
            if (!byId.has(big.id)) continue;
            const keys = new Set(aliasOf.get(norm(big.name)) || aliasKeys(big.name));
            for (const small of all) {
                if (small === big || !byId.has(small.id)) continue;
                const theirs = aliasOf.get(norm(small.name)) || aliasKeys(small.name);
                if (!keys.has(norm(small.name)) && !theirs.includes(norm(big.name))) continue;
                absorb(big, small);
                byId.delete(small.id);
                theirs.forEach(k => keys.add(k));
                aliasOf.set(norm(big.name), [...keys]);
            }
        }
        // The AI often leaves out series folders and videos that plainly carry a franchise's name or a known abbreviation of it
        // ("JoJo", "JJBA"), or runs out of batches: those join it by name. Longest names first, so "JoJo Part 6" beats "JoJo".
        const shows = [...byId.values()].filter(p => p.type === 'show');
        const keys = shows.flatMap(p => (aliasOf.get(norm(p.name)) || aliasKeys(p.name)).map(k => ({ p, k: ` ${k} ` })))
            .sort((a, b) => b.k.length - a.k.length);
        const findShow = text => { const hay = ` ${norm(text)} `; const hit = keys.find(x => hay.includes(x.k)); return hit && hit.p; };
        const taken = new Set(shows.flatMap(p => p.series.flatMap(s => s.keys)));
        for (const s of series) {
            if (s.keys.some(k => taken.has(k))) continue;
            const p = findShow(`${s.title} ${stripProfile(s.folder).split(/[\\/]/).slice(-2).join(' ')}`);
            if (!p) continue;
            p.series.push({ title: s.title, count: s.count || 1, keys: s.keys, by: 'name' });
            s.keys.forEach(k => taken.add(k));
        }
        const seen = new Set(shows.flatMap(p => p.clips.map(c => c.path)));
        // Folder evidence: which shows the videos of each folder went to, with the first word of their names
        // ("[Judas] JoJo - S03 NCOP" -> "jojo"), so the episodes next to (or above) a show's Extras folder join that show.
        const fkey = f => `${String(f.folder).split(/[\\/]/).map(norm).join('/')}/`;
        const clipOf = new Map(input.clips.map(f => [lower(f.path), f]));
        const inFolder = new Map(); // folder key -> Map(show -> Set(first name words))
        for (const p of shows) for (const c of p.clips) {
            const f = clipOf.get(c.path);
            if (!f || !f.folder) continue;
            const m = inFolder.get(fkey(f)) || inFolder.set(fkey(f), new Map()).get(fkey(f));
            (m.get(p) || m.set(p, new Set()).get(p)).add(stemOf(f.name).split(' ')[0]);
        }
        const byFolder = f => {
            const word = f.folder && stemOf(f.name).split(' ')[0];
            if (!word) return null;
            const k = fkey(f);
            const near = new Map(); // shows in this folder, the folders below it and the folders above it
            for (const [fk, m] of inFolder) {
                if (!fk.startsWith(k) && !k.startsWith(fk)) continue;
                for (const [p, words] of m) { const w = near.get(p) || near.set(p, new Set()).get(p); words.forEach(x => w.add(x)); }
            }
            if (near.size !== 1) return null; // nothing near, or several shows (a download folder): no evidence
            const [[p, words]] = near;
            return words.has(word) ? p : null;
        };
        for (const f of input.clips) {
            const lp = lower(f.path);
            if (seen.has(lp)) continue;
            let p = findShow(`${f.name} ${stripProfile(f.folder).split(/[\\/]/).slice(-2).join(' ')}`);
            let by = 'name';
            if (!p) { p = byFolder(f); by = 'folder'; }
            if (!p) continue;
            const kind = kindFromName(f.name, f.folder);
            if (!kind) continue; // no clear kind: stays where it is, never guessed to be a clip
            p.clips.push({ path: lp, name: f.name, kind, ...(f.top ? { top: f.top } : {}), by });
            askedNow.add(lp);
            seen.add(lp);
        }
    };
    // Albums found are checked on MusicBrainz (one a second) as soon as the music answers are in, while videos are still asked.
    const checks = new Map(); // proposal id -> true / false / null
    let checking = Promise.resolve();
    let checkingAlbums = false;
    // Files the AI put on an album (tracks, and soundtrack files among the sounds) join that album's proposal.
    // from: titles of the albums these files were on (a regroup of existing albums).
    const onAlbum = (v, files, from = null) => {
        const s = splitDisc(v.album);
        const disc = v.disc || s.disc;
        const p = get('album', `${norm(s.name)}|${norm(v.artist)}`, { name: s.name, artist: v.artist });
        if (from) { p.regroup = true; p.from = [...(p.from || []), ...from]; }
        for (const f of files) p.tracks.push({ path: lower(f.path), artist: v.artist || f.artist || '', name: f.title || f.name, by: 'ai', ...(disc ? { disc } : {}), ...(v.guess ? { guess: true } : {}) });
    };
    const doTracks = async () => {
        const apply = (t, r) => { for (const [i, v] of Object.entries(r)) onAlbum(v, t[i].same); };
        const results = await pool(trackBatches, async t => { tick('Music'); t.forEach(sent('track')); return askAlbums(client, t, rules); });
        trackBatches.forEach((t, bi) => apply(t, results[bi]));
        const mixed = trackBatches.flatMap((t, bi) => (results[bi].mixed || []).map(i => t[i]));
        if (mixed.length) {
            const again = chunk(dedupe(split(mixed).map(({ same, ...f }) => f), t => norm(`${t.title || t.name}|${t.artist}|${t.folder}`)), mBatch);
            steps += again.length;
            const more = await pool(again, async t => { tick('Music, one by one'); return askAlbums(client, t, rules); });
            again.forEach((t, bi) => apply(t, more[bi]));
        }
        if (!checkAlbum) return;
        const albums = [...byId.values()].filter(p => p.type === 'album' && p.tracks.length >= MIN_GROUP)
            .sort((a, b) => (b.guesses > 0) - (a.guesses > 0) || b.tracks.length - a.tracks.length).slice(0, MAX_CHECKS);
        checkingAlbums = albums.length > 0;
        checking = Promise.all(albums.map(async p => {
            if (signal && signal.aborted) return;
            checks.set(p.id, await Promise.resolve(checkAlbum(p.name, p.artist)).catch(() => null));
        }));
    };
    const doSounds = async () => {
        const apply = (sb, r) => {
            for (const [i, name] of Object.entries(r)) { const p = get('pack', norm(name), { name }); for (const f of sb[i].same) { p.sounds.push(lower(f.path)); p.soundNames[lower(f.path)] = f.name; } }
            for (const [i, v] of Object.entries(r.music || {})) onAlbum(v, sb[i].same);
            for (const [name, n] of Object.entries(r.themes || {})) themes[name] = (themes[name] || 0) + n;
            for (const [name, idx] of Object.entries(r.themeFiles || {})) themeFiles[name] = [...(themeFiles[name] || []), ...idx.flatMap(i => sb[i].same.map(f => lower(f.path)))];
        };
        const results = await pool(soundBatches, async sb => { tick('Sounds'); sb.forEach(sent('sound')); return askPacks(client, sb, rules); });
        soundBatches.forEach((sb, bi) => apply(sb, results[bi]));
        const mixed = soundBatches.flatMap((sb, bi) => (results[bi].mixed || []).map(i => sb[i]));
        if (mixed.length) {
            const again = chunk(dedupe(split(mixed).map(({ same, ...f }) => f), s => norm(`${s.name}|${s.folder}`)), mBatch);
            steps += again.length;
            const more = await pool(again, async sb => { tick('Sounds, one by one'); return askPacks(client, sb, rules); });
            again.forEach((sb, bi) => apply(sb, more[bi]));
        }
    };
    const touched = new Set(); // albums the AI changed or filed in a franchise
    const doAlbumSet = async () => {
        if (!albumBatches.length) return;
        // Part 1 runs alone so later parts (in parallel) are told the franchise names found so far.
        const hint = new Map();
        const n = albumBatches.length;
        const ask = label => async b => {
            tick(label);
            const r = await askAlbumSet(client, b, rules, knownVideo, knownMusic, [...hint.values()]);
            for (const f of r.franchises) { const k = norm(f.name); if (k && !hint.has(k)) hint.set(k, f.name); }
            return { r, b };
        };
        const first = await ask(`Albums, part 1 of ${n}`)(albumBatches[0]);
        const rest = await pool(albumBatches.slice(1), (b, i) => ask(`Albums, part ${i + 2} of ${n}`)(b));
        const mixedUnits = [];
        for (const { r, b } of [first, ...rest]) {
            for (const g of r.regroups) {
                const from = g.members.map(i => b[i].title);
                for (const i of g.members) {
                    if (!b[i].tracks || !b[i].tracks.length) continue;
                    touched.add(b[i]);
                    onAlbum({ album: g.title, artist: g.artist, disc: g.discs[i] || 0 }, b[i].tracks.map(t => ({ path: t.path, artist: t.artist, title: t.title, name: t.name })), from);
                }
            }
            for (const i of r.mixed) {
                if (!b[i].tracks || !b[i].tracks.length) continue;
                touched.add(b[i]);
                for (const t of b[i].tracks) mixedUnits.push({ ...t, folder: b[i].folder || '', album: b[i].title, hasAlbum: true, same: [t], was: b[i].title });
            }
            for (const f of r.franchises) {
                const p = get('franchise', norm(f.name), { name: f.name });
                if (f.linked) p.linked = true;
                if (f.existing) p.existing = true;
                if (f.tag && !p.tag) p.tag = f.tag;
                for (const n of f.sections || []) if (!(p.sections || []).some(o => norm(o) === norm(n))) (p.sections = p.sections || []).push(n);
                for (const i of f.members) {
                    touched.add(b[i]);
                    const section = (f.sectionOf || {})[i] || '';
                    p.albumList.push({ title: b[i].title, paths: b[i].paths, ...(section ? { section } : {}), ...(b[i].franchise && norm(b[i].franchise) === norm(f.name) ? { already: true } : {}) });
                }
            }
        }
        // "mixed" albums: their tracks go one by one to the track question.
        if (mixedUnits.length) {
            const again = chunk(mixedUnits, mBatch);
            steps += again.length;
            const more = await pool(again, async t => { tick('Albums, track by track'); return askAlbums(client, t, rules); });
            again.forEach((t, bi) => { for (const [i, v] of Object.entries(more[bi])) onAlbum(v, t[i].same, [t[i].was]); });
        }
    };
    // One failed or cancelled question stops the others at their next step instead of letting them keep asking.
    await Promise.all([doVideo(), music && doTracks(), music && doSounds(), music && doAlbumSet()].map(p => p && p.catch(e => { failed = failed || e; throw e; })));
    if (checkingAlbums) { onProgress({ step, steps, label: 'Checking albums on MusicBrainz' }); await checking; }
    throwIfCancelled(signal);
    for (const p of byId.values()) finish(p, input);
    const proposals = [...byId.values()].filter(p => (p.type !== 'show' || p.videos >= 3) && (p.type !== 'album' || p.tracks.length >= MIN_GROUP || p.regroup) && (p.type !== 'pack' || p.sounds.length >= MIN_GROUP) && (p.type !== 'franchise' || p.albums >= 3 || p.linked || p.existing)).map(p => {
        // "low": the AI said it was guessing for at least half of the files (a show made only of series entries is not a guess).
        const asked = p.type === 'show' ? p.clips.length : p.count;
        const checked = checks.has(p.id) ? checks.get(p.id) : null;
        // A group that took a big part of everything asked is most likely a catch-all under another name: left unticked.
        const placed = p.type === 'show' ? p.clips.filter(c => c.by === 'ai').length : p.type === 'album' ? p.tracks.length : p.type === 'pack' ? p.sounds.length : 0;
        const of = p.type === 'show' ? sentBy.clip.size : p.type === 'album' ? sentBy.track.size : p.type === 'pack' ? sentBy.sound.size : 0;
        const big = !p.regroup && placed > 200 && placed > 0.4 * of;
        return Object.assign(p, { low: (asked > 0 && p.guesses * 2 >= asked) || checked === false || big, checked }, big ? { big: true } : {});
    });
    onProgress({ step: steps, steps, label: 'Done' });
    for (const n of Object.keys(themes)) if (themes[n] < MIN_GROUP) { delete themes[n]; delete themeFiles[n]; } // a tag on one or two sounds is noise
    // What a run left alone and why (the dialog shows it, so a re-run is never a silent empty result).
    const left = {
        askedBefore: alreadyAsked,
        albumsChecked: albumList.length,
        albumsKept: albumList.filter(a => !touched.has(a) && !a.mine).length,
        albumsMine: albumList.filter(a => a.mine).length,
        albumsOver: music ? Math.max(0, (input.albums || []).length - albumList.length) : 0,
    };
    return { proposals, unsure, themes, themeFiles, skipped, alreadyAsked, left, asked: [...askedNow] };
}

// The review list of a proposal: its lines per kind; a show's episodes are split into the seasons they will land in
// (the same helper the cards use), not one "Episodes" row.
function treeOf(p, input = {}) {
    const rows = Object.entries(p.lines).map(([label, list]) => ({ label, count: list.length, ...sample(list, 60) }));
    const eps = p.type === 'show' ? p.clips.filter(c => c.kind === 'episode') : [];
    if (!eps.length) return rows;
    const files = eps.map(c => ({ path: c.path, top: c.top || null, name: c.name }));
    const seasonDirs = input.seasonDirs || seasonDirsOf(files);
    const epSeasons = Object.fromEntries(eps.filter(c => c.season).map(c => [c.path, c.season]));
    const plan = planEpisodes(files, { epSeasons, seasonDirs });
    const groups = new Map();
    for (const f of files) {
        const d = plan.get(lower(f.path));
        if (!groups.has(d.key)) groups.set(d.key, { d, names: [] });
        groups.get(d.key).names.push(f.name);
    }
    const list = [...groups.values()];
    const numbered = list.some(g => g.d.number != null);
    const rank = g => (g.d.number != null ? [0, g.d.number] : g.d.key === 'bucket' ? [2, 0] : [1, 0]);
    list.sort((a, b) => rank(a)[0] - rank(b)[0] || rank(a)[1] - rank(b)[1] || String(a.d.title).localeCompare(b.d.title, undefined, { numeric: true }));
    const seasonRows = list.map(g => ({ label: g.d.key === 'bucket' ? (numbered ? 'Other episodes' : 'Episodes') : seasonLabel(g.d), count: g.names.length, ...sample(g.names, 60) }));
    const at = rows.findIndex(r => r.label === KIND_LABEL.episode);
    if (at < 0) return [...seasonRows, ...rows];
    rows.splice(at, 1, ...seasonRows);
    return rows;
}

// Writes one proposal (under `name`, which the user may have renamed) into the grouping overrides.
function applyProposal(over, p, name = p.name) {
    const nm = clean(name) || p.name;
    for (const k of p.shows) over.shows[k] = nm;
    for (const x of p.seasons || []) { over.seasons = over.seasons || {}; over.seasons[x.key] = { n: x.n, title: x.title }; }
    for (const c of p.clips) {
        over.clips[c.path] = nm; over.kinds[c.path] = c.kind;
        if (c.season) { over.episodeSeasons = over.episodeSeasons || {}; over.episodeSeasons[c.path] = { n: c.season.n, title: c.season.title }; }
    }
    for (const t of p.tracks) over.albums[t.path] = { album: nm, artist: t.artist, ...(t.disc ? { disc: t.disc } : {}) };
    for (const s of p.sounds) over.packs[s] = nm;
    for (const t of p.paths || []) { over.franchise = over.franchise || {}; over.franchise[t] = nm; }
    // Sections inside a music franchise: a hand-set section is never overwritten; the order list only grows.
    if (p.type === 'franchise' && (p.sections || []).length) {
        over.sections = { ...(over.sections || {}) };
        over.mine = over.mine || {};
        for (const a of p.albumList || []) {
            if (!a.section) continue;
            for (const t of a.paths) if (!(over.mine[t] && over.sections[t])) over.sections[t] = a.section;
        }
        const k = showKey(nm);
        const prev = (over.groupMeta || {})[k] || { name: nm };
        const order = [...(prev.sections || [])];
        for (const n of p.sections) if (!order.includes(n)) order.push(n);
        over.groupMeta = { ...(over.groupMeta || {}), [k]: { ...prev, sections: order } };
    }
    // Franchise type and tag (never over a hand answer).
    if ((p.type === 'show' && p.franchise != null) || p.tag) {
        const k = showKey(nm);
        const prev = (over.groupMeta || {})[k];
        if (k && !(prev && prev.mine)) over.groupMeta = { ...(over.groupMeta || {}), [k]: { name: nm, ...(p.type === 'show' && p.franchise != null ? { type: p.franchise ? 'franchise' : 'group' } : prev && prev.type ? { type: prev.type } : {}), ...(p.tag ? { tag: p.tag } : prev && prev.tag ? { tag: prev.tag } : {}), ...(prev && prev.sections ? { sections: prev.sections } : {}) } };
    }
    // A file you once ungrouped and now placed again is no longer kept out of groups.
    if (over.single) {
        over.single = { ...over.single };
        for (const x of [...p.clips.map(c => c.path), ...p.tracks.map(t => t.path), ...p.sounds]) delete over.single[x];
    }
    return over;
}

// "Ungroup this": takes a card's AI decisions back out of the overrides (series keys and lower-case file paths).
function removeFromOverrides(over, { showKeys = [], paths = [] } = {}) {
    const out = { ...over };
    const cut = (k, keys) => { if (!out[k]) return; const o = { ...out[k] }; for (const x of keys) delete o[x]; out[k] = o; };
    cut('shows', showKeys);
    for (const k of ['clips', 'kinds', 'episodeSeasons', 'albums', 'packs']) cut(k, paths);
    return out;
}

// "Move to...": the AI decisions of a card (series keys, lower-case paths) now name another show / album / pack.
// Only answers that exist are changed; an album keeps its artist.
function moveInOverrides(over, { showKeys = [], paths = [] } = {}, name) {
    const nm = clean(name);
    if (!nm) return over;
    const out = { ...over };
    const put = (k, keys, make) => { if (!out[k]) return; const o = { ...out[k] }; for (const x of keys) if (x in o) o[x] = make(o[x]); out[k] = o; };
    put('shows', showKeys, () => nm);
    put('clips', paths, () => nm);
    put('albums', paths, v => ({ ...v, album: nm }));
    put('packs', paths, () => nm);
    return out;
}

// ---- The reply box: the user steers the result ("move the OVAs into Naruto", "split Part 6 out of JoJo").
// The AI only answers with operations on the numbered proposals; refinePlan applies them. Nothing is written.
const REFINE_MAX = 200;
// Each item of a proposal with the name the user sees (what `match` is checked against).
const ITEMS = {
    show: [['series', x => x.title], ['clips', x => x.name]],
    album: [['tracks', x => x.name]],
    pack: [['sounds', (x, p) => p.soundNames[x] || baseName(x)]],
    franchise: [['albumList', x => x.title]],
};
const itemNames = p => (ITEMS[p.type] || []).flatMap(([k, nameOf]) => p[k].map(x => nameOf(x, p)));

function refinePrompt(proposals, text) {
    const list = proposals.slice(0, REFINE_MAX).map((p, i) => {
        const eg = itemNames(p).slice(0, 5).map(n => `"${clean(n, 60)}"`).join(', ');
        return `${i + 1}. [${p.type}] "${p.name}" (${p.count})${eg ? ` e.g. ${eg}` : ''}`;
    }).join('\n');
    return 'An AI grouped a personal media library. These are the proposed groups (show = a franchise of videos, album = music tracks, pack = sound effects, franchise = albums of one franchise):\n' +
        `${list}\n\nThe user asks for this change:\n${String(text || '').trim().slice(0, 1000)}\n\n` +
        'Turn the request into operations on the numbered groups. Answer ONLY with compact JSON {"ops":[...]}. Operations: ' +
        '{"op":"rename","id":3,"name":"X"}, {"op":"merge","ids":[3,5],"name":"X"}, {"op":"drop","id":4} (the files stay ungrouped), ' +
        '{"op":"move","from":3,"to":5,"match":"Part 6"} (moves the items whose name contains match), {"op":"split","id":3,"name":"New","match":"Part 6"} (makes a new group of them). ' +
        'Renaming a group to the name of a group already in the library joins it. You can\'t add files that are not listed. Only groups of the same type can be merged or moved between.';
}

async function askRefine(client, proposals, text, notes = '') {
    const answer = parseObject(await client.ask(withNotes(refinePrompt(proposals, text), notes), null, 1200, { effort: 'low', timeout: SLOW }));
    return Array.isArray(answer.ops) ? answer.ops : [];
}

// Applies the AI's operations to the proposals. Pure: no AI, no settings.
// -> { proposals, applied, skipped, reasons: [short text per skipped op] }
function refinePlan(proposals, ops, input = {}) {
    const list = proposals.slice();
    const byN = new Map(list.slice(0, REFINE_MAX).map((p, i) => [i + 1, p]));
    const live = p => p && list.includes(p);
    const touched = new Set();
    const reasons = [];
    let applied = 0;
    let k = 0;
    const skip = why => reasons.push(why);
    const get = n => { const p = byN.get(Number(n)); return live(p) ? p : null; };
    const nameOf = v => clean(v, 120);
    // Takes the items whose own name contains `match` out of p (case-insensitive) and returns them.
    const take = (p, match) => {
        const m = String(match).toLowerCase();
        const out = { soundNames: {} };
        for (const [key, nm] of ITEMS[p.type] || []) {
            out[key] = p[key].filter(x => nm(x, p).toLowerCase().includes(m));
            p[key] = p[key].filter(x => !out[key].includes(x));
            if (key === 'sounds') for (const x of out.sounds) out.soundNames[x] = p.soundNames[x];
        }
        return out;
    };
    const put = (p, items) => { for (const key of LISTS) if (items[key]) p[key].push(...items[key]); Object.assign(p.soundNames, items.soundNames || {}); };
    const count = items => LISTS.reduce((n, key) => n + (items[key] || []).length, 0);
    const remove = p => list.splice(list.indexOf(p), 1);
    for (const op of Array.isArray(ops) ? ops : []) {
        const kind = op && String(op.op || '').toLowerCase();
        if (kind === 'rename') {
            const p = get(op.id), name = nameOf(op.name);
            if (!p) { skip(`no group ${op.id}`); continue; }
            if (!name) { skip(`no name for group ${op.id}`); continue; }
            p.name = name; touched.add(p); applied += 1;
        } else if (kind === 'drop') {
            const p = get(op.id);
            if (!p) { skip(`no group ${op.id}`); continue; }
            remove(p); applied += 1;
        } else if (kind === 'merge') {
            const ids = Array.isArray(op.ids) ? op.ids : [];
            const ps = [...new Set(ids.map(get))];
            const missing = ids.find(n => !get(n));
            if (missing != null) { skip(`no group ${missing}`); continue; }
            if (ps.length < 2) { skip('merge needs two groups'); continue; }
            if (ps.some(p => p.type !== ps[0].type)) { skip(`can't merge a ${ps[0].type} with a ${ps.find(p => p.type !== ps[0].type).type}`); continue; }
            const [into, ...rest] = ps;
            for (const p of rest) { absorb(into, p); remove(p); }
            if (nameOf(op.name)) into.name = nameOf(op.name);
            touched.add(into); applied += 1;
        } else if (kind === 'move' || kind === 'split') {
            const from = get(kind === 'move' ? op.from : op.id);
            const to = kind === 'move' ? get(op.to) : null;
            const match = String(op.match || '').trim();
            const name = kind === 'split' ? nameOf(op.name) : '';
            if (!from) { skip(`no group ${kind === 'move' ? op.from : op.id}`); continue; }
            if (kind === 'move' && !to) { skip(`no group ${op.to}`); continue; }
            if (kind === 'move' && (to === from || to.type !== from.type)) { skip(to === from ? 'move into the same group' : `can't move from a ${from.type} to a ${to.type}`); continue; }
            if (kind === 'split' && !name) { skip('a split needs a name'); continue; }
            if (!match) { skip(`no "match" for ${kind}`); continue; }
            const total = sizeOf(from);
            const items = take(from, match);
            const n = count(items);
            if (!n) { skip(`nothing in "${from.name}" matches "${clean(match, 40)}"`); continue; }
            if (n === total) { put(from, items); skip(`"${clean(match, 40)}" is all of "${from.name}": rename or merge it instead`); continue; }
            let target = to;
            if (kind === 'split') {
                do k += 1; while (list.some(p => p.id === `${from.type}:split:${k}`)); // unique over several replies
                target = blank(`${from.type}:split:${k}`, from.type, { name, ...(from.artist ? { artist: from.artist } : {}) });
                Object.assign(target, { low: !!from.low, checked: null });
                list.splice(list.indexOf(from) + 1, 0, target);
            }
            put(target, items);
            touched.add(from); touched.add(target); applied += 1;
        } else skip(`unknown change "${clean(kind, 20)}"`);
    }
    for (const p of touched) if (live(p)) finish(p, input);
    const out = list.filter(p => sizeOf(p) > 0);
    return { proposals: out, applied, skipped: reasons.length, reasons };
}

module.exports = { stemOf, unitsOf, DEFAULT_RULES, MIN_GROUP, organizeInfo, isCatchAll, finish, refinePrompt, askRefine, refinePlan, withNotes, askFranchises, askAlbumSet, dedupe, moveInOverrides, askShows, askAlbums, askPacks, planOrganize, applyProposal, removeFromOverrides, stripProfile, WHAT_IS_SENT, chunk, BATCH };
