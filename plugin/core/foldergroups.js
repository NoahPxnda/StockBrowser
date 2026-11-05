// Albums and series in your folders, from the folder layout and the file names alone (no AI).
// Music folders: Artist / Album / tracks (or Album / tracks; "CD 1" / "Disc 2" folders join their album).
// Other folders: a folder whose subfolders are seasons ("Season 2", "S02", "Staffel 2", "2nd Season")
// is one series; its episodes are numbered from the file names (S02E05, 2x05, "Ep 5", "- 05").
const path = require('path');
const { cleanShowName } = require('./tvinfo');

const SEASON_RES = [
    /\b(?:season|staffel|saison|temporada|stagione|seizoen|series)[\s._-]*(\d{1,3})\b/i,
    /\b(\d{1,2})(?:st|nd|rd|th)[\s._-]+(?:season|staffel)\b/i,
    /^s(\d{1,3})(?![\dE])/i,
    /[\s._-]s(\d{1,2})$/i,
];
const DISC_RE = /^(?:cd|disc|disk)[\s._-]*\d+$/i;

// The season a folder name stands for, or null.
function seasonNumber(name) {
    for (const re of SEASON_RES) {
        const m = re.exec(String(name).trim());
        if (m) return Number(m[1]);
    }
    return null;
}

// { season, episode } from a file name (either may be null).
function episodeNumber(file) {
    const name = path.basename(String(file)).replace(/\.[^.]+$/, '');
    let m = /\bS(\d{1,3})[\s._-]?E(\d{1,4})/i.exec(name) || /(?:^|[^\d])(\d{1,2})x(\d{2,3})(?!\d)/i.exec(name);
    if (m) return { season: Number(m[1]), episode: Number(m[2]) };
    // Release-group tags, resolution and checksums in brackets say nothing about the episode.
    const plain = name.replace(/\[[^\]]*\]|\([^)]*\)/g, ' ');
    m = /\b(?:episode|folge|ep|e)[\s._-]*(\d{1,4})(?!\d)/i.exec(plain) || /\s-\s(\d{1,4})(?:v\d)?(?!\d)/i.exec(plain);
    if (m) return { season: null, episode: Number(m[1]) };
    const nums = [...plain.matchAll(/(?:^|[^\da-z])(\d{1,3})(?![\dp])/gi)].map(x => Number(x[1]));
    return { season: null, episode: nums.length ? nums[nums.length - 1] : null };
}

const byName = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

function sortEpisodes(files) {
    return files.map(f => ({ f, n: episodeNumber(f.path) }))
        .sort((a, b) => (a.n.episode ?? 1e9) - (b.n.episode ?? 1e9) || byName(a.f.name, b.f.name))
        .map(x => x.f);
}

// files: the folder index ({ path, top, kind, name }); typeOf(file): the type set for its folder
// (auto | sound | music | video | image). Returns the groups and which file belongs to which.
// tagsOf(file) (optional): the track's cached tags { album, album_artist, artist }, so tracks lying loose in a
// music folder still form albums (two or more tracks sharing an album name).
// over (your answers and the AI's): shows / clips / kinds / albums / packs / franchise, and your own `single` (files
// taken out of every group) and `nofranchise` (albums kept out of a music franchise). Your answers win over the folder layout.
function groupFiles(files, typeOf, tagsOf = null, over = {}) {
    // "Ungroup" takes a file out of every group, until a later answer (Organize, Move to...) places it again: Ungroup
    // deletes the file's clips / albums / packs answers, so a file that has one AND is single was placed after it.
    const single = over.single || {};
    const placed = p => (over.clips || {})[p] || (over.albums || {})[p] || (over.packs || {})[p];
    if (Object.keys(single).length) files = files.filter(f => { const p = lower(f.path); return !single[p] || placed(p); });
    const albumOver = over.albums || {};
    const groups = [];
    const allSeries = [];
    const member = new Map(); // file path -> group
    const within = (dir, top) => path.resolve(dir).toLowerCase() !== path.resolve(top).toLowerCase();

    // Albums: in Music folders, every folder below the top with tracks in it.
    const albums = new Map();
    const loose = [];
    const byName_ = []; // tracks given an album by name (the AI or you): they leave their folder's album
    for (const f of files) {
        if (f.kind !== 'audio' || typeOf(f) !== 'music') continue;
        if (albumOver[lower(f.path)]) { byName_.push(f); continue; }
        let dir = path.dirname(f.path);
        if (!within(dir, f.top)) { loose.push(f); continue; } // loose tracks right in the music folder
        if (DISC_RE.test(path.basename(dir)) && within(path.dirname(dir), f.top)) dir = path.dirname(dir);
        const id = dir.toLowerCase();
        if (!albums.has(id)) {
            const parent = path.dirname(dir);
            albums.set(id, { type: 'album', kind: 'audio', dir, top: f.top, title: path.basename(dir), artist: within(parent, f.top) ? path.basename(parent) : '', files: [] });
        }
        albums.get(id).files.push(f);
    }
    for (const g of albums.values()) {
        g.files.sort((a, b) => byName(path.relative(g.dir, a.path), path.relative(g.dir, b.path)));
        for (const f of g.files) member.set(f.path, g);
        groups.push(g);
    }

    // Named tracks make an album of any size; loose tracks with album tags need two or more tracks.
    for (const f of byName_) {
        const o = albumOver[lower(f.path)];
        const id = `${f.top}|${String(o.album).toLowerCase()}|${String(o.artist || '').toLowerCase()}`;
        if (!albums.has(`n|${id}`)) {
            const g = { type: 'album', kind: 'audio', virtual: true, dir: f.top, top: f.top, title: o.album, artist: o.artist || '', files: [] };
            albums.set(`n|${id}`, g);
            groups.push(g);
        }
        albums.get(`n|${id}`).files.push(f);
    }
    for (const g of albums.values()) if (g.virtual) { g.files.sort((a, b) => byName(a.name, b.name)); for (const f of g.files) member.set(f.path, g); }
    // Loose tracks with album tags: one album per album name (and artist) with at least two tracks.
    if (tagsOf) {
        const byTag = new Map();
        for (const f of loose) {
            const t = tagsOf(f.path) || {};
            if (!t.album) continue;
            const artist = t.album_artist || '';
            const id = `${f.top}|${String(t.album).toLowerCase()}|${artist.toLowerCase()}`;
            if (!byTag.has(id)) byTag.set(id, { type: 'album', kind: 'audio', virtual: true, dir: f.top, top: f.top, title: t.album, artist: artist || t.artist || '', files: [] });
            byTag.get(id).files.push(f);
        }
        for (const g of byTag.values()) {
            if (g.files.length < 2) continue;
            g.files.sort((a, b) => byName(a.name, b.name));
            for (const f of g.files) member.set(f.path, g);
            groups.push(g);
        }
    }

    // Series: a folder (the top one too) with season folders holding videos.
    const videos = files.filter(f => f.kind === 'video' && ['auto', 'video'].includes(typeOf(f)));
    // A video you or the AI placed by name leaves its folder's series (addClips puts it where it was sent).
    const free = videos.filter(f => !(over.clips || {})[lower(f.path)]);
    const series = new Map();
    for (const f of free) {
        const dir = path.dirname(f.path);
        if (!within(dir, f.top) || seasonNumber(path.basename(dir)) == null) continue;
        const sdir = path.dirname(dir);
        const id = sdir.toLowerCase();
        if (!series.has(id)) series.set(id, { type: 'series', kind: 'video', dir: sdir, top: f.top, title: path.basename(sdir), seasons: new Map() });
    }
    // Every video in a series folder or one folder below it: numbered seasons, and the rest
    // ("Specials", "OVA", loose episodes) as extra seasons after them.
    for (const f of free) {
        const dir = path.dirname(f.path);
        const s = series.get(dir.toLowerCase()) || series.get(path.dirname(dir).toLowerCase());
        if (!s) continue;
        const own = s.dir.toLowerCase() === dir.toLowerCase();
        const sid = own ? '' : dir.toLowerCase();
        if (!s.seasons.has(sid)) {
            const num = own ? null : seasonNumber(path.basename(dir));
            s.seasons.set(sid, { type: 'season', kind: 'video', dir, top: f.top, number: num, series: s, title: num != null ? `Season ${num}` : own ? 'Other episodes' : path.basename(dir), files: [] });
        }
        s.seasons.get(sid).files.push(f);
    }
    for (const s of series.values()) {
        s.seasons = [...s.seasons.values()].sort((a, b) => (a.number ?? 1e9) - (b.number ?? 1e9) || byName(a.title, b.title));
        for (const season of s.seasons) {
            season.files = sortEpisodes(season.files);
            for (const f of season.files) member.set(f.path, season);
        }
        s.files = s.seasons.flatMap(x => x.files);
        allSeries.push(s);
    }

    // Episodes lying loose (no season folders): shows found from the file names alone
    // ("Show Name - S02E05 - Title.mkv"), two or more episodes each, one show per top folder.
    const byShow = new Map();
    for (const f of free) {
        if (member.has(f.path)) continue;
        const name = showFromFile(f.path);
        if (!name) continue;
        const id = `${f.top.toLowerCase()}|${name.toLowerCase()}`;
        if (!byShow.has(id)) byShow.set(id, { name, top: f.top, files: [] });
        byShow.get(id).files.push(f);
    }
    for (const sh of byShow.values()) {
        if (sh.files.length < 2) continue;
        const s = { type: 'series', kind: 'video', virtual: true, dir: sh.top, top: sh.top, title: sh.name, seasons: new Map() };
        for (const f of sh.files) {
            const num = episodeNumber(f.path).season ?? 1;
            if (!s.seasons.has(num)) s.seasons.set(num, { type: 'season', kind: 'video', virtual: true, dir: sh.top, top: sh.top, number: num, series: s, title: `Season ${num}`, files: [] });
            s.seasons.get(num).files.push(f);
        }
        s.seasons = [...s.seasons.values()].sort((a, b) => a.number - b.number);
        for (const season of s.seasons) {
            season.files = sortEpisodes(season.files);
            for (const f of season.files) member.set(f.path, season);
        }
        s.files = s.seasons.flatMap(x => x.files);
        allSeries.push(s);
    }

    const shows = mergeShows(allSeries, over.shows || {}, member, over.seasons || {});
    addClips(shows, videos, member, over.clips || {}, over.kinds || {});
    for (const s of shows) finishSeries(s);
    // A series with fewer than 3 videos is not worth a folder, unless you or the AI named it: its videos stay single.
    const named = new Set([...Object.values(over.shows || {}), ...Object.values(over.clips || {})].map(showKey));
    for (let i = shows.length - 1; i >= 0; i--) {
        const s = shows[i];
        if (s.files.length >= 3 || named.has(showKey(s.title))) continue;
        for (const f of s.files) member.delete(f.path);
        shows.splice(i, 1);
    }
    groups.push(...shows);
    addPacks(files, typeOf, member, groups, over.packs || {});
    addFranchises(groups, over.franchise || {}, over.nofranchise || {});
    return { groups, member };
}

const lower = p => String(p).toLowerCase();
// A show's merge key: the name without parts, seasons, punctuation or quality tags.
const showKey = name => String(cleanShowName(name)).toLowerCase().replace(/['’`]/g, '').replace(/\bpart[\s._-]*\d+\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/^dragon ball (?:z|gt|kai|super|daima|heroes)\b.*$/, 'dragon ball'); // sequels are the same franchise
// What the AI's (or your) answers are kept under: one series folder.
const seriesKey = s => `${lower(s.dir)}|${lower(s.title)}`;

// Series with the same show name (other parts in other folders, or what the AI said belongs together) become one
// series card; each season keeps its own folder. Seasons with the same number are merged into one.
function mergeShows(list, names, member = new Map(), seasonNames = {}) {
    numberSeasons(list, seasonNames);
    const byKey = new Map();
    for (const s of list) {
        const given = names[seriesKey(s)];
        const k = showKey(given || s.title) || seriesKey(s);
        if (!byKey.has(k)) byKey.set(k, { given: '', parts: [] });
        const e = byKey.get(k);
        e.parts.push(s);
        if (given) e.given = given;
    }
    const out = [];
    for (const { given, parts } of byKey.values()) {
        if (parts.length === 1 && !given) { out.push(parts[0]); continue; }
        const biggest = [...parts].sort((a, b) => b.files.length - a.files.length)[0];
        const merged = { type: 'series', kind: 'video', virtual: true, dir: parts.length === 1 ? parts[0].dir : biggest.dir, top: biggest.top, title: given || [...parts].sort((x, y) => x.title.length - y.title.length)[0].title, seasons: [], parts: parts.map(seriesKey), coverDir: biggest.dir };
        // The same season number in two parts is one season (a show split over folders or AI batches).
        const byNumber = new Map();
        for (const p of [...parts].sort((a, b) => b.files.length - a.files.length)) {
            for (const season of p.seasons) {
                const into = season.number != null ? byNumber.get(season.number) : null;
                if (into) {
                    into.files = sortEpisodes([...into.files, ...season.files]);
                    for (const f of season.files) member.set(f.path, into);
                    continue;
                }
                season.series = merged;
                if (season.number != null) byNumber.set(season.number, season);
                merged.seasons.push(season);
            }
        }
        out.push(finishSeries(merged));
    }
    return out;
}

// A series entry that is one season on its own ("Stone Ocean", with no number or just the default "Season 1") gets the
// number the AI gave it: "Season 5: Stone Ocean". Several seasons, or a number other than 1, are left as they are.
function numberSeasons(list, seasonNames) {
    for (const s of list) {
        const info = seasonNames[seriesKey(s)];
        const only = s.seasons.length === 1 ? s.seasons[0] : null;
        if (!info || !only || (only.number != null && only.number !== 1)) continue;
        only.number = info.n;
        only.title = info.title ? `Season ${info.n}: ${info.title}` : `Season ${info.n}`;
    }
}

// A franchise card holds its seasons in three sub-groups, in this order.
const GROUPS = ['Episodes', 'OVA & Movies', 'Clips'];
const EXTRA_RE = /\b(?:ova|oad|ona|movies?|films?|specials?|recaps?|extras?|ncop|nced)\b/i;
// The sub-group a season belongs to: its own mark, else its folder name (an "OVA" folder is not an episode season).
const groupOf = season => season.group || (season.clip ? 'Clips' : season.number == null && EXTRA_RE.test(season.title) ? 'OVA & Movies' : 'Episodes');
// What the AI (or the file name) calls a loose video: episode | ova | movie | special | clip.
const kindOf = (kind, file) => {
    const k = String(kind || '').toLowerCase();
    if (['episode', 'ova', 'movie', 'special', 'clip'].includes(k)) return k;
    return EXTRA_RE.test(path.basename(String(file))) ? 'ova' : 'clip';
};

function finishSeries(s) {
    for (const x of s.seasons) x.group = groupOf(x);
    s.seasons.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || (a.number ?? 1e9) - (b.number ?? 1e9) || byName(a.title, b.title));
    s.files = s.seasons.flatMap(x => x.files);
    return s;
}

// Loose videos that belong to a known franchise (its name is in the file or folder name, or you / the AI said so) go
// into its own sub-groups: "Episodes", "OVA & Movies" or "Clips". Episodes numbered like S02E05 are never clips.
function addClips(shows, videos, member, named, kinds = {}) {
    const keys = shows.map(s => ({ s, k: showKey(s.title) })).filter(x => x.k.length >= 4).sort((a, b) => b.k.length - a.k.length);
    const byName = new Map(shows.map(s => [showKey(s.title), s]));
    const SPEC = { Episodes: { title: 'Other episodes' }, 'OVA & Movies': { title: 'OVA & Movies' }, Clips: { title: 'Clips', clip: true } };
    const bucket = (s, group) => {
        let c = s.seasons.find(x => x.loose === group);
        if (!c) {
            c = { type: 'season', kind: 'video', virtual: true, loose: group, group, ...(SPEC[group].clip ? { clip: true } : {}), dir: s.dir, top: s.top, number: null, series: s, title: SPEC[group].title, files: [] };
            s.seasons.push(c);
        }
        return c;
    };
    const touched = new Set();
    for (const f of videos) {
        if (member.has(f.path)) continue;
        let show = null;
        const given = named[lower(f.path)];
        if (given) {
            const k = showKey(given);
            show = byName.get(k) || null;
            if (!show && k) {
                show = { type: 'series', kind: 'video', virtual: true, dir: f.top, top: f.top, title: given, seasons: [], files: [] };
                shows.push(show);
                byName.set(k, show);
            }
        } else if (!episodeNumber(f.path).episode || !showFromFile(f.path)) {
            const hay = ` ${showKey(`${path.relative(f.top, f.path)}`.replace(/\.[^.]+$/, ''))} `;
            const hit = keys.find(x => hay.includes(` ${x.k} `));
            if (hit) show = hit.s;
        }
        if (!show) continue;
        const kind = kindOf(kinds[lower(f.path)], f.path);
        const season = bucket(show, kind === 'clip' ? 'Clips' : kind === 'episode' ? 'Episodes' : 'OVA & Movies');
        season.files.push(f);
        member.set(f.path, season);
        touched.add(show);
    }
    for (const s of touched) {
        for (const season of s.seasons) if (season.loose) season.files.sort((a, b) => byName2(a.name, b.name));
        finishSeries(s);
    }
}
const byName2 = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

// Sound effects the AI put into packs (two or more each): a pack card per name and top folder.
function addPacks(files, typeOf, member, groups, named) {
    const packs = new Map();
    for (const f of files) {
        if (f.kind !== 'audio' || typeOf(f) === 'music' || member.has(f.path)) continue;
        const name = named[lower(f.path)];
        if (!name) continue;
        const id = `${lower(f.top)}|${lower(name)}`;
        if (!packs.has(id)) packs.set(id, { type: 'pack', kind: 'audio', virtual: true, dir: f.top, top: f.top, title: name, artist: '', files: [] });
        packs.get(id).files.push(f);
    }
    for (const g of packs.values()) {
        if (g.files.length < 2) continue;
        g.files.sort((a, b) => byName2(a.name, b.name));
        for (const f of g.files) member.set(f.path, g);
        groups.push(g);
    }
}

// ---- Music franchises: albums that belong together ("JoJo's Bizarre Adventure": Part 1 OST, Stone Ocean OST, ...).
// A franchise is named by you or the AI (over.franchise: track path -> name) or found from the album titles
// (three or more albums that start with the same words). It holds its albums as sub-cards; each track stays on its album.
const STOP = new Set(['the', 'of', 'a', 'an', 'and', 'in', 'on', 'to', 'for', 'best', 'greatest', 'hits', 'collection', 'complete', 'vol', 'volume', 'disc', 'cd', 'part', 'original', 'soundtrack', 'ost', 'score', 'music', 'from', 'live', 'album', 'songs', 'various', 'deluxe', 'edition', 'remastered', 'season', 'chapter', 'episode']);
const wordsOf = title => String(title).split(/\s+/).filter(Boolean).map(w => ({ w, t: w.toLowerCase().replace(/['’`]/g, '').replace(/[^a-z0-9]+/g, '') })).filter(x => x.t);
const franchiseKey = name => wordsOf(name).map(x => x.t).join(' ');

function addFranchises(groups, named, none) {
    const albums = groups.filter(g => g.type === 'album');
    if (albums.length < 2) return;
    const nameOf = a => {
        const votes = new Map();
        for (const f of a.files) { const n = named[lower(f.path)]; if (n) votes.set(n, (votes.get(n) || 0) + 1); }
        return [...votes.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] || '';
    };
    const buckets = new Map(); // franchise key -> { name, hand, albums }
    const add = (name, a, hand) => {
        const k = franchiseKey(name);
        if (!k) return;
        if (!buckets.has(k)) buckets.set(k, { name, hand: false, albums: [] });
        const b = buckets.get(k);
        b.albums.push(a);
        if (hand) b.hand = true;
    };
    const rest = [];
    for (const a of albums) {
        const n = nameOf(a);
        if (n) add(n, a, true);
        else if (!a.files.some(f => none[lower(f.path)])) rest.push(a);
    }
    // By title: albums of one top folder whose titles start with the same words.
    const byStart = new Map();
    for (const a of rest) {
        const w = wordsOf(a.title);
        if (w.length < 2) continue;
        const k = `${lower(a.top)}|${w[0].t} ${w[1].t}`;
        if (!byStart.has(k)) byStart.set(k, []);
        byStart.get(k).push({ a, w });
    }
    for (const list of byStart.values()) {
        if (list.length < 3) continue;
        let n = Math.min(...list.map(x => x.w.length));
        for (let i = 0; i < n; i++) if (list.some(x => x.w[i].t !== list[0].w[i].t)) { n = i; break; }
        while (n > 0 && (STOP.has(list[0].w[n - 1].t) || /^\d+$/.test(list[0].w[n - 1].t))) n -= 1;
        const content = list[0].w.slice(0, n).filter(x => !STOP.has(x.t) && x.t.length >= 3);
        const artists = new Set(list.map(x => lower(x.a.artist)));
        if (!(content.length >= 2 || (content.length === 1 && content[0].t.length >= 4 && artists.size === 1 && !artists.has('')))) continue;
        const name = list[0].w.slice(0, n).map(x => x.w).join(' ').replace(/[\s:;,.\-–—]+$/, '');
        for (const x of list) add(name, x.a, false);
    }
    for (const b of buckets.values()) {
        if (b.albums.length < (b.hand ? 2 : 3)) continue;
        b.albums.sort((x, y) => byName2(x.title, y.title));
        const first = b.albums[0];
        groups.push({ type: 'franchise', kind: 'audio', virtual: true, dir: first.dir, top: first.top, title: b.name, artist: '', hand: b.hand, albums: b.albums, files: b.albums.flatMap(x => x.files) });
        for (const a of b.albums) groups.splice(groups.indexOf(a), 1);
    }
}

// The show a file name stands for ("[Grp] Show Name - S02E05 - Title 1080p.mkv" -> "Show Name"), or ''.
// Only names with an episode marker (S02E05, 2x05, " - 05") count.
function showFromFile(file) {
    const name = path.basename(String(file)).replace(/\.[^.]+$/, '').replace(/\[[^\]]*\]/g, ' ');
    const m = /^(.*?)[\s._-]*(?:\bS\d{1,3}[\s._-]?E\d{1,4}|(?:^|[^\d])\d{1,2}x\d{2,3}(?!\d)|\s-\s\d{1,4}(?:v\d)?(?!\d))/i.exec(name);
    if (!m) return '';
    const show = cleanShowName(m[1]);
    return show.length >= 2 ? show : '';
}

module.exports = { groupFiles, franchiseKey, GROUPS, groupOf, seasonNumber, episodeNumber, sortEpisodes, showKey, seriesKey };
