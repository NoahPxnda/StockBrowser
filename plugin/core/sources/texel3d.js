// 3DTexel: CC0 PBR materials, HDRIs and decals. Search is keyless, but downloads need a free API key
// (Authorization: Bearer), so the site asks for it up front. https://3dtexel.com/wp-json/3dtexel-api/v1/openapi.json
// Only handmade CC0 assets are shown: the site's 5,000+ generated assets are AI-only under the "3DTexel License".
// Download: POST /assets/{id}/download answers with signed links (about 30 minutes) when the file is wanted,
// never at search time. The answer's layout is not documented, so the colour map is found by name (see `license`).
const { assetKey, SourceError, getJson } = require('./common');

const NAME = 'texel3d';
const KINDS = ['texture'];
const SEARCH = 'https://3dtexel.com/wp-json/3dtexel/v1/public/search';
const API = 'https://3dtexel.com/wp-json/3dtexel-api/v1';
const TYPES = ['pbr', 'hdri', 'decal'];
const COLOUR = /albedo|base[_ -]?colou?r|diffuse|colou?r/i;

function asset(m) {
    const pbr = m.type === 'pbr';
    return {
        key: assetKey(NAME, 'image', m.id), source: NAME, id: String(m.id), kind: 'image', texture: true,
        title: String(m.title || `3DTexel ${m.id}`).replace(/\s*[–-]\s*(PBR Material|HDRI|Decal)\s*$/i, ''), tags: m.type || '',
        author: '3DTexel', authorUrl: '', pageUrl: m.url || `https://3dtexel.com/?p=${m.id}`,
        thumb: m.thumbnail || '', preview: m.thumbnail || '', previewLarge: m.thumbnail || '',
        previewNote: pbr ? 'Preview shows the material on a sphere; the download is the flat colour map.' : '',
        duration: 0, width: 0, height: 0,
        license: 'CC0', licenseUrl: 'https://3dtexel.com/license/', credit: false, nc: false,
        // The file address is asked for only when downloading (see `license`).
        variants: (m.resolutions || []).map(q => ({ quality: String(q).toLowerCase(), ext: 'jpg', signed: true })),
    };
}

// Handmade, free and not AI: also checked here in case the site ignores the query.
const allowed = m => m.source === 'handmade' && !/^ai-/.test(m.type || '') && (!m.price || m.price.free !== false);

async function search({ query, page, perPage }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add a free 3DTexel API key in Settings to download from 3DTexel.', { needsKey: true });
    const each = Math.max(1, Math.ceil(perPage / TYPES.length));
    let answers;
    try {
        answers = await Promise.all(TYPES.map(type => getJson(fetchFn, '3DTexel', `${SEARCH}?${new URLSearchParams({ q: query || '', type, source: 'handmade', page: String(page), per_page: String(each) })}`)));
    } catch (e) {
        throw new SourceError(NAME, e.message);
    }
    const lists = answers.map(a => (a.items || []).filter(allowed).map(asset));
    const items = [];
    for (let i = 0; lists.some(l => i < l.length); i++) for (const l of lists) if (l[i]) items.push(l[i]);
    const total = answers.reduce((n, a) => n + (Number(a.total) || 0), 0);
    return { items, total, hasMore: answers.some(a => (Number(a.total) || 0) > page * each) };
}

// All signed links in the answer with the key path that leads to them, e.g. "maps.albedo".
function links(node, path = [], out = []) {
    if (typeof node === 'string' && /^https?:\/\//.test(node)) out.push({ path: path.join('.'), url: node });
    else if (node && typeof node === 'object') for (const [k, v] of Object.entries(node)) links(v, [...path, k], out);
    return out;
}

const isZip = u => /\.zip(\?|$)/i.test(u);

// The signed link for the wanted size: the colour map itself, or a zip of the maps (then only the colour map is kept).
async function license(a, { key, fetchFn }, variant = {}) {
    let res;
    try {
        res = await fetchFn(`${API}/assets/${encodeURIComponent(a.id)}/download`, {
            method: 'POST', headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ resolution: variant.quality, max_credits: 0 }), signal: AbortSignal.timeout(30000),
        });
    } catch {
        throw new SourceError(NAME, 'Can\'t reach 3DTexel. Check your internet connection.');
    }
    if (res.status === 401 || res.status === 403) throw new SourceError(NAME, '3DTexel did not accept the API key. Check it in Settings.', { needsKey: true });
    if (res.status === 402 || res.status === 409) throw new SourceError(NAME, 'This 3DTexel asset can only be downloaded on the website.');
    if (res.status === 429) throw new SourceError(NAME, '3DTexel rate limit reached. Try again in a minute.');
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new SourceError(NAME, `3DTexel could not prepare this download (HTTP ${res.status}).`);
    const all = links(body.files).filter(l => !isZip(l.url));
    const map = all.find(l => COLOUR.test(l.path)) || all.find(l => COLOUR.test(l.url.split('?')[0].split('/').pop()));
    if (map) return { url: map.url, ext: ((/\.(jpe?g|png|webp|exr|hdr|tiff?)(?:$|\?)/i.exec(map.url) || [])[1] || 'jpg').toLowerCase().replace('jpeg', 'jpg') };
    const zip = links(body.files).find(l => isZip(l.url));
    if (zip) return { url: zip.url, ext: 'jpg', extract: '(albedo|base_?colou?r|diffuse|colou?r)[^/]*\\.(jpe?g|png)$' };
    throw new SourceError(NAME, '3DTexel sent no colour map for this asset.');
}

module.exports = { NAME, KINDS, search, license, asset, label: '3DTexel', keyUrl: 'https://3dtexel.com/api-keys/' };
