// Poly Haven: CC0 textures. No key. https://api.polyhaven.com/  (asks for a User-Agent naming the app)
// There's no search endpoint: the whole texture list (~900) comes in one response, so it's
// fetched once and searched here. Each texture's files are looked up when it's opened or used.
const { assetKey, SourceError, getJson } = require('./common');

const NAME = 'polyhaven';
const KINDS = ['texture'];
const HEADERS = { 'User-Agent': 'StockBrowser/1.0 (DaVinci Resolve panel)' };
const LIST_MS = 6 * 60 * 60 * 1000;
const SIZES = ['1k', '2k', '4k', '8k'];

let list = null; // { at, items: [{ id, ...meta }] }

async function catalog(fetchFn) {
    if (list && Date.now() - list.at < LIST_MS) return list.items;
    const data = await getJson(fetchFn, 'Poly Haven', 'https://api.polyhaven.com/assets?type=textures', HEADERS);
    list = { at: Date.now(), items: Object.entries(data).map(([id, m]) => ({ id, ...m })) };
    return list.items;
}

function asset(m) {
    const [w, h] = m.max_resolution || [0, 0];
    return {
        key: assetKey(NAME, 'image', m.id), source: NAME, id: m.id, kind: 'image', texture: true,
        title: m.name || m.id, tags: [...(m.tags || []), ...(m.categories || [])].join(', '),
        author: Object.keys(m.authors || {}).join(', '), authorUrl: '',
        pageUrl: `https://polyhaven.com/a/${encodeURIComponent(m.id)}`,
        thumb: `https://cdn.polyhaven.com/asset_img/thumbs/${encodeURIComponent(m.id)}.png?width=320&height=320`,
        preview: '', previewLarge: '',
        duration: 0, width: w, height: h,
        license: 'CC0', licenseUrl: 'https://polyhaven.com/license', credit: false, nc: false,
        lazy: true, variants: [],
    };
}

function matches(m, words) {
    const hay = `${m.id} ${m.name} ${(m.tags || []).join(' ')} ${(m.categories || []).join(' ')}`.toLowerCase();
    return words.every(w => hay.includes(w));
}

async function search({ query, page, perPage, sort }, { fetchFn }) {
    let items;
    try {
        items = await catalog(fetchFn);
    } catch (e) {
        throw new SourceError(NAME, e.message);
    }
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
    const hits = items.filter(m => matches(m, words))
        .sort((a, b) => (sort === 'latest' ? (b.date_published || 0) - (a.date_published || 0) : (b.download_count || 0) - (a.download_count || 0)));
    const start = (page - 1) * perPage;
    return { items: hits.slice(start, start + perPage).map(asset), total: hits.length, hasMore: start + perPage < hits.length };
}

// The flat colour map ("Diffuse") in each size, as JPG.
async function resolve(a, fetchFn) {
    const files = await getJson(fetchFn, 'Poly Haven', `https://api.polyhaven.com/files/${encodeURIComponent(a.id)}`, HEADERS);
    const diffuse = files.Diffuse || files.diff || {};
    const variants = SIZES.filter(s => diffuse[s] && diffuse[s].jpg)
        .map(s => ({ quality: s, url: diffuse[s].jpg.url, ext: 'jpg', bytes: diffuse[s].jpg.size || null }));
    const preview = (variants.find(v => v.quality === '1k') || variants[0] || {}).url || '';
    return { ...a, variants, preview, previewLarge: preview, lazy: false };
}

module.exports = { NAME, KINDS, search, resolve, asset, label: 'Poly Haven', keyUrl: '', _reset: () => { list = null; } };
