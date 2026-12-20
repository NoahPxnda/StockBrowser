// Brave discovers images on the web; search results do not grant reuse rights.
const { createHash } = require('node:crypto');
const { assetKey, extFromUrl, SourceError, getJson } = require('./common');

const NAME = 'brave';
const KINDS = ['image'];
const DEFAULT_NOT_IN_ALL = true;

function webUrl(value) {
    if (typeof value !== 'string') return '';
    try {
        const url = new URL(value);
        return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password ? url.href : '';
    } catch { return ''; }
}

function asset(row) {
    const file = webUrl(row?.properties?.url);
    const pageUrl = webUrl(row?.url);
    if (!file || !pageUrl) return null;
    const id = createHash('sha256').update(file).digest('hex').slice(0, 32);
    const width = Math.max(0, Number(row.properties.width) || 0);
    const height = Math.max(0, Number(row.properties.height) || 0);
    const thumb = webUrl(row.thumbnail?.src) || webUrl(row.properties.placeholder) || file;
    // shortcut: extensionless image endpoints use jpg; use response MIME detection if real downloads need it.
    const ext = extFromUrl(file, 'jpg');
    return {
        key: assetKey(NAME, 'image', id), source: NAME, id, kind: 'image',
        title: typeof row.title === 'string' && row.title.trim() ? row.title : 'Web image',
        tags: '', author: '', authorUrl: '', pageUrl,
        thumb, preview: thumb, previewLarge: file, duration: 0, width, height,
        license: 'Web image: check the rights at the source', licenseUrl: pageUrl,
        rightsUnknown: true, credit: true, nc: false,
        variants: [{ quality: 'original', url: file, ext: /^(jpe?g|png|webp|gif|avif|bmp|tiff?)$/i.test(ext) ? ext : 'jpg', width, height }],
    };
}

async function search({ query, page = 1 }, { key, fetchFn }) {
    if (!key?.trim()) throw new SourceError(NAME, 'Add a Brave Search API key in Settings to search Brave.', { needsKey: true });
    if (page > 1) return { items: [], total: 0, hasMore: false };
    const q = (query || '').trim() || 'nature';
    if (q.length > 400 || q.split(/\s+/).length > 50) throw new SourceError(NAME, 'Brave searches allow up to 400 characters and 50 words. Shorten the search.');
    // Images have no offset: retrieve one batch, never repeat it as another page.
    const params = new URLSearchParams({ q, count: '200', safesearch: 'strict' });
    const data = await getJson(fetchFn, 'Brave', `https://api.search.brave.com/res/v1/images/search?${params}`, { 'X-Subscription-Token': key.trim(), Accept: 'application/json' });
    const items = (Array.isArray(data?.results) ? data.results : []).map(asset).filter(Boolean);
    return { items, total: items.length, hasMore: false };
}

module.exports = { NAME, KINDS, DEFAULT_NOT_IN_ALL, search, asset, label: 'Brave', keyUrl: 'https://api-dashboard.search.brave.com/register' };
