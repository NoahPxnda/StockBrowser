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

// Looser season forms: a separate "S3" token ("[Grp] Show S3 - Subtitle"), "Part 3" / "Part III" / "Cour 2".
// They only count when sibling folders share the same show name (see seasonDirsOf).
const LOOSE_RES = [/(?:^|[\s._\]-])s(\d{1,2})(?!\d|e\d)/i, /\b(?:part|cour)[\s._-]*(\d{1,2}|[ivx]{1,4})\b/i];
const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4, v: 5, vi: 6, vii: 7, viii: 8, ix: 9, x: 10 };
const TAGS_RE = /\[[^\]]*\]|\([^)]*\)|\{[^}]*\}/g;
// A folder name without release tags and loose separators: "[Grp] Show - Sub [1080p]" -> "Show - Sub".
const tidy = s => String(s).replace(TAGS_RE, ' ').replace(/\b(?:\d{3,4}p|batch|bd|bluray|web-?dl)\b/gi, ' ').replace(/\s+/g, ' ').replace(/^[\s._-]+|[\s._-]+$/g, '');
// { num, strict, stem, sub } for a folder name that stands for a season, else null. stem: the show name before the
// number ("JoJo"), sub: the text after it ("Diamond is Unbreakable"). Both are only filled for the looser forms.
function parseSeason(name) {
    const n = String(name).trim();
    const strict = seasonNumber(n);
    if (strict != null) return { num: strict, strict: true, stem: '', sub: '' };
    for (const re of LOOSE_RES) {
        const m = re.exec(n);
        if (!m) continue;
        const num = /^\d+$/.test(m[1]) ? Number(m[1]) : ROMAN[m[1].toLowerCase()];
        if (!num) continue;
        return { num, strict: false, stem: tidy(n.slice(0, m.index)), sub: tidy(n.slice(m.index + m[0].length)) };
    }
    return null;
}
const keyOf = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const atTop = (d, top) => d === path.dirname(d) || (top && path.resolve(d).toLowerCase() === path.resolve(top).toLowerCase());
// The folders (lower-case path -> { dir, num, sub, stem, strict }) that are seasons: named like one, and for the looser
// forms with at least one sibling folder of the same show name. Folders are every directory from a video up to its top.
function seasonDirsOf(videos) {
    const dirs = new Map();
    for (const f of videos) {
        for (let d = path.dirname(f.path); !atTop(d, f.top); d = path.dirname(d)) dirs.set(d.toLowerCase(), d);
    }
    const out = new Map();
    const loose = new Map(); // parent -> [{ id, dir, info }]
    for (const [id, dir] of dirs) {
        const info = parseSeason(path.basename(dir));
        if (!info) continue;
        if (info.strict) { out.set(id, { dir, ...info }); continue; }
        const par = path.dirname(dir).toLowerCase();
        if (!loose.has(par)) loose.set(par, []);
        loose.get(par).push({ id, dir, info });
    }
    for (const list of loose.values()) {
        const byStem = new Map();
        for (const x of list) { const k = keyOf(x.info.stem); byStem.set(k, [...(byStem.get(k) || []), x]); }
        for (const same of byStem.values()) if (same.length >= 2) for (const x of same) out.set(x.id, { dir: x.dir, ...x.info });
    }
    return out;
}
// The nearest folder above a file that is a season: { dir, info } or null.
function seasonAbove(f, seasonDirs) {
    for (let d = path.dirname(f.path); !atTop(d, f.top); d = path.dirname(d)) {
        const info = seasonDirs.get(d.toLowerCase());
        if (info) return { dir: d, info };
    }
    return null;
}
// Extras below a season folder: openings / endings are clips, OVAs / specials / other extras go with the OVAs.
const CLIP_NAME = /\b(?:ncop|nced|opening|ending|creditless|trailer|teaser|amv|promo|pv|clip)\b|\b(?:op|ed)[\s._-]?\d+\b/i;
const OVA_NAME = /\b(?:ovas?|oads?|onas?|specials?|movies?|films?|extras?)\b/i;
function extraGroup(f, rel) {
    const name = path.basename(f.path).replace(/\.[^.]+$/, '');
    if (CLIP_NAME.test(name)) return 'Clips';
    return OVA_NAME.test(name) || OVA_NAME.test(rel) ? 'OVA & Movies' : null;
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
        if (f.kind !== 'audio') continue;
        // A game OST lying in a Sound folder that the AI (or you) put on an album is music: it joins that album.
        if (albumOver[lower(f.path)] && ['music', 'sound'].includes(typeOf(f))) { byName_.push(f); continue; }
        if (typeOf(f) !== 'music') continue;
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
            const g = { type: 'album', kind: 'audio', virtual: true, how: 'named', dir: f.top, top: f.top, title: o.album, artist: o.artist || '', files: [] };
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
    // Season folders: named like one, or (for "S3 - Subtitle" / "Part 2" names) with sibling folders of the same show.
    // Videos anywhere below a season folder belong to it; the nearest one wins.
    const seasonDirs = seasonDirsOf(videos);
    // A video you or the AI placed by name leaves its folder's series (addClips puts it where it was sent).
    const free = videos.filter(f => !(over.clips || {})[lower(f.path)]);
    const series = new Map();
    const extras = []; // videos below a season folder that are extras (NCOP, OVA...): { s, f, group }
    const seen = new Set();
    for (const f of free) {
        const hit = seasonAbove(f, seasonDirs);
        if (!hit) continue;
        const sdir = path.dirname(hit.dir);
        const id = sdir.toLowerCase();
        if (!series.has(id)) series.set(id, { type: 'series', kind: 'video', dir: sdir, top: f.top, title: hit.info.strict || !hit.info.stem ? path.basename(sdir) : hit.info.stem, how: hit.info.strict ? 'folder' : 'folder-loose', seasons: new Map() });
        const s = series.get(id);
        const sid = hit.dir.toLowerCase();
        if (!s.seasons.has(sid)) {
            const { num, sub, strict } = hit.info;
            s.seasons.set(sid, { type: 'season', kind: 'video', how: strict ? 'strict' : 'loose', dir: hit.dir, top: f.top, number: num, series: s, title: !strict && sub ? `Season ${num}: ${sub}` : `Season ${num}`, files: [] });
        }
        seen.add(f.path);
        const rel = path.relative(hit.dir, path.dirname(f.path));
        const group = rel ? extraGroup(f, rel) : null;
        if (group) extras.push({ s, f, group }); else s.seasons.get(sid).files.push(f);
    }
    // Every other video in a series folder or one folder below it: the rest ("Specials", "OVA", loose episodes)
    // as extra seasons after the numbered ones.
    for (const f of free) {
        if (seen.has(f.path)) continue;
        const dir = path.dirname(f.path);
        const s = series.get(dir.toLowerCase()) || series.get(path.dirname(dir).toLowerCase());
        if (!s) continue;
        const own = s.dir.toLowerCase() === dir.toLowerCase();
        const sid = own ? '' : dir.toLowerCase();
        if (!s.seasons.has(sid)) s.seasons.set(sid, { type: 'season', kind: 'video', dir, top: f.top, number: null, series: s, title: own ? 'Other episodes' : path.basename(dir), files: [] });
        s.seasons.get(sid).files.push(f);
    }
    for (const s of series.values()) {
        s.seasons = [...s.seasons.values()].sort((a, b) => (a.number ?? 1e9) - (b.number ?? 1e9) || byName(a.title, b.title));
        for (const x of extras) if (x.s === s) looseBucket(s, x.group).files.push(x.f);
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
        const s = { type: 'series', kind: 'video', virtual: true, how: 'marker', dir: sh.top, top: sh.top, title: sh.name, seasons: new Map() };
        for (const f of sh.files) {
            const num = episodeNumber(f.path).season ?? 1;
            if (!s.seasons.has(num)) s.seasons.set(num, { type: 'season', kind: 'video', virtual: true, how: 'marker', dir: sh.top, top: sh.top, number: num, series: s, title: `Season ${num}`, files: [] });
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
    addClips(shows, videos, member, over.clips || {}, over.kinds || {}, { epSeasons: over.episodeSeasons || {}, seasonDirs });
    for (const s of shows) { foldSingles(s, member); finishSeries(s); }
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
    addFranchises(groups, over.franchise || {}, over.nofranchise || {}, over);
    scoreGroups(groups, tagsOf);
    return { groups, member, seasonDirs };
}

const lower = p => String(p).toLowerCase();

// ---- Evidence: how sure a group built from folders and tags is. Pure and cheap; never changes who is in a group.
// evidence: { level: 'high' | 'medium' | 'low', reasons: [short fixed strings] }. Groups made from your or the AI's
// answers (how: 'named') get none: they were placed on purpose.
const TRACK_NUMBER = /^\d{1,3}(?:[\s._)-]|$)/;
const ev = (level, ...reasons) => ({ level, reasons });
function scoreGroup(g, tagsOf) {
    if (g.evidence || g.how === 'named') return;
    const n = g.files.length;
    if (g.type === 'album') {
        const counts = new Map();
        for (const f of g.files) { const a = lower((tagsOf && tagsOf(f.path) || {}).album || ''); if (a) counts.set(a, (counts.get(a) || 0) + 1); }
        const reasons = [];
        if (Math.max(0, ...counts.values()) >= 2) reasons.push('album-tag');
        if (g.files.filter(f => TRACK_NUMBER.test(f.name)).length >= 2) reasons.push('track-numbers');
        if (g.files.some(f => DISC_RE.test(path.basename(path.dirname(f.path))) && lower(path.dirname(path.dirname(f.path))) === lower(g.dir))) reasons.push('disc-folders');
        g.evidence = n < 2 ? ev('low', 'single-file') : reasons.length ? ev('high', ...reasons) : ev('medium', 'folder-name');
    } else if (g.type === 'season') {
        if (g.loose) g.evidence = ev('low', g.loose === 'Clips' ? 'clips' : 'loose-files');
        else if (n < 2) g.evidence = ev('low', 'single-file');
        else if (g.how === 'strict') g.evidence = g.files.filter(f => episodeNumber(f.path).episode != null).length >= 2 ? ev('high', 'season-folder', 'episode-numbers') : ev('medium', 'season-folder');
        else if (g.how === 'loose') g.evidence = ev('medium', 'season-loose');
        else if (g.how === 'ai') g.evidence = ev('medium', 'ai-season-number');
        else if (g.how === 'marker') g.evidence = g.files.filter(f => episodeNumber(f.path).season != null).length >= 2 ? ev('high', 'episode-markers') : ev('medium', 'episode-markers');
        else g.evidence = ev('medium', 'folder-name');
    } else if (g.type === 'series') {
        if (g.how === 'folder') g.evidence = ev('high', 'show-folder');
        else if (g.how === 'folder-loose') g.evidence = ev('medium', 'show-from-names');
        else if (g.how === 'merged') g.evidence = ev('medium', 'merged-by-name');
        else if (g.how === 'marker') g.evidence = g.files.filter(f => episodeNumber(f.path).season != null).length >= 2 ? ev('high', 'episode-markers') : ev('medium', 'episode-markers');
    }
}
function scoreGroups(groups, tagsOf) {
    for (const g of groups) {
        scoreGroup(g, tagsOf);
        for (const c of g.albums || g.seasons || []) scoreGroup(c, tagsOf);
    }
}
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
        const merged = { type: 'series', kind: 'video', virtual: true, how: 'merged', dir: parts.length === 1 ? parts[0].dir : biggest.dir, top: biggest.top, title: given || [...parts].sort((x, y) => x.title.length - y.title.length)[0].title, seasons: [], parts: parts.map(seriesKey), coverDir: biggest.dir };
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
        only.how = 'ai';
        only.title = info.title ? `Season ${info.n}: ${info.title}` : `Season ${info.n}`;
    }
}

// A franchise card holds its seasons in three sub-groups, in this order.
const GROUPS = ['Episodes', 'OVA & Movies', 'Openings & endings', 'Clips'];
const EXTRA_RE = /\b(?:ovas?|oads?|onas?|movies?|films?|specials?|recaps?|extras?)\b/i;
const OPENING_RE = /\b(?:intros?|outros?|openings?|endings?|op\s*\d+|ed\s*\d+|ncop|nced)\b/i;
// The sub-group a season belongs to: its own mark, else its folder name (an "OVA" folder is not an episode season).
const groupOf = season => season.group || (season.clip ? 'Clips' : season.number == null && OPENING_RE.test(season.title) ? 'Openings & endings' : season.number == null && EXTRA_RE.test(season.title) ? 'OVA & Movies' : 'Episodes');
// What the AI (or the file name) calls a loose video: episode | ova | movie | special | clip.
const kindOf = (kind, file) => {
    const k = String(kind || '').toLowerCase();
    if (['episode', 'ova', 'movie', 'special', 'clip'].includes(k)) return k;
    return EXTRA_RE.test(path.basename(String(file))) ? 'ova' : 'clip';
};

// Unnumbered folders with one extra file each ("Phantom Blood Movie") join their sub-group's loose bucket instead of standing
// alone; a lone one with no bucket to join keeps its own folder name ("Specials").
function foldSingles(s, member) {
    const singles = s.seasons.filter(x => !x.loose && !x.clip && x.number == null && x.files.length === 1 && groupOf(x) !== 'Episodes');
    for (const group of new Set(singles.map(groupOf))) {
        const mine = singles.filter(x => groupOf(x) === group);
        if (mine.length < 2 && !s.seasons.some(x => x.loose === group)) continue;
        const bucket = looseBucket(s, group);
        for (const x of mine) {
            bucket.files.push(...x.files);
            for (const f of x.files) member.set(f.path, bucket);
            s.seasons.splice(s.seasons.indexOf(x), 1);
        }
        bucket.files.sort((a, b) => byName2(a.name, b.name));
    }
}

function finishSeries(s) {
    for (const x of s.seasons) x.group = groupOf(x);
    s.seasons.sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || (a.number ?? 1e9) - (b.number ?? 1e9) || byName(a.title, b.title));
    s.files = s.seasons.flatMap(x => x.files);
    return s;
}

// Loose videos that belong to a known franchise (its name is in the file or folder name, or you / the AI said so) go
// into its own sub-groups: "Episodes", "OVA & Movies" or "Clips". Episodes numbered like S02E05 are never clips.
// The loose sub-group ("Episodes", "OVA & Movies", "Clips") of a series, made on first use.
const BUCKET_TITLE = { Episodes: 'Episodes', 'OVA & Movies': 'OVA & Movies', 'Openings & endings': 'Openings & endings', Clips: 'Clips' };
function looseBucket(s, group) {
    let c = s.seasons.find(x => x.loose === group);
    if (!c) {
        c = { type: 'season', kind: 'video', virtual: true, loose: group, group, ...(group === 'Clips' ? { clip: true } : {}), dir: s.dir, top: s.top, number: null, series: s, title: BUCKET_TITLE[group], files: [] };
        s.seasons.push(c);
    }
    return c;
}

// Which season each episode of ONE show goes to. files: [{ path, top }], ctx: { epSeasons (the AI's per-file answers),
// seasonDirs }. First hit wins: the file's own SxxEyy, the nearest season folder above it, the AI's season, then (when the
// episodes sit in 2 or more folders) its own folder, else the show's one "Episodes" bucket.
// -> Map(lower-case path -> { key, number, title, dir }); number null: a folder season (dirKey) or the bucket (key 'bucket').
function planEpisodes(files, { epSeasons = {}, seasonDirs = new Map() } = {}) {
    const out = new Map();
    const rest = [];
    for (const f of files) {
        const p = lower(f.path);
        const own = episodeNumber(f.path).season;
        const hit = seasonAbove(f, seasonDirs);
        const ai = epSeasons[p];
        const n = own ?? (hit ? hit.info.num : null) ?? (ai ? ai.n : null);
        if (n == null) { rest.push(f); continue; }
        // Season title: the folder's subtitle, else the AI's title for that same number.
        const title = (hit && hit.info.num === n && hit.info.sub) || (ai && ai.n === n && ai.title) || '';
        out.set(p, { key: `n:${n}`, number: n, title, dir: hit && hit.info.num === n ? hit.dir : null });
    }
    const byFolder = new Set(files.map(f => path.dirname(f.path).toLowerCase())).size >= 2;
    for (const f of rest) {
        const dir = path.dirname(f.path);
        const name = tidy(path.basename(dir));
        out.set(lower(f.path), byFolder && name ? { key: `d:${dir.toLowerCase()}`, number: null, title: name, dir } : { key: 'bucket', number: null, title: '', dir: null });
    }
    return out;
}
const seasonLabel = d => (d.number != null ? (d.title ? `Season ${d.number}: ${d.title}` : `Season ${d.number}`) : d.title || 'Episodes');

function addClips(shows, videos, member, named, kinds = {}, { epSeasons = {}, seasonDirs = new Map() } = {}) {
    const keys = shows.map(s => ({ s, k: showKey(s.title) })).filter(x => x.k.length >= 4).sort((a, b) => b.k.length - a.k.length);
    const byName = new Map(shows.map(s => [showKey(s.title), s]));
    const bucket = looseBucket;
    const episodes = new Map(); // show -> its AI-placed episodes
    const touchedSeasons = new Set();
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
        touched.add(show);
        if (kind === 'episode') { if (!episodes.has(show)) episodes.set(show, []); episodes.get(show).push(f); continue; }
        const season = bucket(show, kind === 'clip' ? 'Clips' : 'OVA & Movies');
        season.files.push(f);
        member.set(f.path, season);
    }
    // Episodes go into real seasons (file number, folder, the AI's answer), see planEpisodes.
    for (const [show, list] of episodes) {
        const plan = planEpisodes(list, { epSeasons, seasonDirs });
        for (const f of list) {
            const d = plan.get(lower(f.path));
            let season;
            if (d.key === 'bucket') season = bucket(show, 'Episodes');
            else {
                season = show.seasons.find(x => !x.loose && !x.clip && (d.number != null ? x.number === d.number : x.dirKey === d.key));
                if (!season) {
                    season = { type: 'season', kind: 'video', virtual: true, group: 'Episodes', dir: d.dir || show.dir, top: f.top, number: d.number, series: show, title: seasonLabel(d), files: [], ...(d.number == null ? { dirKey: d.key } : {}) };
                    show.seasons.push(season);
                } else if (d.number != null && d.title && season.title === `Season ${d.number}`) season.title = seasonLabel(d);
            }
            season.files.push(f);
            member.set(f.path, season);
            touchedSeasons.add(season);
        }
    }
    for (const s of touched) {
        for (const season of s.seasons) if (season.loose) touchedSeasons.add(season);
        // "Other episodes" only for loose files next to real seasons; otherwise the show's one bucket is "Episodes".
        const eps = s.seasons.find(x => x.loose === 'Episodes');
        if (eps) eps.title = s.seasons.some(x => !x.loose && x.number != null) ? 'Other episodes' : 'Episodes';
    }
    for (const season of touchedSeasons) season.files = !season.loose || season.loose === 'Episodes' ? sortEpisodes(season.files) : season.files.sort((a, b) => byName2(a.name, b.name));
    for (const s of touched) finishSeries(s);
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
        if (!packs.has(id)) packs.set(id, { type: 'pack', kind: 'audio', virtual: true, how: 'named', dir: f.top, top: f.top, title: name, artist: '', files: [] });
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

// Sections inside a music franchise (over.sections: track path -> name; order in over.groupMeta[showKey(name)].sections).
// Listed order first, then other named sections A-Z; albums without one come last (label "Albums" in the panel).
function sectionOrder(names, order = []) {
    const seen = new Set();
    const out = [];
    for (const n of [...order, ...[...names].sort((a, b) => byName2(a, b))]) {
        if (n && names.has(n) && !seen.has(n)) { seen.add(n); out.push(n); }
    }
    return out;
}

function addFranchises(groups, named, none, over = {}) {
    const within = (dir, top) => path.resolve(dir).toLowerCase() !== path.resolve(top).toLowerCase();
    const sectionOf = a => {
        const votes = new Map();
        for (const f of a.files) { const n = (over.sections || {})[lower(f.path)]; if (n) votes.set(n, (votes.get(n) || 0) + 1); }
        return [...votes.entries()].sort((x, y) => y[1] - x[1])[0]?.[0] || '';
    };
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
        for (const a of b.albums) a.section = sectionOf(a);
        // Two folder albums with one label under this card are told apart by the folder above them (named ones keep their name).
        const same = new Map();
        for (const a of b.albums) if (!a.how) same.set(lower(a.title), [...(same.get(lower(a.title)) || []), a]);
        for (const list of same.values()) if (list.length > 1) for (const a of list) if (within(path.dirname(a.dir), a.top)) a.title = `${a.title} (${path.basename(path.dirname(a.dir))})`;
        const meta = (over.groupMeta || {})[showKey(b.name)];
        const names = new Set(b.albums.map(a => a.section).filter(Boolean));
        const sections = sectionOrder(names, (meta && meta.sections) || []);
        const rank = a => (a.section ? sections.indexOf(a.section) : sections.length);
        b.albums.sort((x, y) => rank(x) - rank(y) || byName2(x.title, y.title));
        const first = b.albums[0];
        const parents = new Set(b.albums.map(a => lower(path.dirname(a.dir))));
        const parent = path.dirname(first.dir);
        const folder = parents.size === 1 && within(parent, first.top) && showKey(path.basename(parent)) === showKey(b.name);
        const evidence = folder ? ev('high', 'parent-folder') : ev('medium', b.hand ? 'named' : 'title-prefix');
        groups.push({ type: 'franchise', evidence, kind: 'audio', virtual: true, dir: first.dir, top: first.top, title: b.name, artist: '', hand: b.hand, sections, albums: b.albums, files: b.albums.flatMap(x => x.files) });
        for (const a of b.albums) groups.splice(groups.indexOf(a), 1);
    }
}

// Franchise links by name (a series title, a music franchise title and every over.franchise value with the same showKey
// are one franchise). Sets key / franchise / tag / music on the groups and returns { tagByPath, musicCount }.
// The tag is worked out here on every scan (groupMeta[key].tag or the franchise name), never stored per file.
function franchiseInfo(groups, over = {}) {
    const metaOf = k => (over.groupMeta || {})[k];
    const tagOf = (k, name) => (metaOf(k) && metaOf(k).tag) || name;
    const tagByPath = new Map();
    const musicCount = new Map();
    const musicKeys = new Set();
    const bump = (k, n) => musicCount.set(k, (musicCount.get(k) || 0) + n);
    for (const g of groups) if (g.type === 'franchise') musicKeys.add(showKey(g.title));
    for (const v of Object.values(over.franchise || {})) musicKeys.add(showKey(v));
    for (const [p, name] of Object.entries(over.franchise || {})) {
        const k = showKey(name);
        if (k) { tagByPath.set(lower(p), tagOf(k, name)); bump(k, 1); }
    }
    for (const g of groups) {
        if (g.type !== 'franchise') continue;
        const k = showKey(g.title);
        g.key = k; g.franchise = true; g.tag = tagOf(k, g.title);
        for (const f of g.files) { if (!tagByPath.has(lower(f.path))) bump(k, 1); tagByPath.set(lower(f.path), g.tag); }
        for (const a of g.albums) a.tag = g.tag;
    }
    for (const g of groups) {
        if (g.type === 'album') {
            const f = g.files.find(x => tagByPath.has(lower(x.path)));
            if (f) g.tag = tagByPath.get(lower(f.path));
        } else if (g.type === 'series') {
            const k = showKey(g.title);
            const meta = metaOf(k);
            g.key = k;
            g.franchise = meta && meta.type ? meta.type === 'franchise' : musicKeys.has(k);
            if (!g.franchise) continue;
            g.tag = tagOf(k, g.title);
            g.music = musicCount.get(k) || 0;
            for (const f of g.files) tagByPath.set(lower(f.path), g.tag);
        } else if (g.type === 'pack') {
            // Sound Packs link by hand (metadata.franchise, '' = unlinked) or by exact name minus a trailing sound word.
            const meta = metaOf(showKey(g.title));
            const name = meta && meta.franchise != null ? meta.franchise : String(g.title).replace(/[\s_-]*(sound effects|sfx|sounds|se)\s*$/i, '');
            const k = showKey(name);
            if (!k || !musicKeys.has(k)) continue;
            const title = (groups.find(x => x.type === 'franchise' && showKey(x.title) === k) || {}).title || name;
            g.tag = tagOf(k, title);
            for (const f of g.files) tagByPath.set(lower(f.path), g.tag);
        }
    }
    return { tagByPath, musicCount };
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

// "CD 2" / "Disc 2" folder name -> 2, else 0.
const discOfFolder = name => (DISC_RE.test(String(name)) ? Number(/\d+/.exec(name)[0]) : 0);
// An album name with a disc at the end ("OST Disc 2", "OST (CD 2)", "OST - Disc 2 of 3") -> { name: 'OST', disc: 2 }.
// Only cd/disc/disk count: "Part 4" and "Vol. 2" are real, separate albums.
const DISC_TAIL = /^(.*?\S)[\s,._:-]*[([]?\s*(?:cd|disc|disk)[\s._-]*(\d{1,2})(?:\s*(?:of|\/)\s*\d{1,2})?\s*[)\]]?$/i;
function splitDisc(name) {
    const s = String(name || '').trim();
    const m = DISC_TAIL.exec(s);
    return m ? { name: m[1].replace(/[\s,._:-]+$/, ''), disc: Number(m[2]) } : { name: s, disc: 0 };
}
// The divider label before each row of an opened album (display order). rows: [{ disc, path }];
// manual: groupOverrides.dividers ({ lower-case path: label, '' hides the automatic one }).
function dividersOf(rows, manual = {}) {
    const discs = new Set(rows.map(r => r.disc).filter(Boolean));
    return rows.map((r, i) => {
        const m = manual[String(r.path).toLowerCase()];
        if (typeof m === 'string') return m;
        return discs.size > 1 && r.disc && (i === 0 || r.disc !== rows[i - 1].disc) ? `Disc ${r.disc}` : '';
    });
}

module.exports = { discOfFolder, splitDisc, dividersOf, groupFiles, planEpisodes, seasonDirsOf, seasonLabel,franchiseKey, GROUPS, groupOf, seasonNumber, episodeNumber, sortEpisodes, showKey, seriesKey, franchiseInfo, sectionOrder };
