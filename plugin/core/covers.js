// Covers for albums, series and seasons in your folders: a picture in the folder first
// (cover.jpg, folder.jpg, poster.jpg...), then for albums the picture inside the first track,
// then (when switched on) MusicBrainz + Cover Art Archive (free, no key). Online answers are
// cached on disk, "nothing found" too, so each album is looked up once.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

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
        out.push({ title: r.collectionName, label: [r.collectionName, r.artistName, (r.releaseDate || '').slice(0, 4)].filter(Boolean).join(' · '), thumb: r.artworkUrl100.replace('100x100bb', '250x250bb'), url: r.artworkUrl100.replace('100x100bb', '600x600bb') });
    }
    for (const r of (deezer && deezer.data) || []) {
        if (!r.cover_medium) continue;
        out.push({ title: r.title, label: [r.title, r.artist && r.artist.name].filter(Boolean).join(' · '), thumb: r.cover_medium, url: r.cover_xl || r.cover_big || r.cover_medium });
    }
    return out;
}

// MusicBrainz asks for at most one request a second.
let lastCall = 0;
async function politely(fn) {
    const wait = lastCall + 1100 - Date.now();
    lastCall = Math.max(Date.now(), lastCall + 1100);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    return fn();
}

// { album, artist } -> a JPEG path in cacheDir, or null.
async function onlineCover({ album, artist }, { fetchFn = fetch, cacheDir }) {
    if (!album) return null;
    const id = crypto.createHash('sha1').update(`${album}|${artist || ''}`.toLowerCase()).digest('hex').slice(0, 20);
    const out = path.join(cacheDir, `mb-${id}.jpg`);
    const none = `${out}.none`;
    if (fs.existsSync(out)) return out;
    if (fs.existsSync(none)) return null;
    const q = s => `"${String(s).replace(/["\\]/g, ' ')}"`;
    const query = `release:${q(album)}${artist ? ` AND artist:${q(artist)}` : ''}`;
    try {
        const r = await politely(() => fetchFn(`https://musicbrainz.org/ws/2/release/?fmt=json&limit=3&query=${encodeURIComponent(query)}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } }));
        if (!r.ok) return null; // busy or offline: try again another time
        const releases = ((await r.json()).releases || []).filter(x => (x.score ?? 100) >= 90);
        for (const rel of releases) {
            const urls = [`https://coverartarchive.org/release/${rel.id}/front-250`];
            if (rel['release-group']) urls.push(`https://coverartarchive.org/release-group/${rel['release-group'].id}/front-250`);
            for (const url of urls) {
                const img = await fetchFn(url, { headers: { 'User-Agent': UA } }).catch(() => null);
                if (img && img.ok) {
                    fs.writeFileSync(out, Buffer.from(await img.arrayBuffer()));
                    return out;
                }
            }
        }
        // Not there (or no picture): iTunes and Deezer, taking the first answer whose title is the album.
        const want = norm(album);
        for (const c of await otherCovers({ album, artist }, fetchFn, 5)) {
            const t = norm(c.title);
            if (!t || !(t.includes(want) || want.includes(t))) continue;
            const img = await fetchFn(c.url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(15000) }).catch(() => null);
            if (img && img.ok) { fs.writeFileSync(out, Buffer.from(await img.arrayBuffer())); return out; }
        }
        fs.writeFileSync(none, '');
    } catch { /* offline: no cover this time */ }
    return null;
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
    if (!group.first) return null;
    if (group.type === 'pack') return null;
    if (group.type !== 'album' && group.type !== 'franchise') return localMedia.thumb(group.first, 'video');
    const inside = await localMedia.embeddedCover(group.first).catch(() => null);
    if (inside || !online) return inside;
    const t = await localMedia.tags(group.first).catch(() => null) || {};
    return onlineCover({ album: t.album || group.album, artist: t.album_artist || t.artist || group.artist }, { fetchFn, cacheDir });
}

// Cover choices for the "Find covers online" dialog: up to `limit` releases from MusicBrainz, each with its
// Cover Art Archive picture (a missing picture is simply not shown by the dialog).
// [{ label, thumb, url }]
async function coverCandidates({ album, artist }, { fetchFn = fetch, limit = 8 } = {}) {
    if (!album) return [];
    const q = s => `"${String(s).replace(/["\\]/g, ' ')}"`;
    const query = `release:${q(album)}${artist ? ` AND artist:${q(artist)}` : ''}`;
    const others = otherCovers({ album, artist }, fetchFn, limit);
    const r = await politely(() => fetchFn(`https://musicbrainz.org/ws/2/release/?fmt=json&limit=${limit * 2}&query=${encodeURIComponent(query)}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } })).catch(() => null);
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
            label: [rel.title, by, (rel.date || '').slice(0, 4)].filter(Boolean).join(' · '),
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
        const r = await politely(() => fetchFn(`https://musicbrainz.org/ws/2/release/?fmt=json&limit=3&query=${encodeURIComponent(query)}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } }));
        if (!r.ok) return null;
        return ((await r.json()).releases || []).some(x => (x.score ?? 100) >= 90);
    } catch { return null; }
}

module.exports = { albumExists, folderPicture, onlineCover, groupCover, coverCandidates, PIC_RE };
