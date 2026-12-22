// Library of Congress: films and videos, many public domain. No key.
// Search: https://www.loc.gov/film-and-videos/?q=...&fo=json   Files: /item/<id>/?fo=json (looked up in resolve()).
// Rights vary per item, so the rights statement is kept and mapped per item.
const { assetKey, extFromUrl, licenseInfo, qualityLabel, getJson } = require('./common');

const NAME = 'loc';
const KINDS = ['video'];
const DEFAULT_OFF = true; // keyless, so it would otherwise join every "All" search
const VIDEO_EXT = /\.(mp4|m4v|mov)(?:$|[?#])/i;

const text = v => (Array.isArray(v) ? v.join(' ') : String(v || '')).replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();
const itemId = url => (/\/item\/([^/?#]+)/.exec(url || '') || [])[1] || '';

function rightsOf(statement) {
    const s = text(statement);
    const notPublic = /(?:\bnot\b|n[’']t\b)[^.;]*public domain/i.test(s); // "is not in the public domain"
    if (/no known copyright|not in copyright/i.test(s) || (/public domain/i.test(s) && !notPublic)) return { license: 'Public domain', credit: false, nc: false, rightsUnknown: false };
    const cc = /creativecommons\.org\S*/i.exec(s);
    if (cc) return { rightsUnknown: false, ...licenseInfo(cc[0]) };
    return { license: 'Rights vary: see the Library of Congress page', credit: true, nc: false, rightsUnknown: true };
}

function asset(r) {
    const id = itemId(r.id || r.url);
    const lic = rightsOf((r.item && r.item.rights) || r.rights_advisory || r.rights || '');
    const img = Array.isArray(r.image_url) ? r.image_url[r.image_url.length - 1] : r.image_url;
    return {
        key: assetKey(NAME, 'video', id), source: NAME, id, kind: 'video',
        title: text(r.title) || `Library of Congress film ${id}`, tags: text(r.subject || r.description).slice(0, 200),
        author: text(r.contributor || r.contributors).slice(0, 80), authorUrl: '', pageUrl: `https://www.loc.gov/item/${id}/`,
        thumb: img || '', preview: '', previewLarge: '', duration: 0, width: 0, height: 0,
        license: lic.license, licenseUrl: `https://www.loc.gov/item/${id}/`, credit: lic.credit, nc: lic.nc, rightsUnknown: lic.rightsUnknown,
        lazy: true, variants: [],
    };
}

async function search({ query, page, perPage }, { fetchFn }) {
    const p = new URLSearchParams({ fo: 'json', c: String(Math.min(50, perPage)), sp: String(page), at: 'results,pagination' });
    if (query) p.set('q', query);
    const data = await getJson(fetchFn, 'Library of Congress', `https://www.loc.gov/film-and-videos/?${p}`);
    const items = (data.results || []).filter(r => itemId(r.id || r.url)).map(asset);
    const pg = data.pagination || {};
    return { items, total: Number(pg.total) || items.length, hasMore: !!pg.next };
}

// Every playable file listed anywhere in the item's JSON (the nesting differs between items).
function collectFiles(node, out = []) {
    if (Array.isArray(node)) node.forEach(n => collectFiles(n, out));
    else if (node && typeof node === 'object') {
        if (typeof node.url === 'string' && /^video\//i.test(node.mimetype || '') && VIDEO_EXT.test(node.url)) out.push(node);
        else Object.values(node).forEach(n => collectFiles(n, out));
    }
    return out;
}

async function resolve(a, fetchFn) {
    const data = await getJson(fetchFn, 'Library of Congress', `https://www.loc.gov/item/${encodeURIComponent(a.id)}/?fo=json`);
    const variants = collectFiles(data.resources || []).map(f => {
        const width = Number(f.width) || 0, height = Number(f.height) || 0;
        return { quality: width ? qualityLabel(width, height) : 'original', width, height, url: f.url.replace(/^http:/, 'https:'), ext: extFromUrl(f.url, 'mp4'), bytes: Number(f.size) || null };
    });
    if (!variants.length) return { ...a, variants: [], lazy: false };
    const rights = data.item && (data.item.rights_advisory || data.item.rights);
    const small = [...variants].sort((x, y) => (x.bytes || 0) - (y.bytes || 0))[0];
    return { ...a, ...(rights ? rightsOf(rights) : {}), variants, preview: small.url, previewLarge: small.url, lazy: false };
}

module.exports = { NAME, KINDS, DEFAULT_OFF, search, resolve, asset, label: 'Library of Congress', keyUrl: '' };
