// Unsplash: high-quality photos. Free key. https://unsplash.com/documentation
// API rules: show the photographer and Unsplash (the panel's byline does), and tell
// Unsplash when a photo is downloaded (download_location, see beforeDownload in main.js).
// The Unsplash License itself needs no credit in your video.
const { assetKey, SourceError, getJson } = require('./common');

const NAME = 'unsplash';
const KINDS = ['image'];
const DEFAULT_OFF = true;
const ORIENTATION = { landscape: 'landscape', portrait: 'portrait', square: 'squarish' };

function asset(p) {
    const u = p.urls || {};
    return {
        key: assetKey(NAME, 'image', p.id), source: NAME, id: p.id, kind: 'image',
        title: p.description || p.alt_description || `Unsplash photo ${p.id}`,
        tags: [p.alt_description, ...(p.tags || []).map(t => t.title)].filter(Boolean).join(', '),
        author: p.user?.name || '', authorUrl: p.user?.links?.html || '', pageUrl: p.links?.html || '',
        thumb: u.small || u.thumb || '', preview: u.regular || '', previewLarge: u.regular || '',
        duration: 0, width: p.width || 0, height: p.height || 0,
        license: 'Unsplash License', licenseUrl: 'https://unsplash.com/license', credit: false, nc: false,
        downloadPing: p.links?.download_location || '',
        variants: [
            u.regular ? { quality: 'large', url: u.regular, ext: 'jpg' } : null,
            u.full ? { quality: 'original', url: u.full, ext: 'jpg', width: p.width, height: p.height } : null,
        ].filter(Boolean),
    };
}

async function search({ query, orientation, sort, page, perPage }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add a free Unsplash API key in Settings to search Unsplash.', { needsKey: true });
    const headers = { Authorization: `Client-ID ${key}`, 'Accept-Version': 'v1' };
    const p = new URLSearchParams({ page: String(page), per_page: String(Math.min(30, perPage)) });
    if (!query) {
        p.set('order_by', 'latest');
        const list = await getJson(fetchFn, 'Unsplash', `https://api.unsplash.com/photos?${p}`, headers);
        const items = (Array.isArray(list) ? list : []).map(asset);
        return { items, total: items.length, hasMore: items.length > 0 };
    }
    p.set('query', query);
    if (ORIENTATION[orientation]) p.set('orientation', ORIENTATION[orientation]);
    if (sort === 'latest') p.set('order_by', 'latest');
    const data = await getJson(fetchFn, 'Unsplash', `https://api.unsplash.com/search/photos?${p}`, headers);
    return { items: (data.results || []).map(asset), total: data.total || 0, hasMore: page < (data.total_pages || 0) };
}

// Unsplash asks to be told about each download.
function beforeDownload(a, key, fetchFn) {
    if (!a.downloadPing || !key) return Promise.resolve();
    return fetchFn(a.downloadPing, { headers: { Authorization: `Client-ID ${key}` }, signal: AbortSignal.timeout(10000) }).then(() => {}, () => {});
}

module.exports = { NAME, KINDS, DEFAULT_OFF, search, asset, beforeDownload, label: 'Unsplash', keyUrl: 'https://unsplash.com/oauth/applications' };
