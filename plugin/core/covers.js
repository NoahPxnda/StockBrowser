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
    if (group.type !== 'album') return localMedia.thumb(group.first, 'video');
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
    const r = await politely(() => fetchFn(`https://musicbrainz.org/ws/2/release/?fmt=json&limit=${limit * 2}&query=${encodeURIComponent(query)}`, { headers: { 'User-Agent': UA, Accept: 'application/json' } }));
    if (!r.ok) throw new Error('MusicBrainz is busy right now. Try again in a moment.');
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
    return out;
}

module.exports = { folderPicture, onlineCover, groupCover, coverCandidates, PIC_RE };
