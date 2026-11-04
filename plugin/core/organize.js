// "Organize with AI": the AI is asked which of your series, clips, loose tracks and loose sounds belong
// together. It answers with NAMES only (a show, an album, a pack); the panel then shows them as one card.
// No file is ever moved, renamed or written (tests/ai_never_reorganizes.test.js): the answers are kept as
// settings (groupOverrides) and applied when the cards are built (core/foldergroups.js).

// Entries go to the AI numbered, so the answer can't name a file that isn't there.
const BATCH = 60;

function chunk(list, n = BATCH) {
    const out = [];
    for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
    return out;
}

const clean = (s, max = 80) => String(s || '').replace(/["*`#]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);

function parseObject(text) {
    const m = String(text || '').match(/\{[\s\S]*\}/);
    if (!m) return {};
    try { const o = JSON.parse(m[0]); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

// series: [{ title, count }]; clips: [{ name, folder }].
// -> { shows: [{ name, members: [series index] }], clips: { clip index: show name } }
async function askShows(client, series, clips) {
    const sList = series.map((s, i) => `${i + 1}. "${s.title}" (${s.count} videos${s.folder ? `, folder: ${s.folder}` : ''})`).join('\n');
    const cList = clips.map((c, i) => `c${i + 1}. "${c.name}"${c.folder ? ` (folder: ${c.folder})` : ''}`).join('\n');
    const text = 'These are folders of TV shows / anime / films and loose video files in a video editor\'s library. The editor wants everything of one franchise in ONE place.\n\n' +
        `Series folders:\n${sList || '(none)'}\n\nLoose videos:\n${cList || '(none)'}\n\n` +
        'The folder paths show how the editor organized their files, so use them as strong evidence: a folder named after a show (or holding its seasons or parts) marks everything inside as that show, and sub-folders such as "Openings", "Intros", "Outros", "OP/ED", "Extras", "Movies" or "OVA" hold the material of that show. ' +
        '1) Entries of the series list that belong to the same franchise (every season, part such as "Part 6", spin-off, OVA, movie, spelling or abbreviation) go together under the franchise\'s usual English title. ' +
        '2) A loose video that belongs to a franchise gets that franchise\'s title and a kind: "episode" (a regular episode), "ova" (OVA / OAD / special / extra), "movie", or "clip" (trailer, scene, AMV or fan edit, often from YouTube). Openings, endings, intros and outros of a show are "clip" of that show. Leave out any video you are not sure about. ' +
        'Answer with a JSON object only: {"shows":[{"name":"Franchise title","series":[1,2]}],"clips":{"c1":{"show":"Franchise title","kind":"ova"}}}. A franchise with only one series entry can be left out of "shows".';
    const answer = parseObject(await client.ask(text, null, 1500));
    const shows = [];
    for (const s of Array.isArray(answer.shows) ? answer.shows : []) {
        const members = (Array.isArray(s.series) ? s.series : []).map(n => Number(n) - 1).filter(i => Number.isInteger(i) && i >= 0 && i < series.length);
        const name = clean(s.name);
        if (name && members.length) shows.push({ name, members: [...new Set(members)] });
    }
    const out = {};
    const kinds = {};
    for (const [k, v] of Object.entries(answer.clips && typeof answer.clips === 'object' ? answer.clips : {})) {
        const i = Number(String(k).replace(/^c/i, '')) - 1;
        const name = clean(v && typeof v === 'object' ? v.show : v); // a plain name (older answers) still works
        if (!name || !Number.isInteger(i) || i < 0 || i >= clips.length) continue;
        out[i] = name;
        const kind = v && typeof v === 'object' ? String(v.kind || '').toLowerCase() : '';
        if (['episode', 'ova', 'movie', 'special', 'clip'].includes(kind)) kinds[i] = kind;
    }
    return { shows, clips: out, kinds };
}

// tracks: [{ name, artist, title, folder }] -> { index: { album, artist } }. The album a track is really on
// (game and anime soundtracks too), judged from everything known about it, not from the file name alone.
async function askAlbums(client, tracks) {
    const list = tracks.map((t, i) => `${i + 1}. "${t.title || t.name}"${t.artist ? ` by ${t.artist}` : ''}${t.name && t.title && t.name !== t.title ? ` (file: ${t.name})` : ''}${t.folder ? ` (folder: ${t.folder})` : ''}`).join('\n');
    const text = `These music tracks have no album information:\n${list}\n\n` +
        'For each track whose album you know (including game, anime and film soundtracks), give the album title and the album artist. Leave out tracks you are not sure about. ' +
        'Answer with a JSON object only, like {"1":{"album":"Album title","artist":"Artist"}}.';
    const answer = parseObject(await client.ask(text, null, 1500));
    const out = {};
    for (const [k, v] of Object.entries(answer)) {
        const i = Number(k) - 1;
        const album = v && clean(v.album, 120);
        if (album && Number.isInteger(i) && i >= 0 && i < tracks.length) out[i] = { album, artist: clean(v.artist, 120) };
    }
    return out;
}

// sounds: [{ name, folder }] -> { index: pack name }. Sound effects that come from one library or pack.
async function askPacks(client, sounds) {
    const list = sounds.map((s, i) => `${i + 1}. "${s.name}"${s.folder ? ` (folder: ${s.folder})` : ''}`).join('\n');
    const text = `These are sound effect files in a video editor's library:\n${list}\n\n` +
        'Group the ones that clearly belong together (one sound pack, one game, one theme such as "Footsteps" or "UI clicks") under a short pack name. ' +
        'Leave out files that belong to no group of two or more. Answer with a JSON object only, mapping each number to its pack name, like {"1":"Sci-fi UI","2":"Sci-fi UI"}.';
    const answer = parseObject(await client.ask(text, null, 1500));
    const out = {};
    for (const [k, v] of Object.entries(answer)) {
        const i = Number(k) - 1;
        const name = clean(v);
        if (name && Number.isInteger(i) && i >= 0 && i < sounds.length) out[i] = name;
    }
    return out;
}

module.exports = { askShows, askAlbums, askPacks, chunk, BATCH };
