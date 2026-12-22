// Europeana: openly reusable films from European archives and libraries. Free key (an account at
// https://pro.europeana.eu/ -> Manage API keys). https://api.europeana.eu/record/v2/search.json
// Rights are per record (`rights`); only open-reuse records are asked for (reusability=open).
const { assetKey, extFromUrl, licenseInfo, SourceError, getJson } = require('./common');

const NAME = 'europeana';
const KINDS = ['video'];
const VIDEO_EXT = /\.(mp4|m4v|mov)(?:$|[?#])/i; // edmIsShownBy is often a web page; only direct files are kept

const first = v => (Array.isArray(v) ? v[0] : v) || '';

function asset(r) {
    const rights = first(r.rights);
    const lic = licenseInfo(rights);
    const file = first(r.edmIsShownBy);
    const id = String(r.id);
    return {
        key: assetKey(NAME, 'video', id.replace(/^\//, '').replace(/\//g, '_')), source: NAME, id, kind: 'video',
        title: first(r.title) || `Europeana film ${id}`, tags: (r.dcDescription || []).join(' ').slice(0, 200),
        author: first(r.dcCreator) || first(r.dataProvider), authorUrl: '', pageUrl: r.guid || `https://www.europeana.eu/item${id}`,
        thumb: first(r.edmPreview), preview: file, previewLarge: file, duration: 0, width: 0, height: 0,
        license: lic.license, licenseUrl: rights, credit: lic.credit, nc: lic.nc, rightsUnknown: !!lic.rightsUnknown,
        variants: VIDEO_EXT.test(file) ? [{ quality: 'original', url: file, ext: extFromUrl(file, 'mp4') }] : [],
    };
}

async function search({ query, page, perPage }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add a free Europeana API key in Settings to search Europeana.', { needsKey: true });
    const rows = Math.min(100, perPage);
    const p = new URLSearchParams({
        wskey: key, query: query || '*', rows: String(rows), start: String((page - 1) * rows + 1), media: 'true', reusability: 'open',
    });
    p.append('qf', 'TYPE:VIDEO');
    const data = await getJson(fetchFn, 'Europeana', `https://api.europeana.eu/record/v2/search.json?${p}`);
    if (data.success === false) {
        const badKey = /key/i.test(data.error || '');
        throw new SourceError(NAME, badKey ? 'Europeana rejected the API key. Check it in Settings.' : `Europeana: ${data.error || 'search failed'}`, { needsKey: badKey });
    }
    const items = (data.items || []).map(asset).filter(a => a.variants.length);
    const total = Number(data.totalResults) || 0;
    return { items, total, hasMore: page * rows < total };
}

module.exports = { NAME, KINDS, search, asset, label: 'Europeana', keyUrl: 'https://www.europeana.eu/account/api-keys' };
