// Covers for albums, series and seasons in your folders: a picture in the folder first
// (cover.jpg, folder.jpg, poster.jpg...), then for albums the picture inside the first track,
// then (when switched on) MusicBrainz + Cover Art Archive (free, no key). Online answers are
// cached on disk, "nothing found" too, so each album is looked up once.
const fs = require('fs');
const { writeFileAtomic } = require('./jsonfile');
const path = require('path');
const crypto = require('crypto');
const { cleanShowName } = require('./groupnames');

const COVER_NAMES = ['cover', 'folder', 'front', 'album', 'albumart', 'poster', 'show', 'season'];
const PIC_RE = /\.(jpe?g|png|webp)$/i;
const UA = 'StockBrowser/1.1 (DaVinci Resolve panel; https://musicbrainz.org/doc/MusicBrainz_API)';

// cover.jpg, Folder.png, AlbumArtSmall.jpg... in that order; null if none.
function folderPicture(dir) {
    let names;
    try { names = fs.readdirSync(dir); } catch { return null; }
    const pics = names.filter(n => PIC_RE.test(n));
    for (const want of COVER_NAMES) {
        const hit = pics.find(n => n.replace(PIC_RE, '').toLowerCase() === want)
            || pics.find(n => n.replace(PIC_RE, '').toLowerCase().startsWith(want));
        if (hit) return path.join(dir, hit);
    }
    return null;
}

// More places for covers: game, anime and film soundtracks are often missing on MusicBrainz. iTunes Search and
// Deezer are free and need no key. [{ title, label, thumb, url }]
const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
async function otherCovers({ album, artist }, fetchFn, limit = 8) {
    const term = encodeURIComponent(`${album} ${artist || ''}`.trim());
    const get = async url => { try { const r = await fetchFn(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) }); return r.ok ? await r.json() : null; } catch { return null; } };
    const [itunes, deezer] = await Promise.all([
        get(`https://itunes.apple.com/search?media=music&entity=album&limit=${limit}&term=${term}`),
        get(`https://api.deezer.com/search/album?limit=${limit}&q=${term}`),
    ]);
    const out = [];
    for (const r of (itunes && itunes.results) || []) {
        if (!r.artworkUrl100) continue;
        out.push({ title: r.collectionName, artist: r.artistName, label: [r.collectionName, r.artistName, (r.releaseDate || '').slice(0, 4), 'iTunes'].filter(Boolean).join(' · '), thumb: r.artworkUrl100.replace('100x100bb', '250x250bb'), url: r.artworkUrl100.replace('100x100bb', '600x600bb') });
    }
    for (const r of (deezer && deezer.data) || []) {
        if (!r.cover_medium) continue;
        out.push({ title: r.title, artist: r.artist && r.artist.name, label: [r.title, r.artist && r.artist.name, 'Deezer'].filter(Boolean).join(' · '), thumb: r.cover_medium, url: r.cover_xl || r.cover_big || r.cover_medium });
    }
    return out;
}

// Game soundtracks: Steam's store (the game's art, also its soundtrack listings) and TheAudioDB (public test key, needs
// the artist). Neither needs a key of yours. Only used for the choose-a-cover dialog; every result says where it is from.
async function gameCovers({ album, artist }, fetchFn, limit = 6) {
    const get = async url => { try { const r = await fetchFn(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(12000) }); return r.ok ? await r.json() : null; } catch { return null; } };
    const title = gameTitle(album) || album;
    const [steam, adb] = await Promise.all([
        get(`https://store.steampowered.com/api/storesearch/?cc=us&l=en&term=${encodeURIComponent(title)}`),
        artist ? get(`https://www.theaudiodb.com/api/v1/json/2/searchalbum.php?s=${encodeURIComponent(artist)}&a=${encodeURIComponent(album)}`) : null,
    ]);
    const out = [];
    for (const r of ((steam && steam.items) || []).slice(0, limit)) {
        if (!r.id) continue;
        const base = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${r.id}`;
        out.push({ label: `${r.name} · Steam`, thumb: `${base}/library_600x900.jpg`, url: `${base}/library_600x900.jpg` });
    }
    for (const r of ((adb && adb.album) || []).slice(0, limit)) {
        if (!r.strAlbumThumb) continue;
        out.push({ label: [r.strAlbum, r.strArtist, 'TheAudioDB'].filter(Boolean).join(' · '), thumb: `${r.strAlbumThumb}/preview`, url: r.strAlbumThumb });
    }
    return out;
}

// How alike two titles are, 0..1 (shared words / all words, noise words ignored).
const NOISE = new Set(['the', 'a', 'an', 'of', 'original', 'soundtrack', 'ost', 'score', 'music', 'vol', 'volume', 'deluxe', 'edition', 'remastered', 'from', 'game', 'anime', 'and']);
const words = s => norm(s).split(' ').filter(w => w && !NOISE.has(w));
function similarity(a, b) {
    const x = new Set(words(a)), y = new Set(words(b));
    if (!x.size || !y.size) return norm(a) && norm(a) === norm(b) ? 1 : 0;
    let same = 0;
    for (const w of x) if (y.has(w)) same++;
    return same / (x.size + y.size - same);
}
// "Persona 5 Original Soundtrack (Disc 1) [Deluxe]" -> "Persona 5": the game or show title alone.
function gameTitle(album) {
    return String(album || '').replace(/[(\[][^)\]]*[)\]]/g, ' ')
        .replace(/\b(original|game|anime|motion picture)?\s*(soundtrack|ost|score|music collection|music|vol(ume)?\.?\s*\d+|disc\s*\d+)\b.*$/i, ' ')
        .replace(/\s+/g, ' ').trim();
}
// Best candidate by album (and artist) similarity; weak matches are rejected. cands: [{ title, artist, ... }]
function bestMatch(cands, { album, artist }, min = 0.5) {
    let best = null, top = 0;
    for (const c of cands) {
        const t = similarity(c.title, album);
        const score = t * 0.8 + (artist && c.artist ? similarity(c.artist, artist) * 0.2 : t * 0.2);
        if (t >= min && score > top) { top = score; best = c; }
    }
    return best;
}

// The poster TVmaze (free, no key) has for a show's folder name, for the "Change cover" dialog. [{ label, thumb, url }]
async function showCovers(name, { fetchFn = fetch } = {}) {
    const title = cleanShowName(name);
    if (!title) return [];
    try {
        const r = await fetchFn(`https://api.tvmaze.com/singlesearch/shows?q=${encodeURIComponent(title)}`, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
        const show = r.ok ? await r.json() : null;
        const image = show?.image?.medium || show?.image?.original;
        return image ? [{ label: show.name, thumb: image, url: image.replace(/medium_portrait|medium/, 'original_untouched') }] : [];
    } catch { return []; }
}

// MusicBrainz asks for at most one request a second.
let lastCall = 0;
async function politely(fn) {
    const wait = lastCall + 1100 - Date.now();
    lastCall = Math.max(Date.now(), lastCall + 1100);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    return fn();
}

// { album, artist } -> a JPEG path in cacheDir, or null. Order: MusicBrainz + Cover Art Archive, then iTunes
// and Deezer; the best title match wins (not the first hit). Game / anime soundtracks that no source knows under
// the full name are tried again under the game title alone ("Persona 5 Original Soundtrack" -> "Persona 5").
async function onlineCover({ album, artist }, { fetchFn = fetch, cacheDir }) {
    if (!album) return null;
    const id = crypto.createHash('sha1').update(`${album}|${artist || ''}`.toLowerCase()).digest('hex').slice(0, 20);
    const out = path.join(cacheDir, `mb-${id}.jpg`);
    const none = `${out}.none`;
    if (fs.existsSync(out)) return out;
    if (fs.existsSync(none) || !fetchFn) return null;
    // "No cover" is only saved when every lookup answered (a 404 is an answer).
    let unanswered = false;
    const plain = fetchFn;
    fetchFn = async (...args) => {
        try {
            const r = await plain(...args);
            if (!r.ok && r.status !== 404) unanswered = true;
            return r;
        } catch (e) { unanswered = true; throw e; }
    };
    const q = s => `"${String(s).replace(/["\\]/g, ' ')}"`;
    const save = async url => {
        const img = await fetchFn(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) }).catch(() => null);
        if (!img || !img.ok) return null;
        writeFileAtomic(out, Buffer.from(await img.arrayBuffer()));
        return out;
    };
    const title = gameTitle(album);
    const tries = [{ album, artist }];
    if (artist) tries.push({ album, artist: '' });
    if (title && norm(title) !== norm(album)) tries.push({ album: title, artist: '' });
    try {
        for (const t of tries) {
            const query = `release:${q(t.album)}${t.artist ? ` AND artist:${q(t.artist)}` : ''}`;
            const r = await politely(() => fetchFn(`https://musicbrainz.org/ws/2/release/?fmt=json&limit=5&query=${encodeURIComponent(query)}`, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(12000) }));
            if (!r.ok) return null; // busy or offline: try again another time
            const cands = ((await r.json()).releases || []).filter(x => (x.score ?? 100) >= 80)
                .map(x => ({ ...x, artist: (x['artist-credit'] || []).map(a => a.name).join(', ') }));
            const rels = [];
            for (let best; rels.length < 3 && (best = bestMatch(cands.filter(c => !rels.includes(c)), t));) rels.push(best);
            for (const rel of rels) {
                const urls = [`https://coverartarchive.org/release/${rel.id}/front-250`];
                if (rel['release-group']) urls.push(`https://coverartarchive.org/release-group/${rel['release-group'].id}/front-250`);
                for (const url of urls) if (await save(url)) return out;
            }
            const hit = bestMatch(await otherCovers(t, fetchFn, 8), t);
            if (hit && await save(hit.url)) return out;
        }
        if (!unanswered) fs.writeFileSync(none, '');
    } catch { /* offline: no cover this time */ }
    return null;
}

// Sound packs have no cover art. A small picture drawn from the pack's words (footsteps, explosions, UI...), made
// locally as an SVG: no download, no key. Falls back to a plain speaker.
const PACK_ICONS = [
    [/foot|step|walk/, 'footsteps', '\u{1F463}', '#0d9488'],
    [/explo|blast|bomb|boom|impact|punch|crash/, 'impact', '\u{1F4A5}', '#ea580c'],
    [/gun|shot|weapon|sword|laser/, 'weapons', '\u{1F52B}', '#dc2626'],
    [/\bui\b|beep|click|button|menu|interface|notif|swipe|sci-?fi/, 'interface', '\u{1F5B1}\uFE0F', '#2563eb'],
    [/rain|storm|thunder|wind|water|ocean|weather/, 'weather', '\u{1F327}\uFE0F', '#0284c7'],
    [/forest|bird|animal|nature|insect|ambien|crowd|city|room tone/, 'ambience', '\u{1F333}', '#16a34a'],
    [/door|creak|house|kitchen|foley|cloth|paper/, 'foley', '\u{1F6AA}', '#a16207'],
    [/\bcar\b|engine|vehicle|motor|truck|plane|train/, 'vehicles', '\u{1F697}', '#475569'],
    [/whoosh|swoosh|riser|transition|sweep/, 'transitions', '\u{1F32C}\uFE0F', '#7c3aed'],
    [/horror|scream|ghost|monster|creature|zombie|scary/, 'creatures', '\u{1F47B}', '#be185d'],
    [/magic|spell|power|fantasy/, 'magic', '\u2728', '#9333ea'],
];
function packIcon(group, cacheDir) {
    const text = [group.title, group.album, ...(group.files || []).slice(0, 20).map(f => f.name)].filter(Boolean).join(' ').toLowerCase();
    const hit = PACK_ICONS.find(([re]) => re.test(text));
    const [, name, glyph, color] = hit || [null, 'sound', '\u{1F50A}', '#64748b'];
    const out = path.join(cacheDir, `pack-icon-${name}.svg`);
    if (!fs.existsSync(out)) {
        writeFileAtomic(out, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${color}"/><stop offset="1" stop-color="#0f172a"/></linearGradient></defs><rect width="200" height="200" fill="url(#g)"/><text x="100" y="128" font-size="84" text-anchor="middle">${glyph}</text></svg>`);
    }
    return out;
}

// group: a folder card's `group` ({ type, dir, first, album, artist, seriesDir }).
// deps: { localMedia, online, fetchFn, cacheDir }.
// custom(group): a cover the user picked or pasted for this card (see main.js), wins over everything.
async function groupCover(group, { localMedia, online = false, fetchFn, cacheDir, custom = null }) {
    const own = custom && custom(group);
    if (own && fs.existsSync(own)) return own;
    // An album made from tags sits in a folder with other music: that folder's picture is not its cover.
    const pic = group.virtual ? null : folderPicture(group.dir) || (group.seriesDir && folderPicture(group.seriesDir));
    if (pic) return pic;
    if (group.type === 'pack') return packIcon(group, cacheDir);
    if (!group.first) return null;
    if (group.type !== 'album' && group.type !== 'franchise') return localMedia.thumb(group.first, 'video');
    const inside = await localMedia.embeddedCover(group.first).catch(() => null);
    // A franchise has no picture of its own: borrow an album's. Saved pictures first (fetchFn null), then new lookups.
    if (!inside) for (const get of online ? [null, fetchFn] : [null]) for (const album of group.albums || []) {
        const c = await groupCover(album, { localMedia, online, fetchFn: get, cacheDir, custom });
        if (c) return c;
    }
    if (inside || !online) return inside;
    const t = await localMedia.tags(group.first).catch(() => null) || {};
    return onlineCover({ album: t.album || group.album, artist: t.album_artist || t.artist || group.artist }, { fetchFn, cacheDir });
}

// The cover groupCover would give from what is already saved, or null when anything still has to be made or looked up.
async function savedGroupCover(group, { localMedia, ...deps }) {
    let unsure = false; // one unread file could outrank the picture found after it
    const peek = (file, cover) => { const p = localMedia.saved(file, cover); if (p === undefined) unsure = true; return p || null; };
    const reader = { thumb: async f => peek(f), embeddedCover: async f => peek(f, true),
        tags: async f => { const t = localMedia.cachedTags(f); if (!t) unsure = true; return t; } };
    const c = await groupCover(group, { ...deps, localMedia: reader, fetchFn: null });
    return unsure ? null : c;
}

// Cover choices for the "Find covers online" dialog: up to `limit` releases from MusicBrainz, each with its
// Cover Art Archive picture (a missing picture is simply not shown by the dialog).
// [{ label, thumb, url }]
async function coverCandidates({ album, artist }, { fetchFn = fetch, limit = 8 } = {}) {
    if (!album) return [];
    const q = s => `"${String(s).replace(/["\\]/g, ' ')}"`;
    const query = `release:${q(album)}${artist ? ` AND artist:${q(artist)}` : ''}`;
    const others = Promise.all([otherCovers({ album, artist }, fetchFn, limit), gameCovers({ album, artist }, fetchFn)]).then(([a, b]) => [...a, ...b]);
    const r = await politely(() => fetchFn(`https://musicbrainz.org/ws/2/release/?fmt=json&limit=${limit * 2}&query=${encodeURIComponent(query)}`, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(12000) })).catch(() => null);
    const extra = await others;
    if (!r || !r.ok) {
        if (!extra.length) throw new Error('MusicBrainz is busy right now. Try again in a moment.');
        return extra.map(({ label, thumb, url }) => ({ label, thumb, url }));
    }
    const seen = new Set();
    const out = [];
    for (const rel of (await r.json()).releases || []) {
        const group = rel['release-group'] && rel['release-group'].id;
        if (group && seen.has(group)) continue;
        if (group) seen.add(group);
        const by = ((rel['artist-credit'] || []).map(a => a.name).join(', ')) || '';
        out.push({
            label: [rel.title, by, (rel.date || '').slice(0, 4), 'MusicBrainz'].filter(Boolean).join(' · '),
            thumb: `https://coverartarchive.org/release/${rel.id}/front-250`,
            url: `https://coverartarchive.org/release/${rel.id}/front-500`,
        });
        if (out.length >= limit) break;
    }
    for (const { label, thumb, url } of extra) out.push({ label, thumb, url });
    return out;
}

// Does MusicBrainz know a release with this title (and artist)? true / false, or null when it can't be asked (offline, busy).
async function albumExists({ album, artist }, { fetchFn = fetch } = {}) {
    if (!album) return null;
    const q = s => `"${String(s).replace(/["\\]/g, ' ')}"`;
    const query = `release:${q(album)}${artist ? ` AND artist:${q(artist)}` : ''}`;
    try {
        const r = await politely(() => fetchFn(`https://musicbrainz.org/ws/2/release/?fmt=json&limit=3&query=${encodeURIComponent(query)}`, { headers: { 'User-Agent': UA, Accept: 'application/json' }, signal: AbortSignal.timeout(12000) }));
        if (!r.ok) return null;
        return ((await r.json()).releases || []).some(x => (x.score ?? 100) >= 90);
    } catch { return null; }
}

module.exports = { UA, politely, gameCovers, similarity, gameTitle, bestMatch, packIcon, albumExists, showCovers, folderPicture, onlineCover, groupCover, savedGroupCover, coverCandidates, PIC_RE };
