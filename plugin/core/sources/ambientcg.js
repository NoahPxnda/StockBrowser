// ambientCG: CC0 PBR textures. No key. https://docs.ambientcg.com/api/
// Downloads only come as ZIPs with every map (colour, normal, roughness...). The library
// unpacks just the colour map (see variant.extract), which is what a video edit uses.
// Its thumbnails are renders on a sphere, so the card shows that.
const { assetKey, SourceError, getJson } = require('./common');

const NAME = 'ambientcg';
const KINDS = ['texture'];
const COLOR_MAP = '_Color\\.(jpg|png)$';

function asset(a) {
    const zips = (((a.downloadFolders || {}).default || {}).downloadFiletypeCategories || {}).zip || {};
    const variants = (zips.downloads || [])
        .filter(d => /^\d+K-JPG$/i.test(d.attribute || ''))
        .map(d => ({ quality: d.attribute.split('-')[0].toLowerCase(), url: d.downloadLink || d.fullDownloadPath, ext: 'jpg', bytes: d.size || null, extract: COLOR_MAP }));
    const p = a.previewImage || {};
    return {
        key: assetKey(NAME, 'image', a.assetId), source: NAME, id: a.assetId, kind: 'image', texture: true,
        title: a.displayName || a.assetId, tags: [...(a.tags || []), a.displayCategory].filter(Boolean).join(', '),
        author: 'ambientCG', authorUrl: '', pageUrl: a.shortLink || `https://ambientcg.com/view?id=${encodeURIComponent(a.assetId)}`,
        thumb: p['256-PNG'] || p['512-PNG'] || '', preview: p['1024-PNG'] || '', previewLarge: p['1024-PNG'] || p['512-PNG'] || '',
        previewNote: 'Preview shows the texture on a sphere; the download is the flat colour map.',
        duration: 0, width: 0, height: 0,
        license: 'CC0', licenseUrl: 'https://docs.ambientcg.com/license/', credit: false, nc: false,
        variants,
    };
}

async function search({ query, page, perPage, sort }, { fetchFn }) {
    const p = new URLSearchParams({
        type: 'Material', limit: String(perPage), offset: String((page - 1) * perPage),
        include: 'downloadData,previewData,tagData,displayData', sort: sort === 'latest' ? 'Latest' : 'Popular',
    });
    if (query) p.set('q', query);
    let data;
    try {
        data = await getJson(fetchFn, 'ambientCG', `https://ambientcg.com/api/v2/full_json?${p}`);
    } catch (e) {
        throw new SourceError(NAME, e.message);
    }
    const items = (data.foundAssets || []).map(asset).filter(a => a.variants.length);
    return { items, total: data.numberOfResults || 0, hasMore: !!data.nextPageHttp };
}

module.exports = { NAME, KINDS, search, asset, label: 'ambientCG', keyUrl: '' };
