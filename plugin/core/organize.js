// "Organize with AI": the AI is asked which of your series, clips, loose tracks and loose sounds belong
// together. It answers with NAMES only (a show, an album, a pack); the panel then shows them as one card.
// No file is ever moved, renamed or written (tests/ai_never_reorganizes.test.js): the answers are kept as
// settings (groupOverrides) and applied when the cards are built (core/foldergroups.js).

const { throwIfCancelled } = require('./cancel');

// File and folder PATHS go to the AI, and they can hold the user's name: C:\Users\Name\x -> ~\x
const stripProfile = s => String(s || '').replace(/^(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/]+/i, '~');
const WHAT_IS_SENT = 'Only file names and folder names (without your user name) go to your AI. Nothing is moved, renamed or uploaded.';

// Entries go to the AI numbered, so the answer can't name a file that isn't there.
const BATCH = 40;
const CLIP_BATCH = 60; // loose videos per question
const MUSIC_BATCH = 100; // tracks and sounds are one short line each: bigger batches repeat the rules text less often
const PARALLEL = 4; // questions in flight at once, all types together (the SDKs retry on a rate limit)
const SLOW = 240000; // a long answer from a slow or local model can take minutes: the client's usual 60 s is too short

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
    franchises: 'You organize a personal music library. Find the albums that belong to ONE franchise (the soundtracks of one game series, anime, show or film series) and give the franchise its usual English title. Only group albums that clearly belong together; leave out everything else. A franchise needs at least 3 albums.',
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
        'Kinds: "episode" is a normal numbered episode (a number in the name, S01E05, "Episode 5", or it sits in a season folder); "clip" is ONLY a trailer, opening/ending, scene, AMV or fan edit that says so; a plain numbered file is an episode, never a clip. ' +
        'Answer with a JSON object only: {"shows":[{"name":"Franchise title","aliases":["JJBA"],"series":[1,2],"seasons":{"2":{"number":2,"title":"Subtitle"}}}],"clips":{"c1":{"show":"Franchise title","kind":"ova","sure":true}}}. Set "sure":false when you are guessing the franchise. A franchise with only one series entry can be left out of "shows", unless that entry is a numbered season of a longer franchise (then list it, so it gets its season). ' +
        '"seasons" is keyed by the series entry\'s number: {"3":{"number":5,"title":"Stone Ocean"}}.';
}

// series: [{ title, count }]; clips: [{ name, folder }]; known: franchise names an earlier batch already used.
// -> { shows: [{ name, members: [series index] }], clips: { clip index: show name }, kinds: { clip index: kind }, unsure: count }
// A video with no clear kind is left out (it stays where it is), never guessed to be a clip.
async function askShows(client, series, clips, known = [], rules = null) {
    const sList = series.map((s, i) => `${i + 1}. "${s.title}" (${s.count} videos${s.folder ? `, folder: ${stripProfile(s.folder)}` : ''})`).join('\n');
    const cList = clips.map((c, i) => `c${i + 1}. "${c.name}"${c.folder ? ` (folder: ${stripProfile(c.folder)})` : ''}`).join('\n');
    const text = showsPrompt(sList, cList, known, rules);
    const answer = parseObject(await client.ask(text, null, Math.max(1500, 800 + clips.length * 35 + series.length * 30)));
    const shows = [];
    for (const s of Array.isArray(answer.shows) ? answer.shows : []) {
        const members = (Array.isArray(s.series) ? s.series : []).map(n => Number(n) - 1).filter(i => Number.isInteger(i) && i >= 0 && i < series.length);
        const name = clean(s.name);
        const seasons = {};
        for (const [k, v] of Object.entries(s.seasons && typeof s.seasons === 'object' ? s.seasons : {})) {
            const i = Number(k) - 1, n = Number(v && v.number);
            if (members.includes(i) && Number.isInteger(n) && n >= 1 && n <= 99) seasons[i] = { n, title: clean(v.title, 80) };
        }
        const aliases = (Array.isArray(s.aliases) ? s.aliases : []).map(a => clean(a)).filter(Boolean).slice(0, 12);
        if (name && members.length) shows.push({ name, aliases, members: [...new Set(members)], seasons });
    }
    const out = {};
    const kinds = {};
    const guess = {};
    let unsure = 0;
    for (const [k, v] of Object.entries(answer.clips && typeof answer.clips === 'object' ? answer.clips : {})) {
        const i = Number(String(k).replace(/^c/i, '')) - 1;
        const name = clean(v && typeof v === 'object' ? v.show : v);
        if (!name || !Number.isInteger(i) || i < 0 || i >= clips.length) continue;
        const kind = v && typeof v === 'object' ? String(v.kind || '').toLowerCase() : '';
        if (!['episode', 'ova', 'movie', 'special', 'clip'].includes(kind)) { unsure += 1; continue; } // unsure or no kind: stays ungrouped
        out[i] = name;
        // The AI calls plain numbered files "clip" too often: a name that reads like an episode wins over that.
        const hint = kind === 'clip' ? kindFromName(clips[i].name, clips[i].folder) : '';
        kinds[i] = hint && hint !== 'clip' ? hint : kind;
        if (v && typeof v === 'object' && v.sure === false) guess[i] = true;
    }
    return { shows, clips: out, kinds, guess, unsure };
}

function albumsPrompt(list, rules = null) {
    return `${rulesOf(rules, 'tracks')}\n\nTracks without album information:\n${list}\n\n` +
        'Answer with a JSON object only, like {"1":{"album":"Album title","artist":"Artist","sure":true}}. Set "sure":false when you are guessing.';
}

// tracks: [{ name, artist, title, folder }] -> { index: { album, artist } }. The album a track is really on
// (game and anime soundtracks too), judged from everything known about it, not from the file name alone.
async function askAlbums(client, tracks, rules = null) {
    const list = tracks.map((t, i) => `${i + 1}. "${t.title || t.name}"${t.artist ? ` by ${t.artist}` : ''}${t.name && t.title && t.name !== t.title ? ` (file: ${t.name})` : ''}${t.folder ? ` (folder: ${stripProfile(t.folder)})` : ''}`).join('\n');
    const text = albumsPrompt(list, rules);
    const answer = parseObject(await client.ask(text, null, Math.max(1500, 300 + tracks.length * 45)));
    const out = {};
    for (const [k, v] of Object.entries(answer)) {
        const i = Number(k) - 1;
        const album = v && clean(v.album, 120);
        if (album && Number.isInteger(i) && i >= 0 && i < tracks.length) out[i] = { album, artist: clean(v.artist, 120), guess: v.sure === false };
    }
    return out;
}

function packsPrompt(list, rules = null) {
    return `${rulesOf(rules, 'sounds')}\n\nSound files:\n${list}\n\n` +
        'Answer with a JSON object only: {"packs":{"1":"Sci-fi UI Kit","2":"Sci-fi UI Kit"},"themes":{"3":"Footsteps","4":"Footsteps"}}.';
}

// sounds: [{ name, folder }] -> { index: pack name }. Only REAL packs (one sound library, game or product).
// A theme such as "Footsteps" is a tag, not a pack: it comes back as the non-enumerable `themes` (name -> count).
async function askPacks(client, sounds, rules = null) {
    const list = sounds.map((s, i) => `${i + 1}. "${s.name}"${s.folder ? ` (folder: ${stripProfile(s.folder)})` : ''}`).join('\n');
    const text = packsPrompt(list, rules);
    const answer = parseObject(await client.ask(text, null, Math.max(1500, 300 + sounds.length * 20)));
    const flat = !answer.packs && !answer.themes; // a plain {"1":"name"} answer is read as packs
    const read = obj => {
        const out = {};
        for (const [k, v] of Object.entries(obj && typeof obj === 'object' ? obj : {})) {
            const i = Number(k) - 1;
            const name = clean(v);
            if (name && Number.isInteger(i) && i >= 0 && i < sounds.length) out[i] = name;
        }
        return out;
    };
    const out = read(flat ? answer : answer.packs);
    const themes = {};
    const themeFiles = {};
    for (const [i, name] of Object.entries(read(answer.themes))) { themes[name] = (themes[name] || 0) + 1; (themeFiles[name] = themeFiles[name] || []).push(Number(i)); }
    Object.defineProperty(out, 'themes', { value: themes, enumerable: false });
    Object.defineProperty(out, 'themeFiles', { value: themeFiles, enumerable: false });
    return out;
}

function franchisesPrompt(list, rules = null) {
    return `${rulesOf(rules, 'franchises')}\n\nAlbums:\n${list}\n\n` +
        'Answer with a JSON object only: {"franchises":[{"name":"Franchise title","albums":[1,2,3]}]}.';
}

// albums: [{ title, artist }] -> [{ name, members: [album index] }]. Soundtrack albums of one franchise (a game, anime or
// series) go under its usual title; only the album titles and artists are sent.
async function askFranchises(client, albums, rules = null) {
    const list = albums.map((a, i) => `${i + 1}. "${a.title}"${a.artist ? ` by ${a.artist}` : ''}`).join('\n');
    const text = franchisesPrompt(list, rules);
    const answer = parseObject(await client.ask(text, null, 1500));
    const out = [];
    for (const f of Array.isArray(answer.franchises) ? answer.franchises : []) {
        const members = (Array.isArray(f.albums) ? f.albums : []).map(n => Number(n) - 1).filter(i => Number.isInteger(i) && i >= 0 && i < albums.length);
        const name = clean(f.name);
        if (name && members.length) out.push({ name, members: [...new Set(members)] });
    }
    return out;
}

// What Organize sends, with a placeholder where the file names go: shown before it starts.
function organizeInfo() {
    return { sent: WHAT_IS_SENT, rules: { ...DEFAULT_RULES } };
}

const norm = s => String(s || '').toLowerCase().replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
const lower = p => String(p).toLowerCase();
const KIND_LABEL = { episode: 'Episodes', ova: 'OVAs and specials', special: 'OVAs and specials', movie: 'Movies', clip: 'Clips' };
const addLine = (p, kind, text) => { const k = KIND_LABEL[kind] || 'Clips'; (p.lines[k] = p.lines[k] || []).push(text); };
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

// Asks the AI batch by batch and returns what it WOULD do, changing nothing:
// { proposals: [{ id, type: 'show'|'album'|'pack', name, artist, items, more, count, shows, clips, tracks, sounds }], unsure, themes }
// A proposal keeps the references it needs (series keys, file paths) so applyProposal can write it later under any name.
// A franchise spanning several batches ends up as ONE proposal: later batches are told the names used so far, and
// names that differ only in spelling or punctuation are merged.
// input: the result of organizeInput; scope: 'all' | 'video' | 'music'. onProgress({ step, steps, label }); signal: AbortSignal.
// checkAlbum(album, artist) (optional) -> true / false / null: does the album exist (MusicBrainz)? false marks the proposal "check this".
async function planOrganize(client, input, { scope = 'all', onProgress = () => {}, signal = null, batch = BATCH, maxBatches = Infinity, checkAlbum = null, asked = null, notes = '', rules = null } = {}) {
    const extra = String(notes || '').trim().slice(0, 2000);
    const inner = client;
    let active = 0;
    const waiting = [];
    // At most PARALLEL questions in flight in total, whatever mix of videos, music and sounds is running.
    client = { ask: async (t, img, n, o) => {
        if (active >= PARALLEL) await new Promise(res => waiting.push(res));
        active += 1;
        try {
            return await inner.ask(extra ? `${t}

The user's own instructions (they win over the rules above): ${extra}` : t, img, n, { ...o, timeout: SLOW });
        } finally { active -= 1; const w = waiting.shift(); if (w) w(); }
    } };
    const video = scope !== 'music';
    const music = scope !== 'video';
    const series = video ? input.series.slice(0, 400) : [];
    const seriesBatches = series.length >= 2 ? chunk(series, 60) : []; // every series folder is asked about, not just the first ones
    // Files the AI already answered about (even by leaving them out) are not sent again; identical entries are sent once.
    const fresh = f => !asked || !asked.has(lower(f.path));
    const uClips = dedupe(input.clips.filter(fresh), c => norm(`${c.name}|${c.folder}`));
    const uTracks = dedupe(input.tracks.filter(t => !t.hasAlbum && fresh(t)), t => norm(`${t.title || t.name}|${t.artist}|${t.folder}`));
    const uSounds = dedupe(input.sounds.filter(fresh), t => norm(`${t.name}|${t.folder}`));
    const cBatch = batch === BATCH ? CLIP_BATCH : batch;
    const clipBatches = video ? chunk(uClips, cBatch).slice(0, maxBatches) : [];
    const mBatch = batch === BATCH ? MUSIC_BATCH : batch; // a caller that sets its own batch size keeps it
    const allTracks = music ? chunk(uTracks, mBatch) : [];
    const allSounds = music ? chunk(uSounds, mBatch) : [];
    const trackBatches = allTracks.slice(0, maxBatches);
    const soundBatches = allSounds.slice(0, maxBatches);
    // Files that were not asked about this run (only when a caller sets maxBatches; by default every file is asked about, and Cancel stops a long run).
    const skipped = (video ? count(uClips.slice(clipBatches.length * cBatch)) : 0)
        + allTracks.slice(maxBatches).reduce((n, b) => n + count(b), 0) + allSounds.slice(maxBatches).reduce((n, b) => n + count(b), 0);
    const askedNow = new Set(); // lower-case paths this run sent to the AI: kept so the next run asks only about new files
    const albumList = music ? (input.albums || []).slice(0, 150) : [];
    const steps = (video ? Math.max(clipBatches.length, seriesBatches.length) : 0) + trackBatches.length + soundBatches.length + (albumList.length >= 3 ? 1 : 0);
    let step = 0;
    let failed = null;
    const tick = label => { if (failed) throw failed; throwIfCancelled(signal); onProgress({ step, steps, label }); step += 1; };

    const byId = new Map();
    const get = (type, key, init) => { const id = `${type}:${key}`; if (!byId.has(id)) byId.set(id, { id, type, ...init, members: [], shows: [], seasons: [], clips: [], tracks: [], sounds: [], paths: [], albums: 0, guesses: 0, videos: 0, lines: {} }); return byId.get(id); };
    const names = new Map(); // normalised franchise name -> the name used first
    let unsure = 0;
    const themes = {};
    const themeFiles = {}; // theme name -> lower-case paths of the sounds it was named for

    // Videos stay in order (each batch is told the franchise names used so far); music, sounds and the soundtrack
    // franchises don't depend on each other, so they run alongside it (see below).
    const doVideo = async () => {
    const rounds = Math.max(1, clipBatches.length, seriesBatches.length);
    const aliasOf = new Map(); // normalised franchise name -> alias keys the AI (and the initials) gave it
    // Part 1 goes first alone, so every later part is told the franchise names it found; the rest run PARALLEL at a time
    // (each told the names found so far) and are applied in order, so spellings still merge into ONE franchise.
    const hint = new Map();
    const note = (n) => { const k = norm(n); if (k && !hint.has(k)) hint.set(k, n); };
    const askRound = async b => {
        const clips = clipBatches[b] || [];
        const list = seriesBatches[b] || [];
        if (!list.length && !clips.length) return null;
        tick(`Videos, part ${b + 1} of ${rounds}`);
        clips.forEach(u => u.same.forEach(f => askedNow.add(lower(f.path))));
        const r = await askShows(client, list, clips, [...hint.values()], rules);
        r.shows.forEach(m => note(m.name));
        Object.values(r.clips).forEach(note);
        return { r, clips, list };
    };
    const first = video ? await askRound(0) : null;
    const rest = video && first ? await pool(Array.from({ length: rounds - 1 }, (_, i) => i + 1), askRound) : [];
    for (const res of [first, ...rest]) {
        if (!res) continue;
        const { r, clips, list } = res;
        unsure += r.unsure || 0;
        const show = name => { const k = norm(name); if (!names.has(k)) names.set(k, name); return get('show', k, { name: names.get(k) }); };
        for (const m of r.shows) {
            const p = show(m.name);
            aliasOf.set(norm(p.name), [...new Set([...(aliasOf.get(norm(p.name)) || []), ...aliasKeys(p.name, m.aliases)])]);
            for (const i of m.members) {
                const sn = m.seasons && m.seasons[i];
                p.shows.push(...list[i].keys);
                p.videos += list[i].count || 1;
                if (sn) for (const k of list[i].keys) p.seasons.push({ key: k, n: sn.n, title: sn.title });
                const line = `${list[i].title} (${list[i].count} videos)${sn ? ` → Season ${sn.n}${sn.title ? `: ${sn.title}` : ''}` : ''}`;
                p.members.push(line);
                (p.lines['Seasons and series folders'] = p.lines['Seasons and series folders'] || []).push(line);
            }
        }
        for (const [i, name] of Object.entries(r.clips)) {
            const p = show(name);
            for (const f of clips[i].same) {
                p.clips.push({ path: lower(f.path), kind: r.kinds[i] });
                p.videos += 1;
                if (r.guess && r.guess[i]) p.guesses += 1;
                p.members.push(`${clips[i].name} (${r.kinds[i]})`);
                addLine(p, r.kinds[i], clips[i].name);
            }
        }
    }
    // The AI often leaves out series folders and videos that plainly carry a franchise's name or a known abbreviation of it
    // ("JoJo", "JJBA"), or runs out of batches: those join it by name. Longest names first, so "JoJo Part 6" beats "JoJo".
    if (video) {
        const shows = [...byId.values()].filter(p => p.type === 'show');
        const keys = shows.flatMap(p => (aliasOf.get(norm(p.name)) || aliasKeys(p.name)).map(k => ({ p, k: ` ${k} ` })))
            .sort((a, b) => b.k.length - a.k.length);
        const findShow = text => { const hay = ` ${norm(text)} `; const hit = keys.find(x => hay.includes(x.k)); return hit && hit.p; };
        const taken = new Set(shows.flatMap(p => p.shows));
        for (const s of series) {
            if (s.keys.some(k => taken.has(k))) continue;
            const p = findShow(`${s.title} ${stripProfile(s.folder).split(/[\\/]/).slice(-2).join(' ')}`);
            if (!p) continue;
            p.shows.push(...s.keys);
            p.videos += s.count || 1;
            const line = `${s.title} (${s.count} videos)`;
            p.members.push(line);
            (p.lines['Seasons and series folders'] = p.lines['Seasons and series folders'] || []).push(line);
            s.keys.forEach(k => taken.add(k));
        }
        const seen = new Set(shows.flatMap(p => p.clips.map(c => c.path)));
        for (const f of input.clips) {
            const lp = lower(f.path);
            if (seen.has(lp)) continue;
            const p = findShow(`${f.name} ${stripProfile(f.folder).split(/[\\/]/).slice(-2).join(' ')}`);
            if (!p) continue;
            const kind = kindFromName(f.name, f.folder);
            if (!kind) continue; // no clear kind: stays where it is, never guessed to be a clip
            p.clips.push({ path: lp, kind });
            p.videos += 1;
            p.members.push(`${f.name} (${kind})`);
            addLine(p, kind, f.name);
            askedNow.add(lp);
            seen.add(lp);
        }
    }
    };
    // Up to PARALLEL questions in flight at once; answers come back in batch order so the result doesn't depend on timing.
    const pool = async (items, fn) => {
        const out = new Array(items.length);
        let next = 0;
        const worker = async () => { while (next < items.length) { const i = next++; out[i] = await fn(items[i]); } };
        await Promise.all(Array.from({ length: Math.min(PARALLEL, items.length) }, worker));
        return out;
    };
    const doTracks = async () => {
        const results = await pool(trackBatches, async t => {
            tick('Music');
            t.forEach(u => u.same.forEach(f => askedNow.add(lower(f.path))));
            return askAlbums(client, t, rules);
        });
        trackBatches.forEach((t, bi) => {
        const r = results[bi];
        for (const [i, v] of Object.entries(r)) {
            const p = get('album', `${norm(v.album)}|${norm(v.artist)}`, { name: v.album, artist: v.artist });
            for (const f of t[i].same) {
                p.tracks.push({ path: lower(f.path), artist: v.artist });
                if (v.guess) p.guesses += 1;
                p.members.push(f.title || f.name);
                (p.lines.Tracks = p.lines.Tracks || []).push(f.title || f.name);
            }
        }
        });
    };
    const doSounds = async () => {
        const results = await pool(soundBatches, async sb => {
            tick('Sounds');
            sb.forEach(u => u.same.forEach(f => askedNow.add(lower(f.path))));
            return askPacks(client, sb, rules);
        });
        soundBatches.forEach((sb, bi) => {
        const r = results[bi];
        for (const [i, name] of Object.entries(r)) { const p = get('pack', norm(name), { name }); for (const f of sb[i].same) { p.sounds.push(lower(f.path)); p.members.push(f.name); (p.lines.Sounds = p.lines.Sounds || []).push(f.name); } }
        for (const [name, n] of Object.entries(r.themes || {})) themes[name] = (themes[name] || 0) + n;
        for (const [name, paths] of Object.entries(r.themeFiles || {})) themeFiles[name] = [...(themeFiles[name] || []), ...paths.flatMap(i => sb[i].same.map(f => lower(f.path)))];
        });
    };
    const doFranchises = async () => {
        if (albumList.length < 3) return;
        tick('Soundtrack franchises');
        for (const f of await askFranchises(client, albumList, rules)) {
            if (f.members.length < 3) continue; // fewer than 3 albums is not worth a folder
            const p = get('franchise', norm(f.name), { name: f.name });
            for (const i of f.members) { p.paths.push(...albumList[i].paths); p.albums += 1; p.members.push(albumList[i].title); (p.lines.Albums = p.lines.Albums || []).push(albumList[i].title); }
        }
    };
    // One failed or cancelled question stops the others at their next step instead of letting them keep asking.
    await Promise.all([video && doVideo(), doTracks(), doSounds(), doFranchises()].map(p => p && p.catch(e => { failed = failed || e; throw e; })));
    const proposals = [...byId.values()].filter(p => (p.type !== 'show' || p.videos >= 3) && (p.type !== 'album' || p.tracks.length >= MIN_GROUP) && (p.type !== 'pack' || p.sounds.length >= MIN_GROUP) && (p.type !== 'franchise' || p.albums >= 3)).map(p => {
        const count = p.type === 'show' ? p.shows.length + p.clips.length : p.type === 'album' ? p.tracks.length : p.type === 'franchise' ? p.albums : p.sounds.length;
        // "low": the AI said it was guessing for at least half of the files (a show made only of series entries is not a guess).
        const asked = p.type === 'show' ? p.clips.length : count;
        return { ...p, ...sample(p.members), tree: Object.entries(p.lines).map(([label, list]) => ({ label, count: list.length, ...sample(list, 60) })), count, low: asked > 0 && p.guesses * 2 >= asked, checked: null };
    });
    if (checkAlbum) {
        for (const p of proposals.filter(x => x.type === 'album')) {
            throwIfCancelled(signal);
            p.checked = await Promise.resolve(checkAlbum(p.name, p.artist)).catch(() => null);
            if (p.checked === false) p.low = true;
        }
    }
    onProgress({ step: steps, steps, label: 'Done' });
    for (const n of Object.keys(themes)) if (themes[n] < MIN_GROUP) { delete themes[n]; delete themeFiles[n]; } // a tag on one or two sounds is noise
    return { proposals, unsure, themes, themeFiles, skipped, asked: [...askedNow] };
}

// Writes one proposal (under `name`, which the user may have renamed) into the grouping overrides.
function applyProposal(over, p, name = p.name) {
    const nm = clean(name) || p.name;
    for (const k of p.shows) over.shows[k] = nm;
    for (const x of p.seasons || []) { over.seasons = over.seasons || {}; over.seasons[x.key] = { n: x.n, title: x.title }; }
    for (const c of p.clips) { over.clips[c.path] = nm; over.kinds[c.path] = c.kind; }
    for (const t of p.tracks) over.albums[t.path] = { album: nm, artist: t.artist };
    for (const s of p.sounds) over.packs[s] = nm;
    for (const t of p.paths || []) { over.franchise = over.franchise || {}; over.franchise[t] = nm; }
    return over;
}

// "Ungroup this": takes a card's AI decisions back out of the overrides (series keys and lower-case file paths).
function removeFromOverrides(over, { showKeys = [], paths = [] } = {}) {
    const out = { ...over };
    const cut = (k, keys) => { if (!out[k]) return; const o = { ...out[k] }; for (const x of keys) delete o[x]; out[k] = o; };
    cut('shows', showKeys);
    for (const k of ['clips', 'kinds', 'albums', 'packs']) cut(k, paths);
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

module.exports = { DEFAULT_RULES, MIN_GROUP, organizeInfo, askFranchises, dedupe, moveInOverrides, askShows, askAlbums, askPacks, planOrganize, applyProposal, removeFromOverrides, stripProfile, WHAT_IS_SENT, chunk, BATCH };
