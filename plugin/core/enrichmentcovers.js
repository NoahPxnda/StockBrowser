const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const covers = require('./covers');
const { throwIfCancelled } = require('./cancel');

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

const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const mbid = value => typeof value === 'string' && IDS.musicbrainz.test(value);
const pictureId = value => (typeof value === 'string' || Number.isSafeInteger(value)) && /^\d{1,20}$/.test(String(value)) ? String(value) : null;
const str = value => typeof value === 'string' ? clip(value) : '';
const position = value => Number.isInteger(value) && value > 0 && value <= 999 ? value : null;
function releaseArtists(list) {
    const byId = new Map();
    for (const credit of (Array.isArray(list) ? list : []).slice(0, 40)) {
        const artist = credit?.artist;
        const name = str(credit?.name) || str(artist?.name);
        if (record(artist) && mbid(artist.id) && name) byId.set(artist.id, { id: artist.id, name });
    }
    return [...byId.values()];
}

function releaseRecord(raw, id) {
    if (!record(raw) || raw.id !== id || !str(raw.title) || !Array.isArray(raw.media) || raw.media.length > 100) return null;
    const tracks = [];
    for (const medium of raw.media) {
        if (!record(medium) || !Array.isArray(medium.tracks) || tracks.length + medium.tracks.length > 500) return null;
        for (const track of medium.tracks) {
            if (!record(track)) return null;
            const recording = record(track.recording) ? track.recording : {};
            const workIds = [], composers = [];
            for (const relation of (Array.isArray(recording.relations) ? recording.relations : []).slice(0, 100)) {
                if (relation?.type !== 'performance' || !record(relation.work) || !mbid(relation.work.id)) continue;
                workIds.push(relation.work.id);
                for (const credit of (Array.isArray(relation.work.relations) ? relation.work.relations : []).slice(0, 100)) {
                    if (credit?.type === 'composer') composers.push(...releaseArtists([credit]));
                }
            }
            tracks.push({ disc: position(medium.position), track: position(track.position), title: str(track.title) || str(recording.title),
                duration: Number.isFinite(track.length) && track.length > 0 ? track.length / 1000 : null,
                recordingId: mbid(recording.id) ? recording.id : null,
                artists: releaseArtists(recording['artist-credit']), composers: [...new Map(composers.map(p => [p.id, p])).values()].slice(0, 40),
                workIds: [...new Set(workIds)].slice(0, 40) });
        }
    }
    return { releaseId: id, releaseGroupId: mbid(raw['release-group']?.id) ? raw['release-group'].id : null,
        title: str(raw.title), date: str(raw.date), country: str(raw.country), status: str(raw.status), albumArtists: releaseArtists(raw['artist-credit']), tracks };
}

// Opt-in identity evidence, not cover selection. One preview shares the request budget and successful-response cache.
async function releaseEvidence({ queries }, { fetchFn = fetch, politely = covers.politely, signal, budget = { remaining: 32, cache: new Map() } } = {}) {
    throwIfCancelled(signal);
    if (!Array.isArray(queries) || queries.length < 1 || queries.length > 2
        || queries.some(q => typeof q !== 'string' || q.length > 500 || !q.startsWith('release:') || /[\\/\r\n]/.test(q))) throw new Error('Invalid album query.');
    if (!Number.isInteger(budget.remaining) || budget.remaining < 0 || budget.remaining > 32 || !(budget.cache instanceof Map)) throw new Error('Invalid album request budget.');
    const get = async (address, releaseBody = false) => {
        throwIfCancelled(signal);
        if (budget.cache.has(address)) return budget.cache.get(address);
        if (!budget.remaining) return { state: 'incomplete' };
        budget.remaining--;
        const guard = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(LIMITS.LOOKUP_MS)]);
        const musicbrainz = new URL(address).hostname === 'musicbrainz.org';
        try {
            let url = address, response;
            for (let hops = 0; ; hops++) {
                throwIfCancelled(signal);
                const perform = () => fetchFn(url, { redirect: 'manual', headers: { 'User-Agent': covers.UA, Accept: 'application/json' }, signal: guard });
                response = await (musicbrainz ? politely(perform) : perform());
                if (!(response.status >= 300 && response.status < 400)) break;
                if (hops >= LIMITS.REDIRECTS || !response.headers.get('location')) return { state: 'incomplete' };
                const next = new URL(response.headers.get('location'), url).href;
                url = usableUrl(next, musicbrainz ? /^https:\/\/musicbrainz\.org\// : /^https:\/\/(coverartarchive\.org|archive\.org|[\w.-]+\.archive\.org)\//);
                if (!url) return { state: 'incomplete' };
            }
            throwIfCancelled(signal);
            if (response.status === 404 && !musicbrainz) {
                const result = { state: 'completed', missing: true, data: { images: [] } };
                budget.cache.set(address, result);
                return result;
            }
            if (!response.ok) return { state: 'incomplete' };
            const data = JSON.parse((await readCapped(response, releaseBody ? 4 * 1024 * 1024 : LIMITS.JSON_BYTES)).toString('utf8'));
            throwIfCancelled(signal);
            if (!record(data)) return { state: 'incomplete' };
            const result = { state: 'completed', data };
            budget.cache.set(address, result);
            return result;
        } catch { throwIfCancelled(signal); return { state: 'incomplete' }; }
    };
    let incomplete = false;
    const hits = new Set();
    for (const query of queries) {
        const found = await get(`https://musicbrainz.org/ws/2/release/?fmt=json&limit=8&query=${encodeURIComponent(query)}`);
        if (found.state !== 'completed' || !Array.isArray(found.data?.releases)) { incomplete = true; continue; }
        for (const hit of found.data.releases.slice(0, 8)) if (mbid(hit?.id)) hits.add(hit.id);
    }
    const releases = [];
    for (const id of [...hits].slice(0, 3)) {
        const found = await get(`https://musicbrainz.org/ws/2/release/${id}?fmt=json&inc=artist-credits+recordings+release-groups+recording-level-rels+work-level-rels+work-rels+artist-rels`, true);
        const release = found.state === 'completed' ? releaseRecord(found.data, id) : null;
        if (!release) { incomplete = true; continue; }
        const art = await get(`https://coverartarchive.org/release/${id}`);
        const validArt = art.state === 'completed' && Array.isArray(art.data?.images);
        release.artworkState = validArt ? 'completed' : 'incomplete';
        release.artwork = validArt ? art.data.images.slice(0, 20).filter(image => record(image) && pictureId(image.id)).map(image => ({
            imageId: pictureId(image.id), front: image.front === true, approved: image.approved === true,
            types: Array.isArray(image.types) ? image.types.slice(0, 10).map(str).filter(Boolean) : [], comment: str(image.comment) })) : [];
        if (!validArt) incomplete = true;
        releases.push(release);
    }
    throwIfCancelled(signal);
    return { searchState: incomplete ? 'incomplete' : 'completed', releases };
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

module.exports = { readCapped, evidence, releaseEvidence, stage, createCovers, LIMITS, SOURCES, BLOB };
