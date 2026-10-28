// GIPHY: GIFs and stickers. Free key from https://developers.giphy.com/. Off by default.
// GIPHY also gives each GIF as an MP4, so that's what gets downloaded (Resolve handles MP4s
// far better than GIFs). Stickers have a transparent background: their GIF is downloaded and
// turned into a video with transparency (ProRes 4444) by main.js.
// Most GIFs are clips of films and shows, not stock, so the rights are unknown; GIPHY's rules
// ask for "Powered by GIPHY" wherever results are shown (the panel's status bar).
const { assetKey, SourceError, getJson } = require('./common');

const NAME = 'giphy';
const KINDS = ['gif'];
const DEFAULT_OFF = true;
const API = 'https://api.giphy.com/v1';

function num(v) { return Number(v) || 0; }

function asset(g, sticker) {
    const im = g.images || {};
    const o = im.original || {};
    const small = im.fixed_width || {};
    const still = (im.fixed_width_still || im.original_still || {}).url || small.url || '';
    const user = g.user || {};
    return {
        key: assetKey(NAME, 'video', g.id), source: NAME, id: g.id, kind: 'video', gif: true, sticker: !!sticker,
        title: (g.title || '').replace(/\s+GIF(\s+by\s+.*)?$/i, '').trim() || (sticker ? 'Sticker' : 'GIF'),
        tags: g.slug || '',
        author: user.display_name || g.username || '', authorUrl: user.profile_url || '',
        pageUrl: g.url || `https://giphy.com/gifs/${g.id}`,
        thumb: still,
        // Hover: GIFs play their small MP4, stickers swap to their animated picture (it keeps the transparency).
        preview: sticker ? '' : small.mp4 || '', previewLarge: sticker ? '' : o.mp4 || small.mp4 || '',
        hoverImage: sticker ? small.webp || small.url || '' : '',
        stillPreview: sticker ? o.webp || o.url || '' : '',
        duration: 0, width: num(o.width), height: num(o.height),
        license: 'GIPHY: check the rights yourself', licenseUrl: 'https://support.giphy.com/hc/en-us/articles/360020027752-GIPHY-Terms-of-Service',
        credit: true, nc: false, rightsUnknown: true,
        variants: sticker
            ? (o.url ? [{ quality: 'alpha', url: o.url, ext: 'gif', width: num(o.width), height: num(o.height) }] : [])
            : (o.mp4 ? [{ quality: 'original', url: o.mp4, ext: 'mp4', width: num(o.width), height: num(o.height) }] : []),
    };
}

// gifType: 'gifs' | 'stickers'
async function search({ query, page, perPage, gifType }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add a free GIPHY API key in Settings to search GIFs.', { needsKey: true });
    const sticker = gifType === 'stickers';
    const limit = Math.min(50, perPage);
    const p = new URLSearchParams({ api_key: key, limit: String(limit), offset: String((page - 1) * limit), rating: 'pg-13' });
    if (query) { p.set('q', query); p.set('lang', 'en'); }
    const url = `${API}/${sticker ? 'stickers' : 'gifs'}/${query ? 'search' : 'trending'}?${p}`;
    const data = await getJson(fetchFn, 'GIPHY', url);
    if (data.meta && data.meta.status && data.meta.status !== 200) throw new SourceError(NAME, `GIPHY: ${data.meta.msg || 'search failed'}`, { needsKey: data.meta.status === 401 || data.meta.status === 403 });
    const items = (data.data || []).map(g => asset(g, sticker)).filter(a => a.variants.length);
    const pg = data.pagination || {};
    const total = num(pg.total_count);
    return { items, total, hasMore: num(pg.offset) + num(pg.count) < total };
}

module.exports = { NAME, KINDS, DEFAULT_OFF, search, asset, label: 'GIPHY', keyUrl: 'https://developers.giphy.com/dashboard/' };
