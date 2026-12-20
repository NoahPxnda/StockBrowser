// Flickr: photos shared under Creative Commons, public domain or "no known copyright". New API keys
// require Flickr Pro. Commercial use needs approval. https://www.flickr.com/services/api/
// Only licences that allow reuse are asked for, never "all rights reserved".
const { assetKey, SourceError, getJson, licenseInfo } = require('./common');

const NAME = 'flickr';
const KINDS = ['image'];
const DEFAULT_OFF = true;
const PAID = true; // API access only. Photos retain their individual licences.

// Flickr's licence IDs (flickr.photos.licenses.getInfo).
const CC = 'https://creativecommons.org/licenses';
const LICENSES = {
    1: { code: 'by-nc-sa', url: `${CC}/by-nc-sa/2.0/` },
    2: { code: 'by-nc', url: `${CC}/by-nc/2.0/` },
    3: { code: 'by-nc-nd', url: `${CC}/by-nc-nd/2.0/` },
    4: { code: 'by', url: `${CC}/by/2.0/` },
    5: { code: 'by-sa', url: `${CC}/by-sa/2.0/` },
    6: { code: 'by-nd', url: `${CC}/by-nd/2.0/` },
    7: { license: 'No known copyright restrictions', url: 'https://www.flickr.com/commons/usage/' },
    8: { license: 'US Government work', url: 'https://www.usa.gov/copyright' },
    9: { code: 'cc0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' },
    10: { code: 'pdm', url: 'https://creativecommons.org/publicdomain/mark/1.0/' },
};
const ALL = '1,2,3,4,5,6,7,8,9,10';
const COMMERCIAL = '4,5,6,7,8,9,10';
const NO_CREDIT = '7,8,9,10';

function licenseOf(id) {
    const l = LICENSES[id];
    if (!l) return null;
    if (l.code) return { ...licenseInfo(l.code), licenseUrl: l.url };
    return { license: l.license, licenseUrl: l.url, credit: false, nc: false };
}

function size(p, suffix) {
    const url = p[`url_${suffix}`];
    return url ? { url, width: Number(p[`width_${suffix}`]) || 0, height: Number(p[`height_${suffix}`]) || 0 } : null;
}

function asset(p) {
    const lic = licenseOf(Number(p.license));
    if (!lic) return null; // all rights reserved or unknown: never shown
    const m = size(p, 'm');
    if (!m) return null;
    const large = size(p, 'l') || size(p, 'k') || m;
    const big = size(p, 'o') || size(p, 'k') || large;
    const owner = p.owner || '';
    return {
        key: assetKey(NAME, 'image', p.id), source: NAME, id: String(p.id), kind: 'image',
        title: p.title || `Flickr photo ${p.id}`,
        tags: String(p.tags || '').split(/\s+/).filter(Boolean).join(', '),
        author: p.ownername || owner, authorUrl: owner ? `https://www.flickr.com/people/${owner}/` : '',
        pageUrl: owner ? `https://www.flickr.com/photos/${owner}/${p.id}` : '',
        thumb: (size(p, 'q') || m).url, preview: m.url, previewLarge: large.url,
        duration: 0, width: big.width, height: big.height,
        ...lic,
        variants: [
            { quality: 'large', url: large.url, ext: 'jpg', width: large.width, height: large.height },
            big.url !== large.url ? { quality: 'original', url: big.url, ext: 'jpg', width: big.width, height: big.height } : null,
        ].filter(Boolean),
    };
}

// Flickr answers HTTP 200 with { stat: 'fail', code, message } for every problem.
function check(data) {
    if (data && data.stat === 'fail') {
        if ([100, 101, 102, 112].includes(data.code)) throw new SourceError('Flickr', 'Flickr rejected the API key. Check it in Settings.', { needsKey: true });
        if (data.code === 105 || data.code === 106) throw new SourceError('Flickr', 'Flickr is busy right now. Try again in a moment.');
        throw new SourceError('Flickr', `Flickr search failed (${data.message || data.code})`);
    }
    return data;
}

async function search({ query, sort, page, perPage, cc0Only, commercialOnly }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add your Flickr API key in Settings. New keys require Flickr Pro.', { needsKey: true });
    const p = new URLSearchParams({
        method: 'flickr.photos.search', api_key: key, format: 'json', nojsoncallback: '1',
        text: query || 'nature', license: cc0Only ? NO_CREDIT : commercialOnly ? COMMERCIAL : ALL,
        media: 'photos', content_types: '0', safe_search: '1', per_page: String(Math.min(100, perPage)), page: String(page),
        sort: sort === 'latest' ? 'date-posted-desc' : 'relevance',
        extras: 'license,owner_name,tags,url_q,url_m,url_l,url_k,url_o',
    });
    const data = check(await getJson(fetchFn, 'Flickr', `https://www.flickr.com/services/rest/?${p}`));
    const photos = data.photos || {};
    const items = (photos.photo || []).map(asset).filter(Boolean);
    return { items, total: Number(photos.total) || 0, hasMore: page < (Number(photos.pages) || 0) };
}

module.exports = { NAME, KINDS, DEFAULT_OFF, PAID, search, asset, check, label: 'Flickr', keyUrl: 'https://www.flickr.com/services/api/keys/apply/' };
