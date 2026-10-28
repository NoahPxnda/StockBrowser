// Pexels: videos and photos. https://www.pexels.com/api/documentation/
const { qualityLabel, assetKey, extFromUrl, SourceError, getJson } = require('./common');

const NAME = 'pexels';
const KINDS = ['video', 'image'];
const PEXELS_ORIENTATION = { landscape: 'landscape', portrait: 'portrait', square: 'square' };

function videoAsset(v) {
    const variants = (v.video_files || [])
        .filter(f => f.link && f.width && f.height && (f.file_type || '').startsWith('video/'))
        .map(f => ({
            quality: qualityLabel(f.width, f.height),
            width: f.width, height: f.height, fps: f.fps,
            url: f.link, ext: extFromUrl(f.link, 'mp4'), bytes: f.size || null,
        }));
    // Hover preview: the smallest file that still looks OK in a card.
    const byShort = [...variants].sort((a, b) => Math.min(a.width, a.height) - Math.min(b.width, b.height));
    const preview = byShort.find(f => Math.min(f.width, f.height) >= 360) || byShort[byShort.length - 1];
    const slug = (/\/video\/([a-z0-9-]+)-\d+\/?$/i.exec(v.url || '') || [])[1] || '';
    return {
        key: assetKey(NAME, 'video', v.id), source: NAME, id: String(v.id), kind: 'video',
        title: slug ? slug.replace(/-/g, ' ') : `Pexels video ${v.id}`,
        tags: slug.replace(/-/g, ' '),
        author: v.user?.name || '', authorUrl: v.user?.url || '', pageUrl: v.url || '',
        thumb: v.image || '', preview: preview?.url || '', previewLarge: preview?.url || '',
        duration: v.duration || 0, width: v.width, height: v.height,
        license: 'Pexels License', licenseUrl: 'https://www.pexels.com/license/', credit: false,
        variants,
    };
}

function photoAsset(p) {
    const src = p.src || {};
    const variants = [
        { quality: 'large', width: null, height: null, url: src.large2x || src.large, ext: 'jpg' },
        { quality: 'original', width: p.width, height: p.height, url: src.original, ext: extFromUrl(src.original, 'jpg') },
    ].filter(v => v.url);
    return {
        key: assetKey(NAME, 'image', p.id), source: NAME, id: String(p.id), kind: 'image',
        title: p.alt || `Pexels photo ${p.id}`, tags: p.alt || '',
        author: p.photographer || '', authorUrl: p.photographer_url || '', pageUrl: p.url || '',
        thumb: src.medium || src.small || '', preview: src.large || src.medium || '', previewLarge: src.large2x || src.large || '',
        duration: 0, width: p.width, height: p.height,
        license: 'Pexels License', licenseUrl: 'https://www.pexels.com/license/', credit: false,
        variants,
    };
}

// Pexels "size" is a minimum: large = 4K, medium = Full HD, small = HD.
const PEXELS_SIZE = { '4k': 'large', '1080p': 'medium', '720p': 'small' };

async function search({ query, kind, orientation, minQuality, page, perPage }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add a free Pexels API key in Settings to search Pexels.', { needsKey: true });
    const p = new URLSearchParams({ page: String(page), per_page: String(perPage) });
    if (query) p.set('query', query);
    if (PEXELS_ORIENTATION[orientation]) p.set('orientation', PEXELS_ORIENTATION[orientation]);
    if (query && PEXELS_SIZE[minQuality]) p.set('size', PEXELS_SIZE[minQuality]);
    const headers = { Authorization: key };

    if (kind === 'video') {
        const url = query ? `https://api.pexels.com/videos/search?${p}` : `https://api.pexels.com/videos/popular?${p}`;
        const data = await getJson(fetchFn, NAME, url, headers);
        const items = (data.videos || []).map(videoAsset).filter(a => a.variants.length);
        return { items, total: data.total_results || items.length, hasMore: !!data.next_page };
    }
    const url = query ? `https://api.pexels.com/v1/search?${p}` : `https://api.pexels.com/v1/curated?${p}`;
    const data = await getJson(fetchFn, NAME, url, headers);
    const items = (data.photos || []).map(photoAsset).filter(a => a.variants.length);
    return { items, total: data.total_results || items.length, hasMore: !!data.next_page };
}

module.exports = { NAME, KINDS, search, videoAsset, photoAsset, label: 'Pexels', keyUrl: 'https://www.pexels.com/api/new/' };
