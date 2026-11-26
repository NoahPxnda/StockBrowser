// KLIPY: GIFs and stickers, the service Discord, WhatsApp and Bluesky switched to when Google shut
// down the Tenor API (30 June 2026). Free key from https://partner.klipy.com/ (test keys: 100
// requests an hour; production access is a form there). Off by default. KLIPY asks for
// "Powered by KLIPY" where its results show (the panel's status bar).
// Like GIPHY: GIFs download as MP4, stickers as their GIF (made see-through by main.js).
// API: https://docs.klipy.com/gifs-api/gifs-search-api
const { assetKey, SourceError, getJson } = require('./common');

const NAME = 'klipy';
const KINDS = ['gif'];
const DEFAULT_OFF = true;
const API = 'https://api.klipy.com/api/v1';

function num(v) { return Number(v) || 0; }

// file: { hd, md, sm, xs } -> each { gif, webp, mp4, webm, jpg } -> { url, width, height, size }
function pick(file, size, format) {
    for (const s of [size, 'hd', 'md', 'sm', 'xs']) {
        const f = file && file[s] && file[s][format];
        if (f && f.url) return f;
    }
    return null;
}

function asset(g, sticker) {
    const file = g.file || {};
    const big = sticker ? pick(file, 'hd', 'gif') : pick(file, 'hd', 'mp4');
    const still = pick(file, 'sm', 'jpg') || pick(file, 'sm', 'webp') || pick(file, 'sm', 'gif');
    const small = pick(file, 'sm', sticker ? 'webp' : 'mp4');
    return {
        key: assetKey(NAME, 'video', g.id), source: NAME, id: String(g.id), kind: 'video', gif: true, sticker: !!sticker,
        title: g.title || (sticker ? 'Sticker' : 'GIF'), tags: (g.tags || []).join(', '),
        author: 'KLIPY', authorUrl: '', pageUrl: g.slug ? `https://klipy.com/${sticker ? 'stickers' : 'gifs'}/${g.slug}` : 'https://klipy.com/',
        thumb: still ? still.url : '',
        preview: sticker ? '' : (small || {}).url || '', previewLarge: sticker ? '' : (big || {}).url || '',
        hoverImage: sticker ? (small || {}).url || '' : '',
        stillPreview: sticker ? (pick(file, 'hd', 'webp') || big || {}).url || '' : '',
        duration: 0, width: num((big || {}).width), height: num((big || {}).height),
        license: 'KLIPY: check the rights yourself', licenseUrl: 'https://klipy.com/terms',
        credit: true, nc: false, rightsUnknown: true,
        variants: big ? [{ quality: sticker ? 'alpha' : 'original', url: big.url, ext: sticker ? 'gif' : 'mp4', width: num(big.width), height: num(big.height) }] : [],
    };
}

// gifType: 'gifs' | 'stickers'; customerId: a stable anonymous ID for this install (KLIPY asks for one).
async function search({ query, page, perPage, gifType }, { key, fetchFn, settings }) {
    if (!key) throw new SourceError(NAME, 'Add a free KLIPY API key in Settings to search KLIPY.', { needsKey: true });
    const sticker = gifType === 'stickers';
    const p = new URLSearchParams({ page: String(page || 1), per_page: String(Math.max(8, Math.min(50, perPage))), content_filter: 'medium' });
    const customer = settings && settings.get('klipyCustomer');
    if (customer) p.set('customer_id', customer);
    if (query) p.set('q', query);
    const url = `${API}/${encodeURIComponent(key)}/${sticker ? 'stickers' : 'gifs'}/${query ? 'search' : 'trending'}?${p}`;
    let data;
    try {
        data = await getJson(fetchFn, 'KLIPY', url);
    } catch (e) {
        // A wrong key is answered with "not found".
        if (/HTTP 404/.test(e.message)) throw new SourceError(NAME, 'KLIPY rejected the API key. Check it in Settings.', { needsKey: true });
        throw e;
    }
    if (data.result === false) throw new SourceError(NAME, `KLIPY: ${data.message || 'search failed'}`);
    const d = data.data || {};
    const items = (d.data || []).filter(g => g && g.type !== 'ad').map(g => asset(g, sticker)).filter(a => a.variants.length);
    return { items, total: items.length, hasMore: !!d.has_next };
}

module.exports = { NAME, KINDS, DEFAULT_OFF, search, asset, label: 'KLIPY', keyUrl: 'https://partner.klipy.com/' };
