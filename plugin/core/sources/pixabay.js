// Pixabay: videos and images. https://pixabay.com/api/docs/
// Pixabay has no public API for its music and sound effects, so audio is not offered here.
const { qualityLabel, assetKey, extFromUrl, titleFromTags, SourceError, getJson } = require('./common');

const NAME = 'pixabay';
const KINDS = ['video', 'image', 'illustration'];
const PIXABAY_ORIENTATION = { landscape: 'horizontal', portrait: 'vertical' };

function userUrl(h) {
    return h.user && h.user_id ? `https://pixabay.com/users/${encodeURIComponent(h.user)}-${h.user_id}/` : '';
}

function videoAsset(h) {
    const v = h.videos || {};
    const variants = ['tiny', 'small', 'medium', 'large']
        .map(size => v[size])
        .filter(f => f && f.url && f.width && f.height)
        .map(f => ({
            quality: qualityLabel(f.width, f.height), width: f.width, height: f.height,
            url: f.url, ext: extFromUrl(f.url, 'mp4'), bytes: f.size || null,
        }));
    // Cards are a few hundred pixels wide: the 640 px still loads in a quarter of the time of the 1280 px one.
    const thumb = v.tiny?.thumbnail || v.small?.thumbnail || v.medium?.thumbnail || v.large?.thumbnail || '';
    const thumbLarge = v.medium?.thumbnail || v.large?.thumbnail || thumb;
    const big = v.large?.url ? v.large : v.medium;
    return {
        key: assetKey(NAME, 'video', h.id), source: NAME, id: String(h.id), kind: 'video',
        title: titleFromTags(h.tags, `Pixabay video ${h.id}`), tags: h.tags || '',
        author: h.user || '', authorUrl: userUrl(h), pageUrl: h.pageURL || '',
        thumb, thumbLarge, preview: (v.tiny?.url || v.small?.url || ''), previewLarge: (v.medium?.url || big?.url || ''),
        duration: h.duration || 0, width: big?.width || 0, height: big?.height || 0,
        license: 'Pixabay Content License', licenseUrl: 'https://pixabay.com/service/license-summary/', credit: false,
        variants,
    };
}

function imageAsset(h, illustration = '') {
    const variants = [
        // Pixabay only returns vectorURL to accounts with full access; otherwise the large PNG stands in.
        ...(h.vectorURL ? [{ quality: 'vector', width: null, height: null, url: h.vectorURL, ext: 'svg' }] : []),
        { quality: 'large', width: null, height: null, url: h.largeImageURL, ext: extFromUrl(h.largeImageURL, 'jpg') },
        // Full resolution (imageURL) is only returned to API accounts with full access.
        { quality: 'original', width: h.imageWidth, height: h.imageHeight, url: h.imageURL || h.largeImageURL, ext: extFromUrl(h.imageURL || h.largeImageURL, 'jpg') },
    ].filter(v => v.url);
    return {
        key: assetKey(NAME, 'image', h.id), source: NAME, id: String(h.id), kind: 'image',
        title: titleFromTags(h.tags, `Pixabay image ${h.id}`), tags: [h.tags, illustration].filter(Boolean).join(', '),
        ...(illustration ? { illustration: true } : {}),
        author: h.user || '', authorUrl: userUrl(h), pageUrl: h.pageURL || '',
        thumb: h.webformatURL || h.previewURL || '', preview: h.webformatURL || '', previewLarge: h.largeImageURL || h.webformatURL || '',
        duration: 0, width: h.imageWidth, height: h.imageHeight,
        license: 'Pixabay Content License', licenseUrl: 'https://pixabay.com/service/license-summary/', credit: false,
        variants,
    };
}

async function search({ query, kind, illustration, orientation, sort, page, perPage }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add a free Pixabay API key in Settings to search Pixabay.', { needsKey: true });
    const p = new URLSearchParams({
        key, page: String(page), per_page: String(Math.min(200, Math.max(3, perPage))), safesearch: 'true',
    });
    if (query) p.set('q', query.slice(0, 100));
    if (sort === 'latest') p.set('order', 'latest');

    if (kind === 'video') {
        const data = await getJson(fetchFn, NAME, `https://pixabay.com/api/videos/?${p}`);
        let items = (data.hits || []).map(videoAsset).filter(a => a.variants.length);
        // The video endpoint has no orientation filter, so filter here.
        if (orientation === 'landscape') items = items.filter(a => a.width >= a.height);
        if (orientation === 'portrait') items = items.filter(a => a.height > a.width);
        return { items, total: data.totalHits || 0, hasMore: page * perPage < (data.totalHits || 0) };
    }
    if (PIXABAY_ORIENTATION[orientation]) p.set('orientation', PIXABAY_ORIENTATION[orientation]);
    if (illustration) {
        // Two requests (drawings and vectors), each half a page, interleaved.
        p.set('per_page', String(Math.max(3, Math.ceil(perPage / 2))));
        const [ill, vec] = await Promise.all(['illustration', 'vector'].map(async type => {
            const q = new URLSearchParams(p); q.set('image_type', type);
            const d = await getJson(fetchFn, NAME, `https://pixabay.com/api/?${q}`);
            return { type, items: (d.hits || []).map(h => imageAsset(h, type)).filter(a => a.variants.length), total: d.totalHits || 0 };
        }));
        const items = [];
        for (let i = 0; i < Math.max(ill.items.length, vec.items.length); i++) items.push(...[ill.items[i], vec.items[i]].filter(Boolean));
        const half = Math.max(3, Math.ceil(perPage / 2));
        return { items, total: ill.total + vec.total, hasMore: [ill, vec].some(r => page * half < r.total) };
    }
    p.set('image_type', 'photo');
    const data = await getJson(fetchFn, NAME, `https://pixabay.com/api/?${p}`);
    const items = (data.hits || []).map(h => imageAsset(h)).filter(a => a.variants.length);
    return { items, total: data.totalHits || 0, hasMore: page * perPage < (data.totalHits || 0) };
}

module.exports = { NAME, KINDS, search, videoAsset, imageAsset, label: 'Pixabay', keyUrl: 'https://pixabay.com/api/docs/' };
