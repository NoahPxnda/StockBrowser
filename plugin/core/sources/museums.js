// Public-domain art from The Met, good for vintage looks (paintings, prints, old paper).
// No key. https://metmuseum.github.io/
// (The Art Institute of Chicago was tried too, but its image server refuses downloads from apps.)
const { assetKey, SourceError, getJson } = require('./common');

const PD = { license: 'Public domain', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', credit: false, nc: false };

// ---------- The Met ----------
// Search returns object IDs only; each object is fetched for its image and details.
const met = {
    NAME: 'met', KINDS: ['image'], DEFAULT_OFF: true, label: 'The Met', keyUrl: '',

    asset(o) {
        return {
            key: assetKey('met', 'image', o.objectID), source: 'met', id: String(o.objectID), kind: 'image',
            title: o.title || `Met object ${o.objectID}`,
            tags: [o.objectName, o.classification, o.medium, o.culture, o.period, ...(o.tags || []).map(t => t.term)].filter(Boolean).join(', '),
            author: o.artistDisplayName || o.culture || 'The Met', authorUrl: '', pageUrl: o.objectURL || '',
            thumb: o.primaryImageSmall || o.primaryImage, preview: o.primaryImageSmall || o.primaryImage, previewLarge: o.primaryImageSmall || o.primaryImage,
            duration: 0, width: 0, height: 0, ...PD,
            variants: [{ quality: 'original', url: o.primaryImage, ext: 'jpg' }],
        };
    },

    async search({ query, page, perPage }, { fetchFn }) {
        const p = new URLSearchParams({ q: query || 'texture', hasImages: 'true', isPublicDomain: 'true', limit: String(perPage), offset: String((page - 1) * perPage) });
        const data = await getJson(fetchFn, 'The Met', `https://collectionapi.metmuseum.org/public/collection/v1.1/search?${p}`);
        const ids = (data.objectIDs || []).slice(0, perPage);
        const objects = [];
        // A few at a time; The Met allows plenty, but there's no need to hammer it.
        for (let i = 0; i < ids.length; i += 10) {
            const chunk = await Promise.all(ids.slice(i, i + 10).map(id =>
                getJson(fetchFn, 'The Met', `https://collectionapi.metmuseum.org/public/collection/v1/objects/${id}`).catch(() => null)));
            objects.push(...chunk);
        }
        const items = objects.filter(o => o && o.isPublicDomain && o.primaryImage).map(o => met.asset(o));
        return { items, total: data.total || 0, hasMore: page * perPage < (data.total || 0) };
    },
};

module.exports = { met };
