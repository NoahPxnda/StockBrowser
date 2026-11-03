// Smithsonian Open Access: CC0 images from the Smithsonian's museums, libraries and archives.
// Free api.data.gov key. https://edan.si.edu/openaccess/apidocs/
// Only items marked CC0 are asked for; each result is that item's first CC0 picture.
const { assetKey, SourceError, getJson } = require('./common');

const NAME = 'smithsonian';
const KINDS = ['image'];
const DEFAULT_OFF = true;
const ROWS = 30;

const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
const ids = id => `https://ids.si.edu/ids/deliveryService?id=${encodeURIComponent(id)}`;

// One row of the search -> an asset, or null when it has no CC0 picture.
function asset(row) {
    const c = row.content || {};
    const dn = c.descriptiveNonRepeating || {};
    const media = ((dn.online_media || {}).media || []).find(m => m.type === 'Images' && m.idsId && (m.usage || {}).access === 'CC0');
    if (!media) return null;
    const idx = c.indexedStructured || {};
    const name = (((c.freetext || {}).name || [])[0] || {}).content || '';
    const jpeg = (media.resources || []).find(r => /high-resolution jpeg/i.test(r.label));
    const tags = [...(idx.object_type || []), ...(idx.topic || [])].map(clean).filter(Boolean);
    return {
        key: assetKey(NAME, 'image', media.idsId), source: NAME, id: media.idsId, kind: 'image',
        title: clean(row.title || (dn.title || {}).content) || `Smithsonian ${media.idsId}`,
        tags: [...new Set(tags)].slice(0, 12).join(', '),
        author: clean(name).replace(/,.*$/, '') || clean(dn.data_source || dn.unit_name) || 'Smithsonian',
        authorUrl: '', pageUrl: dn.record_link || dn.guid || '',
        thumb: `${ids(media.idsId)}&max=400`, preview: `${ids(media.idsId)}&max=1000`, previewLarge: `${ids(media.idsId)}&max=1000`,
        duration: 0, width: media.width || 0, height: media.height || 0,
        license: 'CC0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', credit: false, nc: false,
        variants: [
            { quality: 'large', url: `${ids(media.idsId)}&max=2400`, ext: 'jpg' },
            jpeg ? { quality: 'original', url: jpeg.url, ext: 'jpg', width: jpeg.width, height: jpeg.height } : null,
        ].filter(Boolean),
    };
}

async function search({ query, page }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add a free Smithsonian (api.data.gov) key in Settings to search the Smithsonian.', { needsKey: true });
    const words = clean(String(query || '').replace(/["():]/g, ' '));
    const q = `${words ? `${words} AND ` : ''}online_media_type:"Images" AND media_usage:"CC0"`;
    const p = new URLSearchParams({ q, start: String((page - 1) * ROWS), rows: String(ROWS), api_key: key });
    const data = await getJson(fetchFn, 'Smithsonian', `https://api.si.edu/openaccess/api/v1.0/search?${p}`);
    const r = data.response || {};
    const items = (r.rows || []).map(asset).filter(Boolean);
    return { items, total: r.rowCount || 0, hasMore: page * ROWS < (r.rowCount || 0) };
}

module.exports = { NAME, KINDS, DEFAULT_OFF, search, asset, label: 'Smithsonian', keyUrl: 'https://api.data.gov/signup/' };
