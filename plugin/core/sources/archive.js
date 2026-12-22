// Internet Archive: public-domain and Creative Commons films and audio. No key.
// Search: https://archive.org/advancedsearch.php   Files: https://archive.org/metadata/<id>
//
// Only items with a public-domain or Creative Commons license are searched, because
// plenty of uploads there are not free to reuse. An item can hold many files, so the
// main video/track is picked when it's previewed or downloaded (see resolve()).
const { assetKey, SourceError, getJson, licenseInfo, qualityLabel, extFromUrl, seconds } = require('./common');

const NAME = 'archive';
const KINDS = ['video', 'audio', 'music'];
const MEDIATYPE = { video: 'movies', audio: 'audio' };
const FIELDS = ['identifier', 'title', 'creator', 'licenseurl', 'downloads', 'subject', 'description'];

const VIDEO_EXT = /\.(mp4|m4v|mov)$/i;          // formats Resolve opens without trouble
const AUDIO_EXT = /\.(mp3|flac|wav|aiff?|m4a)$/i;

function first(v) { return Array.isArray(v) ? v[0] : v; }

function asset(doc, kind) {
    const lic = licenseInfo(doc.licenseurl);
    const subject = Array.isArray(doc.subject) ? doc.subject.join(', ') : (doc.subject || '');
    const id = doc.identifier;
    return {
        key: assetKey(NAME, kind, id), source: NAME, id, kind,
        title: first(doc.title) || id, tags: subject,
        author: first(doc.creator) || '', authorUrl: '',
        pageUrl: `https://archive.org/details/${encodeURIComponent(id)}`,
        thumb: `https://archive.org/services/img/${encodeURIComponent(id)}`, thumbIsArt: kind === 'audio',
        preview: '', previewLarge: '',
        duration: 0, width: 0, height: 0,
        license: lic.license, licenseUrl: doc.licenseurl || '', credit: lic.credit, nc: lic.nc, rightsUnknown: !!lic.rightsUnknown,
        lazy: true, variants: [],
    };
}

function escapeQuery(q) {
    return String(q).replace(/[\\+\-!(){}[\]^"~*?:/]|&&|\|\|/g, ' ').trim();
}

async function search({ query, kind, page, perPage, sort, cc0Only, commercialOnly, audioCategory }, { fetchFn }) {
    if (!KINDS.includes(kind)) throw new SourceError(NAME, 'Internet Archive has no such media here.');
    const parts = [];
    const q = escapeQuery(query || '');
    // Title and tags only: full-text matches on descriptions were mostly unrelated.
    if (q) parts.push(`(title:(${q}) OR subject:(${q}))`);
    parts.push(`mediatype:(${MEDIATYPE[kind]})`);
    if (cc0Only) parts.push('licenseurl:(*publicdomain*)');
    else parts.push('(licenseurl:(*publicdomain*) OR licenseurl:(*creativecommons.org*))');
    if (commercialOnly && !cc0Only) parts.push('-licenseurl:(*-nc*)');
    // Lots of Archive audio is podcasts and talks, not usable sounds.
    if (kind === 'audio') parts.push('-subject:(podcast) -title:(podcast) -collection:(podcasts OR radioprograms)');
    if (kind === 'audio' && audioCategory === 'music') parts.push('collection:(netlabels OR opensource_audio OR audio_music)');
    if (kind === 'audio' && audioCategory === 'sound_effect') parts.push('subject:(sound effects OR sfx OR "sound effect")');
    const p = new URLSearchParams({ q: parts.join(' AND '), rows: String(perPage), page: String(page), output: 'json' });
    for (const f of FIELDS) p.append('fl[]', f);
    if (sort === 'latest') p.append('sort[]', 'publicdate desc');
    else if (!q) p.append('sort[]', 'downloads desc');
    const data = await getJson(fetchFn, 'Internet Archive', `https://archive.org/advancedsearch.php?${p}`);
    const r = data.response || {};
    // Found in its music collections (Music tab): music. Anything else counts as a sound effect.
    const items = (r.docs || []).filter(d => d.identifier).map(d => ({ ...asset(d, kind), category: audioCategory === 'music' ? 'music' : '' }));
    return { items, total: r.numFound || 0, hasMore: page * perPage < (r.numFound || 0) };
}

function fileUrl(id, name) {
    return `https://archive.org/download/${encodeURIComponent(id)}/${name.split('/').map(encodeURIComponent).join('/')}`;
}

// The main file is the longest one; its other renditions share its base name.
function stem(name) {
    return name.replace(/\.[^.]+$/, '').replace(/(_512kb|\.ia|_256kb|_vbr|_64kb)$/i, '').toLowerCase();
}

async function resolve(a, fetchFn) {
    const meta = await getJson(fetchFn, 'Internet Archive', `https://archive.org/metadata/${encodeURIComponent(a.id)}`);
    const files = (meta.files || []).filter(f => (a.kind === 'video' ? VIDEO_EXT : AUDIO_EXT).test(f.name || ''));
    if (!files.length) return { ...a, variants: [], lazy: false };
    const main = [...files].sort((x, y) => seconds(y.length) - seconds(x.length) || (Number(y.size) || 0) - (Number(x.size) || 0))[0];
    const group = files.filter(f => stem(f.name) === stem(main.name));
    const duration = seconds(main.length);
    if (a.kind === 'video') {
        const variants = group.map(f => {
            const width = Number(f.width) || 0;
            const height = Number(f.height) || 0;
            return { quality: width ? qualityLabel(width, height) : 'original', width, height, url: fileUrl(a.id, f.name), ext: extFromUrl(f.name, 'mp4'), bytes: Number(f.size) || null };
        });
        // Hover preview: the smallest rendition, picked before same-label files are merged.
        const small = [...variants].sort((x, y) => (x.bytes || 0) - (y.bytes || 0))[0];
        // Two files can land on the same label (e.g. both "sd"); keep the bigger one for downloading.
        const byLabel = new Map();
        for (const v of variants) if (!byLabel.has(v.quality) || (v.bytes || 0) > (byLabel.get(v.quality).bytes || 0)) byLabel.set(v.quality, v);
        const list = [...byLabel.values()];
        const top = [...list].sort((x, y) => (y.width || 0) - (x.width || 0))[0];
        return { ...a, variants: list, preview: small.url, previewLarge: small.url, duration, width: top.width, height: top.height, lazy: false };
    }
    const mp3 = group.find(f => /\.mp3$/i.test(f.name));
    const lossless = group.find(f => /\.(flac|wav|aiff?)$/i.test(f.name));
    const variants = [
        mp3 ? { quality: 'hq-mp3', url: fileUrl(a.id, mp3.name), ext: 'mp3', bytes: Number(mp3.size) || null } : null,
        lossless ? { quality: 'original', url: fileUrl(a.id, lossless.name), ext: extFromUrl(lossless.name, 'flac'), bytes: Number(lossless.size) || null } : null,
    ].filter(Boolean);
    if (!variants.length) variants.push({ quality: 'original', url: fileUrl(a.id, main.name), ext: extFromUrl(main.name, 'mp3') });
    const prev = variants[0].url;
    const trackTitle = group.length && files.length > 1 ? ` – ${main.title || main.name.replace(/\.[^.]+$/, '')}` : '';
    return { ...a, title: a.title + trackTitle, variants, preview: prev, previewLarge: prev, duration, lazy: false };
}

module.exports = { NAME, KINDS, search, resolve, asset, stem, label: 'Internet Archive', keyUrl: '' };
