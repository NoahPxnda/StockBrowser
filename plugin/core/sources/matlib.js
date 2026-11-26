// GPUOpen MatLib (AMD): about 450 public-domain materials, no key. https://api.matlib.gpuopen.com/api/
// Each material is a MaterialX file plus texture zips ("1k 8b", "2k 16b"...). Resolve cannot read MaterialX,
// so only the base colour image is kept (variant.extract). The 8-bit zips are the small ones.
// Package download: GET .../packages/{id}/download/ answers 302 with a signed zip address (the redirect is followed;
// checked 2026-11: the zip holds <name>.mtlx and textures/<name>_basecolor.png).
const { assetKey, SourceError, getJson } = require('./common');

const NAME = 'matlib';
const KINDS = ['texture'];
const API = 'https://api.matlib.gpuopen.com/api';
const COLOR_MAP = '_(basecolor|base_color|albedo|diffuse|color)\\.(png|jpe?g)$';

function asset(m) {
    const r = (m.renders_order || m.renders || [])[0];
    const preview = r ? `${API}/renders/${r}/download_preview/` : '';
    return {
        key: assetKey(NAME, 'image', m.id), source: NAME, id: m.id, kind: 'image', texture: true,
        title: m.title || m.id, tags: m.description || '',
        author: m.author || 'AMD', authorUrl: '', pageUrl: `https://matlib.gpuopen.com/main/materials/all?material=${encodeURIComponent(m.id)}`,
        thumb: r ? `${API}/renders/${r}/download_thumbnail/` : '', preview, previewLarge: preview,
        previewNote: 'Preview shows the material on a sphere; the download is the flat colour map.',
        duration: 0, width: 0, height: 0,
        license: m.license || 'MIT Public Domain', licenseUrl: 'https://matlib.gpuopen.com/main/about', credit: false, nc: false,
        lazy: true, packages: m.packages || [], variants: [],
    };
}

async function search({ query, page, perPage }, { fetchFn }) {
    const p = new URLSearchParams({ limit: String(perPage), offset: String((page - 1) * perPage) });
    if (query) p.set('search', query);
    let data;
    try {
        data = await getJson(fetchFn, 'MatLib', `${API}/materials/?${p}`);
    } catch (e) {
        throw new SourceError(NAME, e.message);
    }
    return { items: (data.results || []).map(asset), total: data.count || 0, hasMore: !!data.next };
}

const bytes = s => { const m = /([\d.]+)\s*(KB|MB|GB)/i.exec(s || ''); return m ? Math.round(Number(m[1]) * { KB: 1e3, MB: 1e6, GB: 1e9 }[m[2].toUpperCase()]) : null; };

// Sizes and labels live on the packages, so they are fetched when the material is opened or used.
async function resolve(a, fetchFn) {
    const pkgs = await Promise.all((a.packages || []).map(id => getJson(fetchFn, 'MatLib', `${API}/packages/${encodeURIComponent(id)}/`).catch(() => null)));
    const variants = [];
    for (const p of pkgs) {
        const m = p && /^(\d+k)\s+8b$/i.exec(p.label || '');
        if (m && p.file_url && !variants.some(v => v.quality === m[1].toLowerCase())) variants.push({ quality: m[1].toLowerCase(), url: p.file_url, ext: 'png', bytes: bytes(p.size), extract: COLOR_MAP });
    }
    variants.sort((x, y) => parseInt(x.quality, 10) - parseInt(y.quality, 10));
    return { ...a, variants, lazy: false };
}

module.exports = { NAME, KINDS, search, resolve, asset, label: 'GPUOpen MatLib', keyUrl: '' };
