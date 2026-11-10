const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const covers = require('./covers');

// Cover evidence and immutable staging for the album review. The host builds every candidate from typed service
// fields and every download address from a validated identifier; the AI only ever picks an opaque token.
const LIMITS = { ROWS: 8, JSON_BYTES: 512 * 1024, IMAGE_BYTES: 8 * 1024 * 1024, IMAGE_MS: 20000, LOOKUP_MS: 12000, REDIRECTS: 3, MIN_PX: 16, MAX_PX: 8000, CACHE_BYTES: 256 * 1024 * 1024 };
const SOURCES = { musicbrainz: 'MusicBrainz', itunes: 'iTunes', deezer: 'Deezer' };
const IDS = { musicbrainz: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, itunes: /^\d{1,15}$/, deezer: /^\d{1,15}$/ };
const BLOB = /^[0-9a-f]{64}\.(jpg|png|webp)$/;
const norm = s => String(s ?? '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const clip = s => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, 200);

// Body text, refused as soon as it exceeds the cap (declared or streamed).
async function readCapped(res, max) {
    if (Number(res.headers.get('content-length')) > max) throw new Error('too large');
    const parts = [];
    let total = 0;
    if (res.body?.getReader) {
        const reader = res.body.getReader();
        for (let r = await reader.read(); !r.done; r = await reader.read()) {
            total += r.value.length;
            if (total > max) { reader.cancel().catch(() => {}); throw new Error('too large'); }
            parts.push(Buffer.from(r.value));
        }
    } else { const b = Buffer.from(await res.arrayBuffer()); if (b.length > max) throw new Error('too large'); parts.push(b); }
    return Buffer.concat(parts);
}

// One search per source, at most eight rows each; a missing, slow, oversized or malformed answer is just "no rows".
async function evidence({ album, artist }, { fetchFn = fetch, politely = covers.politely, signal } = {}) {
    const term = encodeURIComponent(`${album} ${artist}`.trim());
    const get = async (url, wait = f => f()) => {
        try {
            const res = await wait(() => fetchFn(url, { headers: { 'User-Agent': covers.UA, Accept: 'application/json' }, signal: AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(LIMITS.LOOKUP_MS)]) }));
            return res.ok ? JSON.parse((await readCapped(res, LIMITS.JSON_BYTES)).toString('utf8')) : null;
        } catch { return null; }
    };
    const q = s => `"${String(s).replace(/["\\]/g, ' ')}"`;
    const [m, i, d] = await Promise.all([
        get(`https://musicbrainz.org/ws/2/release/?fmt=json&limit=${LIMITS.ROWS}&query=${encodeURIComponent(`release:${q(album)} AND artist:${q(artist)}`)}`, politely),
        get(`https://itunes.apple.com/search?media=music&entity=album&limit=${LIMITS.ROWS}&term=${term}`),
        get(`https://api.deezer.com/search/album?limit=${LIMITS.ROWS}&q=${term}`),
    ]);
    const rows = {
        musicbrainz: (Array.isArray(m?.releases) ? m.releases : []).slice(0, LIMITS.ROWS).filter(x => (x.score ?? 100) >= 90).map(x => ({ sourceId: String(x.id), album: x.title, artist: (x['artist-credit'] || []).map(a => a?.name).join(', '), date: String(x.date || '').slice(0, 4),
            url: `https://coverartarchive.org/release/${x.id}/front-500` })),
        itunes: (Array.isArray(i?.results) ? i.results : []).slice(0, LIMITS.ROWS).filter(x => /^https:\/\/[\w-]+\.mzstatic\.com\//.test(x.artworkUrl100)).map(x => ({ sourceId: String(x.collectionId), album: x.collectionName, artist: x.artistName, date: String(x.releaseDate || '').slice(0, 4),
            url: x.artworkUrl100.replace('100x100bb', '600x600bb') })),
        deezer: (Array.isArray(d?.data) ? d.data : []).slice(0, LIMITS.ROWS).filter(x => /^https:\/\/[\w-]+\.dzcdn\.net\//.test(x.cover_xl)).map(x => ({ sourceId: String(x.id), album: x.title, artist: x.artist?.name, date: '', url: x.cover_xl })),
    };
    const options = [];
    let ambiguous = false;
    for (const [source, list] of Object.entries(rows)) {
        const exact = new Map();
        for (const r of list) if (IDS[source].test(r.sourceId) && norm(r.album) === norm(album) && norm(r.artist) === norm(artist) && !exact.has(r.sourceId)) exact.set(r.sourceId, { source, sourceId: r.sourceId, album: clip(r.album), artist: clip(r.artist), date: r.date, url: r.url });
        if (exact.size > 1) ambiguous = true;
        else options.push(...exact.values());
    }
    return ambiguous ? { options: [], ambiguous } : { options, ambiguous };
}

const SIGNATURES = [['jpg', b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, 'image/jpeg'], ['png', b => b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])), 'image/png'],
    ['webp', b => b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP', 'image/webp']];

function usableUrl(href, hosts) {
    let u;
    try { u = new URL(href); } catch { return null; }
    return u.protocol === 'https:' && !u.username && !u.password && !u.port && hosts.test(u.href) ? u.href : null;
}

// Download one candidate image under the full policy and store it as `<sha256>.<ext>`. Never overwrites a blob.
// Returns { blob } or { reason } (the album then simply gets no cover).
async function stage(option, { fetchFn = fetch, decode, hosts, dir, signal, cacheLimit = LIMITS.CACHE_BYTES, io = fs } = {}) {
    const guard = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(LIMITS.IMAGE_MS)]);
    try {
        let url = usableUrl(option.url, hosts), res;
        for (let hops = 0; ; hops++) {
            if (!url) return { reason: 'The cover address is not allowed.' };
            res = await fetchFn(url, { redirect: 'manual', headers: { 'User-Agent': covers.UA }, signal: guard });
            if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
                if (hops >= LIMITS.REDIRECTS) return { reason: 'The cover address redirected too often.' };
                url = usableUrl(new URL(res.headers.get('location'), url).href, hosts);
                continue;
            }
            break;
        }
        if (!res.ok) return { reason: 'The cover could not be downloaded.' };
        const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
        const buf = await readCapped(res, LIMITS.IMAGE_BYTES);
        const kind = buf.length ? SIGNATURES.find(([, test]) => test(buf)) : null;
        if (!kind || kind[2] !== type) return { reason: 'The cover is not a supported picture.' };
        const size = await decode(buf);
        if (!size || !(size.width >= LIMITS.MIN_PX && size.height >= LIMITS.MIN_PX && size.width <= LIMITS.MAX_PX && size.height <= LIMITS.MAX_PX)) return { reason: 'The cover picture could not be read or has unusable dimensions.' };
        const blob = `${crypto.createHash('sha256').update(buf).digest('hex')}.${kind[0]}`;
        const final = path.join(dir, blob);
        io.mkdirSync(dir, { recursive: true });
        if (io.existsSync(final)) return { blob };
        const used = io.readdirSync(dir).reduce((sum, n) => sum + (io.statSync(path.join(dir, n)).size || 0), 0);
        if (used + buf.length > cacheLimit) return { reason: 'The AI cover cache is full.' };
        const tmp = path.join(dir, `.${process.pid}-${blob}.tmp`);
        try {
            const fd = io.openSync(tmp, 'w');
            try { io.writeSync(fd, buf); io.fsyncSync(fd); } finally { io.closeSync(fd); }
            io.renameSync(tmp, final);
        } catch (error) { io.rmSync(tmp, { force: true }); throw error; }
        return { blob };
    } catch (error) {
        if (signal?.aborted) throw error;
        return { reason: error.message === 'too large' ? 'The cover is too large.' : 'The cover could not be downloaded.' };
    }
}

// The host's cover services for one review. manual(groupId) -> the deliberate cover choice or undefined;
// hasArt({ group, keys, path }) -> whether the album already shows working art.
function createCovers({ dir, fetchFn = fetch, decode, hosts, manual, hasArt = async () => false, politely, preview = null, cacheLimit, io = fs }) {
    const fileOf = blob => (BLOB.test(blob) ? path.join(dir, blob) : null);
    return {
        manual, hasArt, dir, file: fileOf,
        evidence: (query, { signal } = {}) => evidence(query, { fetchFn, politely, signal }),
        stage: (option, { signal } = {}) => stage(option, { fetchFn, decode, hosts, dir, signal, cacheLimit, io }),
        verify(blob) {
            const file = fileOf(blob);
            try { return !!file && crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') === blob.split('.')[0]; } catch { return false; }
        },
        preview: blob => { const file = fileOf(blob); try { return file && preview ? preview(file) : null; } catch { return null; } },
    };
}

module.exports = { evidence, stage, createCovers, LIMITS, SOURCES, BLOB };
