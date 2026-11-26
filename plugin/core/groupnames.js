// Names and order of groups that already exist: franchise links, episode and disc order. Pure functions.
const path = require('path');

const DISC_RE = /^(?:cd|disc|disk)[\s._-]*\d+$/i;
const lower = p => String(p).toLowerCase();

function cleanShowName(raw) {
    let s = String(raw || '');
    s = s.replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ');
    s = s.replace(/\((?:19|20)\d\d\)|\b(?:19|20)\d\d\b/g, ' ');
    s = s.replace(/\b(?:season|staffel|saison|series|s)[\s._-]*\d{1,2}\b/ig, ' ');
    s = s.replace(/\b(?:complete|batch|bluray|blu-ray|bdrip|brrip|web-?dl|webrip|hdtv|dvdrip|x26[45]|h\.?26[45]|hevc|av1|aac|flac|10bit|8bit|1080p|720p|480p|2160p|4k|uhd|dual[\s._-]*audio|multi[\s._-]*subs?|eng(?:lish)?|jpn|sub(?:bed)?|dub(?:bed)?)\b/ig, ' ');
    s = s.replace(/[._]+/g, ' ').replace(/\s+-\s+.*$/, '').replace(/\s+/g, ' ').replace(/\s*[(\[]$/, '').trim();
    return s;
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

const showKey = name => String(cleanShowName(name)).toLowerCase().replace(/['’`]/g, '').replace(/\bpart[\s._-]*\d+\b/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/^dragon ball (?:z|gt|kai|super|daima|heroes)\b.*$/, 'dragon ball'); // sequels are the same franchise

const seriesKey = s => `${lower(s.dir)}|${lower(s.title)}`;

const GROUPS = ['Episodes', 'OVA & Movies', 'Openings & endings', 'Clips'];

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

// "CD 2" / "Disc 2" folder name -> 2, else 0.
const discOfFolder = name => (DISC_RE.test(String(name)) ? Number(/\d+/.exec(name)[0]) : 0);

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

module.exports = { cleanShowName, episodeNumber, showKey, seriesKey, GROUPS, franchiseInfo, discOfFolder, dividersOf };
