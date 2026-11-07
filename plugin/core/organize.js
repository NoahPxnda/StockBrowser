// "Organize with AI" proposes changes to stable Library groups. Acceptance writes only organization state.

const { throwIfCancelled } = require('./cancel');
const { planEpisodes, seasonDirsOf, seasonLabel, showKey, splitDisc } = require('./foldergroups');

// File and folder PATHS go to the AI, and they can hold the user's name: C:\Users\Name\x -> ~\x
const stripProfile = s => String(s || '').replace(/^(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/]+/i, '~');
const WHAT_IS_SENT = 'File and folder names, cached media metadata, and group labels go to your AI without your user name. Media content is not uploaded. Nothing is moved or renamed.';

// Entries go to the AI numbered, so the answer can't name a file that isn't there.
// What makes a run slow is the ANSWER (output tokens), not the question: so files that sit together and read alike go
// as ONE line ("24 files like ...") and get one answer for all of them (see unitsOf). A line whose files turn out to
// be different things is answered "mixed" and only those files are asked one by one in a second round.
const BATCH = 40;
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
    map: 'You organize a personal media library. Make the list of FRANCHISES in it. A franchise is one work or series of works (a game series, an anime, a TV show, a film series) with everything that comes from it: its seasons, parts, films, OVAs, spin-off games, soundtracks and clips. File each line under the work it COMES FROM. A character, story arc, part, season, theme, mood or artist is never a franchise of its own: music from a fighting game with Golden Wind characters belongs to that game\'s franchise, never to a "Golden Wind" franchise. A personal or channel collection (vlogs, one YouTuber, family videos) is kind "group". The folder paths show how the owner sorted things: treat them as strong evidence. Different spellings and abbreviations of one work are ONE franchise: list them as aliases. Leave out lines that belong to no franchise.',
    videos: 'The folder paths show how the owner sorted their files, so treat them as strong evidence: sub-folders such as "Openings", "Intros", "Outros", "OP/ED", "Extras", "Movies" or "OVA" hold the material of that show.\n' +
        '1) A loose video gets a kind: "episode" (a regular episode), "ova" (OVA / OAD / special / extra), "movie", or "clip" (trailer, scene, AMV or fan edit, often from YouTube). Openings, endings, intros and outros of a show are "clip" of that show. If you are not sure of the kind, use the kind "unsure"; never guess "clip".\n' +
        '2) A series entry that is one season of the franchise gets its season number in the official order and the season\'s own subtitle when it has one. Leave it out when you do not know the number or it is not a regular season (an OVA, a movie or a compilation).',
    tracks: 'You organize a personal music library. For each track whose album you know (including game, anime and film soundtracks), give the album title and the album artist. Leave out tracks you are not sure about.',
    sounds: 'You organize a personal library of sound effect files. Find the files that come from ONE real sound pack, sound library, game or product (the same source, not merely the same kind of sound) and give each pack a short name. Files that only share a theme, such as "Footsteps" or "UI clicks", are NOT a pack: list those as themes instead. Leave out everything else.',
};
const rulesOf = (rules, k) => (rules && String(rules[k] || '').trim().slice(0, 4000)) || DEFAULT_RULES[k];

const MAP_LINES = 500; // library lines per franchise-list question
const PICK_BATCH = 100; // lines per "which franchise" question
const SHAPE_PARTS = 150; // series, loose videos and albums of one franchise per shape question
const KINDS = ['episode', 'ova', 'movie', 'special', 'clip'];

// ---- Step 1: the franchise list. ONE numbered list of the whole library; the AI answers with the franchises and the line
// numbers that belong to each. Later questions only choose from this list, so a second spelling can't appear.
function mapPrompt(lines, existing, sofar, rules) {
    return `${rulesOf(rules, 'map')}

Library lines (type, then what the line holds):
${lines.map(l => `${l.i + 1}. ${l.text}`).join('\n')}

` +
        (existing.length ? `Franchises that already exist in the library (keep these names exactly when it is the same franchise): ${quoted(existing)}.\n` : '') +
        (sofar.length ? `Franchises found in earlier parts of this library (reuse these names exactly; you may add aliases or new franchises): ${quoted(sofar)}.\n` : '') +
        'People write names in many ways: abbreviations ("JJBA", "JoJo" for "JoJo\'s Bizarre Adventure"), romaji or translated titles, with or without subtitles, years or release-group tags. List the abbreviations and alternative titles as "aliases". ' +
        'Answer with a JSON object only, no explanation, on ONE line: {"franchises":[{"name":"JoJo\'s Bizarre Adventure","aliases":["JJBA","JoJo"],"tag":"JOJO","kind":"franchise","lines":[1,4,7]}],"mixed":[12]}. ' +
        '"lines" holds ONLY numbers from the list above, and a line belongs to ONE franchise. "kind" is "franchise" (a known media work) or "group" (a personal or channel collection). "tag" is a short name in capitals, optional. ' +
        '"mixed" is only for a [videos] or [tracks] line that holds several files which clearly come from different franchises; its files are then asked one by one. ' +
        NO_CATCH_ALL;
}

// lines: [{ i, text, unit? }] (a slice of the library) -> { franchises: [{ name, aliases, tag, kind, lines: [line index] }], mixed: [line index] }
async function askMap(client, lines, existing = [], sofar = [], rules = null) {
    const answer = parseObject(await client.ask(mapPrompt(lines, existing, sofar, rules), null, Math.max(1500, 400 + lines.length * 12)));
    const byI = new Map(lines.map(l => [l.i, l]));
    const franchises = [];
    for (const f of Array.isArray(answer.franchises) ? answer.franchises : []) {
        const name = named(f && f.name);
        const ls = [...new Set((Array.isArray(f && f.lines) ? f.lines : []).map(n => Number(n) - 1).filter(i => byI.has(i)))];
        if (!name || !ls.length) continue;
        const aliases = (Array.isArray(f.aliases) ? f.aliases : []).map(a => clean(a)).filter(Boolean).slice(0, 12);
        franchises.push({ name, aliases, tag: clean(f.tag, 24), kind: f.kind === 'group' ? 'group' : 'franchise', lines: ls });
    }
    const mixed = [...new Set((Array.isArray(answer.mixed) ? answer.mixed : []).map(n => Number(n) - 1))]
        .filter(i => byI.has(i) && byI.get(i).unit && byI.get(i).unit.same.length > 1);
    return { franchises, mixed };
}

// Every spelling a franchise goes by (normalised): its name, its aliases and their initials.
const keysOf = e => new Set([norm(e.name), ...aliasKeys(e.name, e.aliases || [])].filter(Boolean));

// Entries of the list whose names or aliases overlap are ONE franchise (first name wins, aliases and lines are joined).
// A line listed under two franchises stays with the first.
function addFranchises(list, found, existingKeys, owner) {
    for (const f of found) {
        const keys = keysOf(f);
        let e = list.find(x => [...keysOf(x)].some(k => keys.has(k)));
        if (!e) {
            e = { id: `f${list.reduce((n, x) => Math.max(n, Number(x.id.slice(1))), 0) + 1}`, name: f.name, aliases: [], tag: '', kind: f.kind, existing: false, lines: new Set() };
            list.push(e);
        }
        e.aliases = [...new Set([...e.aliases, ...(norm(f.name) === norm(e.name) ? [] : [f.name]), ...f.aliases])].filter(a => norm(a) !== norm(e.name));
        if (!e.tag && f.tag) e.tag = f.tag;
        if (!e.existing && [...keysOf(e)].some(k => existingKeys.has(k))) e.existing = true;
        for (const i of f.lines) if (!owner.has(i)) { owner.set(i, e); e.lines.add(i); }
    }
}

// ---- Step 2 helpers: closed-set questions against the fixed list.
// lines: [{ text }], list: [{ name, aliases }] -> { line position: list position } (only valid numbers; 0 = none is left out)
async function askPick(client, lines, list, rules = null) {
    const fr = list.map((e, i) => `${i + 1}. "${e.name}"${(e.aliases || []).length ? ` (aliases: ${e.aliases.join(', ')})` : ''}`).join('\n');
    const text = 'You sort the lines of a personal media library into a FIXED list of franchises. A franchise is the work a file comes from; a character, arc, part or theme never is. The folder paths show how the owner sorted things.\n\n' +
        `Franchises (the only choices):\n${fr}\n\nLines:\n${lines.map((l, i) => `${i + 1}. ${l.text}`).join('\n')}\n\n` +
        'For each line give the number of the franchise it comes from, or 0 when it belongs to none of them. Answer with a JSON object only, on ONE line: {"1":3,"2":0}.';
    const answer = parseObject(await client.ask(text, null, Math.max(1000, 200 + lines.length * 8), { effort: 'low' }));
    const out = {};
    for (const [k, v] of Object.entries(answer)) {
        const i = Number(k) - 1, f = Number(v);
        if (Number.isInteger(i) && i >= 0 && i < lines.length && Number.isInteger(f) && f >= 1 && f <= list.length) out[i] = f - 1;
    }
    return out;
}

// parts: { series: [line], clips: [line], albums: [line] } of ONE franchise -> { seasons: { series idx: { n, title } },
// clips: { clip idx: { kind, season? } }, sections: [{ name, albums: [album idx] }], unsure }. Everything is validated here.
async function askShape(client, entry, parts, rules = null) {
    const s = parts.series, c = parts.clips, a = parts.albums;
    const text = `${rulesOf(rules, 'videos')}\n\nThe franchise "${entry.name}" holds these lines (all of them come from it).\n` +
        (s.length ? `Series folders:\n${s.map((l, i) => `s${i + 1}. ${l.text}`).join('\n')}\n\n` : '') +
        (c.length ? `Loose videos:\n${c.map((l, i) => `c${i + 1}. ${l.text}`).join('\n')}\n\n` : '') +
        (a.length ? `Albums:\n${a.map((l, i) => `a${i + 1}. ${l.text}`).join('\n')}\n\n` : '') +
        'Answer with a JSON object only, no explanation, on ONE line: {"seasons":{"s1":{"number":2,"title":"Battle Tendency"}},"clips":{"c1":{"kind":"ova","season":3,"seasonTitle":""}},"sections":[{"name":"Games","albums":["a1","a2"]}]}. ' +
        '"seasons" is ONLY for series folders (s1, s2...). "clips" gives EVERY loose video line (c1, c2...) its kind: "episode" is a normal numbered episode (a number in the name, S01E05, "Episode 5", or it sits in a season folder); "clip" is ONLY a trailer, opening/ending, scene, AMV or fan edit that says so; a plain numbered file is an episode, never a clip. For a group of loose videos give the kind most of them are; a file whose own name says OVA, movie or opening is sorted by its name. For an episode line also give its "season" and "seasonTitle" when you know them. ' +
        '"sections" only when there are 4 or more albums of clearly different kinds (the show, the games, the films): 2 to 6 short section names, each with the album numbers in it; otherwise leave it out. ' +
        NO_CATCH_ALL;
    const answer = parseObject(await client.ask(text, null, Math.max(1000, 300 + (s.length + c.length + a.length) * 25), { effort: 'low' }));
    const idOf = (k, p, size) => { const m = String(k).trim().toLowerCase().match(/^([a-z])(\d+)$/); const i = m && m[1] === p ? Number(m[2]) - 1 : -1; return i >= 0 && i < size ? i : -1; };
    const seasons = {}, clips = {};
    let unsure = 0;
    for (const [k, v] of Object.entries(answer.seasons && typeof answer.seasons === 'object' ? answer.seasons : {})) {
        const i = idOf(k, 's', s.length), n = Number(v && v.number);
        if (i >= 0 && Number.isInteger(n) && n >= 1 && n <= 99) seasons[i] = { n, title: clean(v.title, 80) };
    }
    for (const [k, v] of Object.entries(answer.clips && typeof answer.clips === 'object' ? answer.clips : {})) {
        const i = idOf(k, 'c', c.length);
        if (i < 0) continue;
        let kind = String((v && typeof v === 'object' ? v.kind : v) || '').toLowerCase();
        if (!KINDS.includes(kind)) { unsure += 1; clips[i] = { kind: '' }; continue; } // unsure or no kind: the line stays loose
        const u = c[i].unit;
        // The AI calls plain numbered files "clip" too often: a name that reads like an episode wins over that.
        const hint = kind === 'clip' ? kindFromName(u.name, u.folder) : '';
        if (hint && hint !== 'clip') kind = hint;
        const sn = v && typeof v === 'object' ? Number(v.season) : NaN;
        clips[i] = { kind, ...(kind === 'episode' && Number.isInteger(sn) && sn >= 1 && sn <= 99 ? { season: { n: sn, title: clean(v.seasonTitle, 80) } } : {}) };
    }
    // Sections: 2 to 6 names, only for 4 or more albums; the first section wins for an album listed twice.
    const sections = [];
    if (a.length >= 4) {
        const used = new Set();
        for (const sec of Array.isArray(answer.sections) ? answer.sections : []) {
            const name = sec && named(sec.name, 40);
            if (!name || sections.some(x => norm(x.name) === norm(name))) continue;
            const got = (Array.isArray(sec.albums) ? sec.albums : []).map(k => idOf(k, 'a', a.length)).filter(i => i >= 0 && !used.has(i));
            if (!got.length) continue;
            got.forEach(i => used.add(i));
            sections.push({ name, albums: [...new Set(got)] });
        }
        if (sections.length < 2) sections.length = 0;
        else sections.length = Math.min(sections.length, 6);
    }
    return { seasons, clips, sections, unsure };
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

// Album fixes only (renames, duplicates, discs, "mixed"): which franchise an album is in is the map's job now.
function albumSetPrompt(list) {
    return `You organize a personal music library. Fix albums that are wrong, split over several folders or duplicated.\n\nAlbums:\n${list}\n\n${NO_CATCH_ALL}\n` +
        'Answer with a JSON object only, no explanation: {"albums":{"4":{"title":"Right title","artist":"Right artist"},"7":{"same":4,"disc":2},"9":"mixed"}}. ' +
        'In "albums" list ONLY albums that need fixing: give the right "title" and/or "artist"; or "same":N when it is the same album as line N (split over folders, a duplicate, another disc: add "disc":2); or "mixed" when its tracks are really several albums. Leave good albums out, and never touch lines marked (set by you).';
}

const ALBUM_BATCH = 150; // album lines per question
const sameTop = (a, b) => !a.top || !b.top || lower(a.top) === lower(b.top);
const albumText = a => {
    const n = a.tracks ? a.tracks.length : (a.paths || []).length;
    const eg = (a.samples || []).slice(0, 3);
    return `"${a.title}"${a.artist ? ` by ${a.artist}` : ''}${n ? ` - ${n} tracks` : ''}${a.folder ? ` (folder: ${stripProfile(a.folder)})` : ''}${a.franchise ? ` [franchise: ${a.franchise}]` : ''}${a.mine ? ' (set by you)' : ''}${eg.length ? ` e.g. ${quoted(eg)}` : ''}`;
};

// albums: [{ title, artist, top?, folder?, franchise?, mine?, samples?, tracks? }] ->
// { regroups: [{ members: [album index], title, artist, discs }], mixed: [album index] }.
// Only the grouping can change, never a file tag: an album can be renamed, merged with another album of the same top folder
// (union-find, so chains work) or declared "mixed" (its tracks are asked one by one).
async function askAlbumSet(client, albums) {
    const text = albumSetPrompt(albums.map((a, i) => `${i + 1}. ${albumText(a)}`).join('\n'));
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
    return { regroups, mixed };
}


// What Organize sends, with a placeholder where the file names go: shown before it starts.
function organizeInfo(canonical = false) {
    return { sent: WHAT_IS_SENT, rules: canonical ? { map: 'Use file names, folders, embedded metadata and current group decisions as evidence. Preserve real albums and manual choices. Leave uncertain items unchanged. Suggest only changes within the selected media division.' } : { ...DEFAULT_RULES } };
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
    if (into.kind == null && from.kind != null) into.kind = from.kind;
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
    if (p.type === 'franchise') {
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
        p.paths = p.albumList.flatMap(a => a.paths);
        p.albums = p.albumList.length;
        for (const a of p.albumList) { line(a.section || 'Albums', a.title); why.ai += 1; }
        p.count = p.series.length + p.clips.length + p.albums;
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

// ---- The engine. Organize is two steps:
//   1. mapOrganize: ONE franchise list for the whole library (askMap), while the questions that don't need it start already
//      (loose tracks -> albums, sounds -> packs, album fixes).
//   2. sortOrganize: every line is put into that fixed list: by code (names, aliases, folders), then closed-set AI questions
//      ("which of these numbers") only for what is left, then one "shape" question per franchise (seasons, kinds, sections).
// Nothing is moved or written: the result is a list of proposals (see applyProposal).
const MUSIC_CHECK = MAX_CHECKS;
const inFolder = f => (f ? ` (folder: ${stripProfile(f)})` : '');
const folderTail = f => stripProfile(f || '').split(/[\\/]/).slice(-2).join(' ');
const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
const albumsOf = input => (input.albums || []).slice().sort((a, b) => norm(a.title).localeCompare(norm(b.title))).slice(0, 600);

// The whole library as numbered lines for the franchise list: series folders, units of loose videos, albums and units of loose
// tracks (sounds are never franchises). Pure. -> { lines, series, albums, uClips, uTracks, uSounds }
function mapLines(input, scope = 'all') {
    const video = scope !== 'music';
    const music = scope !== 'video';
    const series = video ? (input.series || []).slice(0, 600) : [];
    const uClips = video ? unitsOf(input.clips || [], c => `${norm(c.folder)}|${stemOf(c.name)}`, c => norm(`${c.name}|${c.folder}`)) : [];
    const albums = music ? albumsOf(input) : [];
    // Sounds whose name or folder says soundtrack / OST / BGM are tracks (albums), never a sound pack.
    const isOst = s => OST.test(`${s.name} ${s.folder || ''}`);
    const ostSounds = music ? (input.sounds || []).filter(isOst).map(s => ({ ...s, title: s.name, artist: '', hasAlbum: false })) : [];
    const uTracks = music ? unitsOf([...(input.tracks || []), ...ostSounds], t => `${norm(t.folder)}|${norm(t.artist)}`, t => norm(`${t.title || t.name}|${t.artist}|${t.folder}`)) : [];
    const uSounds = music ? unitsOf((input.sounds || []).filter(s => !isOst(s)), s => norm(s.folder), s => norm(`${s.name}|${s.folder}`)) : [];
    // Stem then folder, so the lines of one franchise sit together.
    const vids = [
        ...series.map((s, o) => ({ kind: 'series', s, o, stem: stemOf(s.title), key: norm(s.folder), title: s.title, folder: s.folder, text: `[series] "${s.title}" - ${s.count || 1} videos${inFolder(s.folder)}${s.franchise ? ` [in: ${s.franchise}]` : ''}` })),
        ...uClips.map((c, o) => ({ kind: 'videos', unit: c, o, stem: stemOf(c.name), key: norm(c.folder), title: c.name, folder: c.folder, text: `[videos] ${unitText(c)}${inFolder(c.folder)}` })),
    ].sort((a, b) => cmp(a.stem, b.stem) || cmp(a.key, b.key) || (a.s ? 0 : 1) - (b.s ? 0 : 1) || a.o - b.o);
    const trackText = u => {
        const n = u.same.length;
        const titles = [...new Set(u.same.map(x => x.title || x.name))];
        return `[tracks] ${n <= 1 ? `"${titles[0] || u.name}"` : `${n} tracks`}${u.artist ? ` by ${u.artist}` : ''}${titles.length > 1 ? ` like ${quoted(spread(titles, 5))}` : ''}${inFolder(u.folder)}`;
    };
    const rest = [
        ...albums.map(a => ({ kind: 'album', album: a, title: a.title, folder: a.folder, text: `[album] ${albumText(a)}` })),
        ...uTracks.slice().sort((a, b) => cmp(norm(a.folder), norm(b.folder))).map(u => ({ kind: 'tracks', unit: u, title: u.title || u.name, folder: u.folder, text: trackText(u) })),
    ];
    const lines = [...vids, ...rest].map((l, i) => ({ ...l, i }));
    return { lines, series, albums, uClips, uTracks, uSounds };
}

// At most PARALLEL questions in flight in total, whatever mix of questions is running.
function limited(inner, notes, signal) {
    let active = 0;
    const waiting = [];
    return { ask: async (t, img, n, o) => {
        if (active >= PARALLEL) await new Promise(res => waiting.push(res));
        active += 1;
        try {
            throwIfCancelled(signal);
            const result = await inner.ask(withNotes(t, notes), img, n, { ...o, timeout: SLOW });
            throwIfCancelled(signal);
            return result;
        } finally { active -= 1; const w = waiting.shift(); if (w) w(); }
    } };
}

async function proposeOrganization(client, input, { signal = null, notes = '', onProgress = () => {} } = {}) {
    const { compile } = require('./organizationproposals');
    const bounded = limited(client, notes, signal);
    const proposals = [];
    const divisions = [...new Set(input.files.map(f => f.kind === 'audio' ? 'audio' : f.division || f.kind))];
    for (const division of divisions) {
        const files = input.files.filter(f => (f.kind === 'audio' ? 'audio' : f.division || f.kind) === division);
        const groups = input.groups.filter(g => division === 'audio' ? ['music', 'sfx'].includes(g.division) : g.division === division);
        const sections = input.sections.filter(s => groups.some(g => g.id === s.groupId));
        // shortcut: cross-batch links can be missed, revisit when a division regularly exceeds 80 assets.
        for (const batch of chunk(files, 80)) {
            throwIfCancelled(signal);
            onProgress({ label: `Groups: ${division}`, step: proposals.length, steps: 0 });
            const tokens = new Map();
            const named = (id, prefix) => { if (!tokens.has(id)) tokens.set(id, `${prefix}${tokens.size + 1}`); return tokens.get(id); };
            const listed = {
                files: batch.map(f => ({ ...f, id: named(f.id, 'A'), path: stripProfile(f.path), folder: stripProfile(f.folder), groupId: f.groupId ? named(f.groupId, 'G') : null })),
                groups: groups.map(g => ({ ...g, id: named(g.id, 'G'), parentId: g.parentId ? named(g.parentId, 'G') : null, sectionId: g.sectionId ? named(g.sectionId, 'S') : null })),
                sections: sections.map(s => ({ ...s, id: named(s.id, 'S'), groupId: named(s.groupId, 'G') })),
            };
            const reverse = new Map([...tokens].map(([id, token]) => [token, id]));
            const prompt = `Suggest organization changes from this evidence. Respond as JSON {"proposals":[{"name":"...","why":"...","evidence":["A1"],"create":[{"token":"new0","kind":"group","division":"music","role":"set","label":"..."}],"changes":[{"kind":"placement","id":"A1","field":"groupId","before":null,"after":"new0"}]}]}. Allowed changes: group label/aliases/parent/section/order, section label/order, audio asset division (music/sfx/null), placement groupId/section/order. Use only listed A/G/S tokens and new0..new999. New groups need role set or umbrella. A new umbrella needs two meaningful child groups in this division. Keep real album identities and Character/Disc/Version subdivisions. Related fan works may share a parent across folders. Music and Video groups stay separate. Manual and legacy decisions in origins and exclusions are protected. Do not invent file or group IDs. Return an empty proposals array for uncertainty. Keep each proposal an atomic unit, with all dependent creations and changes together. No tags or file operations. Scope: ${division}. ${notes}\n${JSON.stringify(listed)}`;
            const answer = await bounded.ask(prompt, null, 3000);
            const parsed = parseObject(answer);
            if (!Array.isArray(parsed.proposals)) throw new Error('Invalid organization proposal: model response');
            const decode = value => reverse.get(value) || value;
            for (const row of parsed.proposals) {
                row.evidence = row.evidence?.map(decode);
                row.create = row.create?.map(c => ({ ...c, parent: decode(c.parent), groupId: decode(c.groupId) }));
                row.changes = row.changes?.map(c => ({ ...c, id: decode(c.id), before: decode(c.before), after: decode(c.after) }));
            }
            const batchInput = { ...input, keys: new Set(batch.map(f => f.id)), allowedDivisions: division === 'audio' ? ['music', 'sfx'] : [division] };
            proposals.push(...compile(batchInput, parsed, input.state));
        }
    }
    return proposals;
}

function albumAccumulator(byId) {
    // Files the AI put on an album (tracks, and soundtrack files among the sounds) join that album's proposal.
    // from: titles of the albums these files were on (a regroup of existing albums).
    return (v, files, from = null) => {
        const s = splitDisc(v.album);
        const disc = v.disc || s.disc;
        const id = `album:${norm(s.name)}|${norm(v.artist)}`;
        if (!byId.has(id)) byId.set(id, blank(id, 'album', { name: s.name, artist: v.artist }));
        const p = byId.get(id);
        if (from) { p.regroup = true; p.from = [...(p.from || []), ...from]; }
        for (const f of files) p.tracks.push({ path: lower(f.path), artist: v.artist || f.artist || '', name: f.title || f.name, by: 'ai', ...(disc ? { disc } : {}), ...(v.guess ? { guess: true } : {}) });
    };
}

async function repairAlbums(ctx, albums) {
    const { client, rules, tick } = ctx;
    const st = { byId: new Map(), touched: new Set() };
    const onAlbum = albumAccumulator(st.byId);
    const albumBatches = albums.length >= 2 ? chunk(albums, ALBUM_BATCH) : [];
    ctx.steps += albumBatches.length;
    const results = await pool(albumBatches, async (b, i) => { tick(`Albums, part ${i + 1} of ${albumBatches.length}`); return askAlbumSet(client, b); });
    const mixedUnits = [];
    albumBatches.forEach((b, bi) => {
        const r = results[bi];
        for (const g of r.regroups) {
            const from = g.members.map(i => b[i].title);
            for (const i of g.members) {
                if (!b[i].tracks || !b[i].tracks.length) continue;
                st.touched.add(b[i]);
                onAlbum({ album: g.title, artist: g.artist, disc: g.discs[i] || 0 }, b[i].tracks.map(t => ({ path: t.path, artist: t.artist, title: t.title, name: t.name })), from);
            }
        }
        for (const i of r.mixed) {
            if (!b[i].tracks || !b[i].tracks.length) continue;
            st.touched.add(b[i]);
            for (const t of b[i].tracks) mixedUnits.push({ ...t, folder: b[i].folder || '', album: b[i].title, hasAlbum: true, same: [t], was: b[i].title });
        }
    });
    // "mixed" albums: their tracks go one by one to the track question.
    if (mixedUnits.length) {
        const again = chunk(mixedUnits, MUSIC_BATCH);
        ctx.steps += again.length;
        const more = await pool(again, async t => { tick('Albums, track by track'); return askAlbums(client, t, rules); });
        again.forEach((t, bi) => { for (const [i, v] of Object.entries(more[bi])) onAlbum(v, t[i].same, [t[i].was]); });
    }
    return st;
}

// The questions that don't need the franchise list: loose tracks -> albums, sounds -> packs.
// Albums found are checked on MusicBrainz (one a second) as soon as the music answers are in.
// -> promise of { byId (album and pack proposals), themes, themeFiles, touched, checks, checking, checkingAlbums, sent }
function startIndependent(ctx, { uTracks, uSounds, checkAlbum }) {
    const { client, rules, signal, tick } = ctx;
    const st = { byId: new Map(), themes: {}, themeFiles: {}, touched: new Set(), checks: new Map(), checking: Promise.resolve(), checkingAlbums: false, sent: { track: new Set(), sound: new Set() } };
    const get = (type, key, init) => { const id = `${type}:${key}`; if (!st.byId.has(id)) st.byId.set(id, blank(id, type, init)); return st.byId.get(id); };
    const sent = type => u => u.same.forEach(f => st.sent[type].add(lower(f.path)));
    const split = units => units.flatMap(u => u.same.map(f => ({ ...f, same: [f] })));
    const onAlbum = albumAccumulator(st.byId);
    const trackBatches = chunk(uTracks, MUSIC_BATCH);
    const soundBatches = chunk(uSounds, MUSIC_BATCH);
    ctx.steps += trackBatches.length + soundBatches.length;
    const doTracks = async () => {
        const apply = (t, r) => { for (const [i, v] of Object.entries(r)) onAlbum(v, t[i].same); };
        const results = await pool(trackBatches, async t => { tick('Music'); t.forEach(sent('track')); return askAlbums(client, t, rules); });
        trackBatches.forEach((t, bi) => apply(t, results[bi]));
        const mixed = trackBatches.flatMap((t, bi) => (results[bi].mixed || []).map(i => t[i]));
        if (mixed.length) {
            const again = chunk(dedupe(split(mixed).map(({ same, ...f }) => f), t => norm(`${t.title || t.name}|${t.artist}|${t.folder}`)), MUSIC_BATCH);
            ctx.steps += again.length;
            const more = await pool(again, async t => { tick('Music, one by one'); return askAlbums(client, t, rules); });
            again.forEach((t, bi) => apply(t, more[bi]));
        }
        if (!checkAlbum) return;
        const found = [...st.byId.values()].filter(p => p.type === 'album' && p.tracks.length >= MIN_GROUP)
            .sort((a, b) => b.tracks.filter(t => t.guess).length - a.tracks.filter(t => t.guess).length || b.tracks.length - a.tracks.length).slice(0, MUSIC_CHECK);
        st.checkingAlbums = found.length > 0;
        st.checking = Promise.all(found.map(async p => {
            if (signal && signal.aborted) return;
            st.checks.set(p.id, await Promise.resolve(checkAlbum(p.name, p.artist)).catch(() => null));
        }));
    };
    const doSounds = async () => {
        const apply = (sb, r) => {
            for (const [i, name] of Object.entries(r)) { const p = get('pack', norm(name), { name }); for (const f of sb[i].same) { p.sounds.push(lower(f.path)); p.soundNames[lower(f.path)] = f.name; } }
            for (const [i, v] of Object.entries(r.music || {})) onAlbum(v, sb[i].same);
            for (const [name, n] of Object.entries(r.themes || {})) st.themes[name] = (st.themes[name] || 0) + n;
            for (const [name, idx] of Object.entries(r.themeFiles || {})) st.themeFiles[name] = [...(st.themeFiles[name] || []), ...idx.flatMap(i => sb[i].same.map(f => lower(f.path)))];
        };
        const results = await pool(soundBatches, async sb => { tick('Sounds'); sb.forEach(sent('sound')); return askPacks(client, sb, rules); });
        soundBatches.forEach((sb, bi) => apply(sb, results[bi]));
        const mixed = soundBatches.flatMap((sb, bi) => (results[bi].mixed || []).map(i => sb[i]));
        if (mixed.length) {
            const again = chunk(dedupe(split(mixed).map(({ same, ...f }) => f), s => norm(`${s.name}|${s.folder}`)), MUSIC_BATCH);
            ctx.steps += again.length;
            const more = await pool(again, async sb => { tick('Sounds, one by one'); return askPacks(client, sb, rules); });
            again.forEach((sb, bi) => apply(sb, more[bi]));
        }
    };
    return Promise.all([doTracks(), doSounds()]).then(() => st, e => { ctx.failed = ctx.failed || e; throw e; });
}

const mapWork = new WeakMap();

// Step 1. -> map = { input, lines, list: [{ id, name, aliases, tag, kind, existing, lines: Set<line index> }], mixed: Set<line index>, albums, original }
// `list` is what the caller may edit before sortOrganize; `original` remembers which lines each entry owned.
async function mapOrganize(client, input, { scope = 'all', onProgress = () => {}, signal = null, checkAlbum = null, notes = '', rules = null } = {}) {
    const ctx = { client: limited(client, notes, signal), rules, signal, step: 0, steps: 0, failed: null, progress: onProgress };
    ctx.tick = label => { if (ctx.failed) throw ctx.failed; throwIfCancelled(ctx.signal); onProgress({ step: ctx.step, steps: ctx.steps, label }); ctx.step += 1; };
    const m = mapLines(input, scope);
    const calls = chunk(m.lines, MAP_LINES);
    ctx.steps = calls.length;
    const ind = startIndependent(ctx, { uTracks: m.uTracks, uSounds: m.uSounds, checkAlbum });
    ind.catch(() => {}); // a failure is thrown by sortOrganize (or the next tick), not as an unhandled rejection
    const existingNames = [...new Map([...(input.franchises || []), ...m.series.map(s => s.franchise).filter(Boolean)].map(n => [norm(n), n])).values()];
    const existingKeys = new Set(existingNames.flatMap(n => [...keysOf({ name: n })]));
    const list = [];
    const owner = new Map();
    const mixed = new Set();
    // Sequential: every call is told the franchises found so far, so a later part can't spell one differently.
    for (const [n, b] of calls.entries()) {
        ctx.tick(calls.length > 1 ? `Franchise list, part ${n + 1} of ${calls.length}` : 'Franchise list');
        const r = await askMap(ctx.client, b, existingNames, list.map(e => e.name), rules);
        addFranchises(list, r.franchises, existingKeys, owner);
        r.mixed.forEach(i => mixed.add(i));
    }
    for (const i of [...mixed]) if (owner.has(i)) mixed.delete(i);
    const map = { input, scope, lines: m.lines, list, mixed, albums: m.albums, original: list.map(e => ({ id: e.id, lines: new Set(e.lines) })) };
    mapWork.set(map, { ctx, ind });
    return map;
}

// Step 2: puts every line into `list` (the map's list, possibly edited: renamed, entries removed or added by hand).
// Lines of a removed entry stay loose. Already filed series and albums are never moved.
// -> { proposals, unsure, themes, themeFiles, skipped, left, asked }
async function sortOrganize(map, list) {
    const { input } = map;
    const { ctx, ind } = mapWork.get(map);
    throwIfCancelled(ctx.signal);
    const { client, rules, tick } = ctx;
    const st = await ind;
    throwIfCancelled(ctx.signal);
    const keep = new Set(list.map(e => e.id));
    const excluded = new Set(map.original.filter(o => !keep.has(o.id)).flatMap(o => [...o.lines]));
    const owned = new Set(list.flatMap(e => [...(e.lines || [])]));
    const mixedSet = new Set([...map.mixed].filter(i => !owned.has(i)));
    // Files of lines the AI called "mixed" become lines of one file each.
    const work = map.lines.filter(l => !mixedSet.has(l.i));
    let next = map.lines.length;
    for (const i of mixedSet) {
        const l = map.lines[i];
        for (const f of l.unit.same) {
            const title = l.kind === 'tracks' ? (f.title || f.name) : f.name;
            work.push({ i: next++, kind: l.kind, sub: true, unit: { ...f, same: [f] }, title, folder: l.folder, text: `[${l.kind}] "${title}"${l.kind === 'tracks' && f.artist ? ` by ${f.artist}` : ''}${inFolder(l.folder)}` });
        }
    }
    const byI = new Map(work.map(l => [l.i, l]));
    const placed = new Map(); // line -> { e, by }
    for (const e of list) for (const i of e.lines || []) { const l = byI.get(i); if (l && !placed.has(l)) placed.set(l, { e, by: 'ai' }); }
    const pending = () => work.filter(l => !placed.has(l) && !excluded.has(l.i));

    // a. Code: a line that carries a franchise's name or an abbreviation of it (longest first, so "JoJo Part 6" beats "JoJo").
    const keys = list.flatMap(e => [...keysOf(e)].filter(k => k.length >= 4).map(k => ({ e, k: ` ${k} ` }))).sort((a, b) => b.k.length - a.k.length);
    const findEntry = text => { const hay = ` ${norm(text)} `; const hit = keys.find(x => hay.includes(x.k)); return hit && hit.e; };
    for (const l of pending()) { const e = findEntry(`${l.title} ${folderTail(l.folder)}`); if (e) placed.set(l, { e, by: 'name' }); }
    // Folder evidence: which franchises the videos of each folder went to, with the first word of their names, so the
    // episodes next to (or above) a franchise's Extras folder join it.
    const fkey = f => `${String(f).split(/[\\/]/).map(norm).join('/')}/`;
    const wordOf = l => stemOf(l.unit.name).split(' ')[0];
    const near = new Map(); // folder key -> Map(entry -> Set(first words))
    for (const [l, { e }] of placed) {
        if (l.kind !== 'videos' || !l.unit.folder) continue;
        const m = near.get(fkey(l.unit.folder)) || near.set(fkey(l.unit.folder), new Map()).get(fkey(l.unit.folder));
        (m.get(e) || m.set(e, new Set()).get(e)).add(wordOf(l));
    }
    const byFolder = l => {
        const word = l.unit.folder && wordOf(l);
        if (!word) return null;
        const k = fkey(l.unit.folder);
        const around = new Map(); // franchises in this folder, the folders below it and the folders above it
        for (const [fk, m] of near) {
            if (!fk.startsWith(k) && !k.startsWith(fk)) continue;
            for (const [e, words] of m) { const w = around.get(e) || around.set(e, new Set()).get(e); words.forEach(x => w.add(x)); }
        }
        if (around.size !== 1) return null; // nothing near, or several franchises (a download folder): no evidence
        const [[e, words]] = around;
        return words.has(word) ? e : null;
    };
    for (const l of pending()) if (l.kind === 'videos') { const e = byFolder(l); if (e) placed.set(l, { e, by: 'folder' }); }

    // b. Closed pick: only the files of "mixed" lines, and everything left when the list has an entry the map never saw.
    const filedOf = l => (l.kind === 'series' ? l.s.franchise : l.kind === 'album' ? l.album.franchise : '') || '';
    const hasAdded = list.some(e => !e.lines || !e.lines.size);
    const toPick = pending().filter(l => (l.sub || hasAdded) && !filedOf(l));
    if (toPick.length && list.length) {
        const batches = chunk(toPick, PICK_BATCH);
        ctx.steps += batches.length;
        const results = await pool(batches, async b => { tick('Sorting into the list'); return askPick(client, b, list, rules); });
        batches.forEach((b, bi) => { for (const [i, k] of Object.entries(results[bi])) placed.set(b[i], { e: list[k], by: 'ai' }); });
    }

    // What each franchise holds. A filed line stays where it is: in the same franchise it is "already" (no change).
    const parts = new Map(list.map(e => [e, { series: [], clips: [], albums: [], tracks: [] }]));
    const existing = new Set(list.filter(e => e.existing));
    const already = new Map(list.map(e => [e, 0]));
    const placedAlbums = new Set();
    for (const l of work) {
        const hit = placed.get(l);
        if (!hit) continue;
        const filed = filedOf(l);
        if (filed) { if (keysOf(hit.e).has(norm(filed))) { existing.add(hit.e); already.set(hit.e, already.get(hit.e) + 1); } continue; }
        const p = parts.get(hit.e);
        const to = { series: p.series, videos: p.clips, album: p.albums, tracks: p.tracks }[l.kind];
        to.push({ l, by: hit.by });
        if (l.kind === 'album') placedAlbums.add(l.album);
    }

    // c. Shape: one question per franchise that has loose videos, 2+ series or 4+ albums; it sees the whole franchise.
    const jobs = [];
    for (const e of list) {
        const p = parts.get(e);
        if (!(p.clips.length >= 1 || p.series.length >= 2 || p.albums.length >= 4)) continue;
        const all = [...p.series.map(x => ['series', x.l]), ...p.clips.map(x => ['clips', x.l]), ...p.albums.map(x => ['albums', x.l])];
        for (const part of chunk(all, SHAPE_PARTS)) jobs.push({ e, parts: { series: part.filter(x => x[0] === 'series').map(x => x[1]), clips: part.filter(x => x[0] === 'clips').map(x => x[1]), albums: part.filter(x => x[0] === 'albums').map(x => x[1]) } });
    }
    ctx.steps += jobs.length;
    const answers = await pool(jobs, async j => { tick(`Sorting ${j.e.name}`); return askShape(client, j.e, j.parts, rules); });
    const shaped = new Map();
    let unsure = 0;
    jobs.forEach((j, k) => {
        const r = answers[k];
        const s = shaped.get(j.e) || shaped.set(j.e, { seasons: new Map(), clips: new Map(), sections: [] }).get(j.e);
        j.parts.series.forEach((l, i) => { if (r.seasons[i]) s.seasons.set(l, r.seasons[i]); });
        j.parts.clips.forEach((l, i) => { if (r.clips[i]) s.clips.set(l, r.clips[i]); });
        for (const sec of r.sections) s.sections.push({ name: sec.name, albums: sec.albums.map(i => j.parts.albums[i]) });
        unsure += r.unsure;
    });

    const propOf = new Map();
    for (const e of list) {
        const p = parts.get(e);
        const sh = shaped.get(e);
        const prop = blank(`franchise:${e.id}`, 'franchise', { name: e.name, aliases: e.aliases || [], tag: e.tag || '', kind: e.kind || 'franchise', existing: existing.has(e) });
        for (const { l, by } of p.series) {
            const season = sh && sh.seasons.get(l);
            prop.series.push({ title: l.s.title, count: l.s.count || 1, keys: l.s.keys, ...(season ? { season } : {}), by });
        }
        for (const { l, by } of p.clips) {
            const ans = sh && sh.clips.get(l);
            const many = new Set(l.unit.same.map(f => f.name)).size > 1;
            for (const f of l.unit.same) {
                // One answer for a group: a file whose own name says OVA / movie / opening is sorted by its name.
                // No answer at all: the name decides; no clear kind stays loose, never guessed to be a clip.
                const kind = ans ? (ans.kind ? (many && kindFromName(f.name)) || ans.kind : '') : kindFromName(f.name, f.folder);
                if (!kind) { unsure += 1; continue; }
                const season = kind === 'episode' && ans && ans.season;
                prop.clips.push({ path: lower(f.path), name: f.name, kind, ...(season ? { season } : {}), ...(f.top ? { top: f.top } : {}), by });
            }
        }
        const order = [];
        if (sh) for (const sec of sh.sections) order.push(sec.name);
        for (const { l } of p.albums) {
            const sec = sh && sh.sections.find(s => s.albums.includes(l));
            prop.albumList.push({ title: l.album.title, paths: l.album.paths, ...(sec ? { section: sec.name } : {}) });
        }
        prop.sections = order;
        propOf.set(e, prop);
    }
    // d. Albums made from loose tracks join the franchise their tracks line went to.
    const pathEntry = new Map();
    for (const [e, p] of parts) for (const { l } of p.tracks) for (const f of l.unit.same) pathEntry.set(lower(f.path), e);
    for (const ap of st.byId.values()) {
        if (ap.type !== 'album') continue;
        const votes = new Map();
        for (const t of ap.tracks) { const e = pathEntry.get(t.path); if (e) votes.set(e, (votes.get(e) || 0) + 1); }
        const best = [...votes].sort((a, b) => b[1] - a[1])[0];
        if (best) propOf.get(best[0]).albumList.push({ title: ap.name, paths: ap.tracks.map(t => t.path) });
    }

    if (st.checkingAlbums) { ctx.progress({ step: ctx.step, steps: ctx.steps, label: 'Checking albums on MusicBrainz' }); await st.checking; }
    throwIfCancelled(ctx.signal);
    // One-part rule: a franchise that is one series, one album or one kind of loose video is a plain group; a lone new album stands alone.
    const proposals = [];
    for (const prop of propOf.values()) {
        const onlyAlbum = prop.albumList.length === 1 && !prop.series.length && !prop.clips.length;
        const oneSeries = prop.series.length === 1 && !prop.clips.length && !prop.albumList.length;
        const oneKind = !prop.series.length && !prop.albumList.length && prop.clips.length > 0 && new Set(prop.clips.map(c => c.kind)).size === 1;
        if (!sizeOf(prop) || (onlyAlbum && !prop.existing)) continue;
        if (onlyAlbum || oneSeries || oneKind) prop.kind = 'group';
        prop.franchise = prop.kind === 'franchise';
        finish(prop, input);
        if (prop.videos >= 3 || prop.albums >= 2 || prop.existing) proposals.push(Object.assign(prop, { low: false, checked: null }));
    }
    for (const p of st.byId.values()) finish(p, input);
    for (const p of st.byId.values()) {
        if (!((p.type === 'album' && (p.tracks.length >= MIN_GROUP || p.regroup)) || (p.type === 'pack' && p.sounds.length >= MIN_GROUP))) continue;
        const checked = st.checks.has(p.id) ? st.checks.get(p.id) : null;
        // A group that took a big part of everything asked is most likely a catch-all under another name: left unticked.
        const placedN = p.type === 'album' ? p.tracks.length : p.sounds.length;
        const of = p.type === 'album' ? st.sent.track.size : st.sent.sound.size;
        const big = !p.regroup && placedN > 200 && placedN > 0.4 * of;
        // "low": the AI said it was guessing for at least half of the files.
        proposals.push(Object.assign(p, { low: (p.count > 0 && p.guesses * 2 >= p.count) || checked === false || big, checked }, big ? { big: true } : {}));
    }
    ctx.progress({ step: ctx.steps, steps: ctx.steps, label: 'Done' });
    const themes = { ...st.themes };
    const themeFiles = { ...st.themeFiles };
    for (const n of Object.keys(themes)) if (themes[n] < MIN_GROUP) { delete themes[n]; delete themeFiles[n]; } // a tag on one or two sounds is noise
    const touched = new Set([...st.touched, ...placedAlbums]);
    // What a run left alone (the dialog shows it, so a re-run is never a silent empty result).
    const left = {
        albumsChecked: map.albums.length,
        albumsKept: map.albums.filter(a => !touched.has(a) && !a.mine).length,
        albumsMine: map.albums.filter(a => a.mine).length,
        albumsOver: map.scope === 'video' ? 0 : Math.max(0, (input.albums || []).length - map.albums.length),
    };
    return { proposals, unsure, themes, themeFiles, skipped: 0, alreadyAsked: 0, left, asked: [] };
}

// "Fix albums": only the album fixes (renames, duplicate folders, discs, mixed albums). Never makes franchises. -> { proposals, left }
async function fixAlbums(client, input, { onProgress = () => {}, signal = null, notes = '', rules = null } = {}) {
    const ctx = { client: limited(client, notes, signal), rules, signal, step: 0, steps: 0, failed: null, progress: onProgress };
    ctx.tick = label => { if (ctx.failed) throw ctx.failed; throwIfCancelled(ctx.signal); onProgress({ step: ctx.step, steps: ctx.steps, label }); ctx.step += 1; };
    const albums = albumsOf(input);
    const st = await repairAlbums(ctx, albums);
    const proposals = [];
    for (const p of st.byId.values()) {
        finish(p, input);
        if (p.type === 'album' && (p.tracks.length >= MIN_GROUP || p.regroup)) proposals.push(Object.assign(p, { low: false, checked: null }));
    }
    onProgress({ step: ctx.steps, steps: ctx.steps, label: 'Done' });
    return { proposals, left: { albumsChecked: albums.length, albumsKept: albums.length - st.touched.size, albumsMine: albums.filter(a => a.mine).length, albumsOver: Math.max(0, (input.albums || []).length - albums.length) } };
}

// The list as the user edited it: [{ id?, name, kind, aliases?, removed? }] -> entries for sortOrganize.
// Names are cleaned, entries with the same name or an alias in common merge (lines union), unknown ids are ignored, at most 300 rows.
function cleanList(edited, mapList) {
    const byId = new Map(mapList.map(e => [e.id, e]));
    const out = [];
    let n = 0;
    for (const row of Array.isArray(edited) ? edited.slice(0, 300) : []) {
        if (!row || row.removed) continue;
        const base = row.id ? byId.get(row.id) : null;
        if (row.id && !base) continue;
        const name = named(row.name, 120);
        if (!name) continue;
        const aliases = (Array.isArray(row.aliases) ? row.aliases : []).map(a => clean(a, 120)).filter(Boolean).slice(0, 10);
        const e = { id: base ? base.id : `new${n++}`, name, aliases: [...new Set([...(base ? base.aliases || [] : []), ...aliases])], tag: base ? base.tag : '', kind: row.kind === 'group' ? 'group' : 'franchise', existing: !!(base && base.existing), lines: new Set(base ? base.lines : []) };
        const twin = out.find(o => { const k = keysOf(o); return [...keysOf(e)].some(x => k.has(x)); });
        if (twin) { e.lines.forEach(i => twin.lines.add(i)); twin.aliases = [...new Set([...twin.aliases, ...e.aliases])]; twin.existing = twin.existing || e.existing; } else out.push(e);
    }
    return out;
}

// Until the dialog has its own list step: map, accept the list as it is, sort.
async function planOrganize(client, input, opts = {}) {
    const map = await mapOrganize(client, input, opts);
    return sortOrganize(map, map.list);
}


// The review list of a proposal: its lines per kind; a show's episodes are split into the seasons they will land in
// (the same helper the cards use), not one "Episodes" row.
function treeOf(p, input = {}) {
    const rows = Object.entries(p.lines).map(([label, list]) => ({ label, count: list.length, ...sample(list, 60) }));
    const eps = p.type === 'franchise' ? p.clips.filter(c => c.kind === 'episode') : [];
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
    if ((p.type === 'franchise' && p.kind) || p.tag) {
        const k = showKey(nm);
        const prev = (over.groupMeta || {})[k];
        if (k && !(prev && prev.mine)) over.groupMeta = { ...(over.groupMeta || {}), [k]: { name: nm, ...(p.type === 'franchise' && p.kind ? { type: p.kind } : prev && prev.type ? { type: prev.type } : {}), ...(p.tag ? { tag: p.tag } : prev && prev.tag ? { tag: prev.tag } : {}), ...(prev && prev.sections ? { sections: prev.sections } : {}) } };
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
    album: [['tracks', x => x.name]],
    pack: [['sounds', (x, p) => p.soundNames[x] || baseName(x)]],
    franchise: [['series', x => x.title], ['clips', x => x.name], ['albumList', x => x.title]],
};
const itemNames = p => (ITEMS[p.type] || []).flatMap(([k, nameOf]) => p[k].map(x => nameOf(x, p)));

function refinePrompt(proposals, text) {
    const list = proposals.slice(0, REFINE_MAX).map((p, i) => {
        const eg = itemNames(p).slice(0, 5).map(n => `"${clean(n, 60)}"`).join(', ');
        return `${i + 1}. [${p.type}] "${p.name}" (${p.count})${eg ? ` e.g. ${eg}` : ''}`;
    }).join('\n');
    return 'An AI grouped a personal media library. These are the proposed groups (franchise = one work with its videos and soundtrack albums, album = music tracks, pack = sound effects):\n' +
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

module.exports = { stemOf, unitsOf, DEFAULT_RULES, MIN_GROUP, organizeInfo, isCatchAll, finish, refinePrompt, askRefine, refinePlan, withNotes, askAlbumSet, dedupe, moveInOverrides, mapOrganize, sortOrganize, fixAlbums, cleanList, mapLines, askMap, askPick, askShape, askAlbums, askPacks, planOrganize, proposeOrganization, applyProposal, removeFromOverrides, stripProfile, WHAT_IS_SENT, chunk, BATCH };
