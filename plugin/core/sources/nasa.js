// NASA Image and Video Library: public domain space, Earth and mission media. No key.
// https://images.nasa.gov/docs/images.nasa.gov_api_docs.pdf
//
// Search results don't list the files, so each result's file list (collection.json)
// is fetched when it's previewed or downloaded (see resolve()).
const { assetKey, SourceError, getJson, extFromUrl } = require('./common');

const NAME = 'nasa';
// Sound is mostly launch/mission live coverage (hours long; checked 2026-11: "launch" 117 hits, all kept after the
// podcast filter; "apollo comms" 13 hits, none kept). So it is searched only on the NASA tab, not in All.
const KINDS = ['video', 'image', 'audio'];
const NOT_IN_ALL_KINDS = ['audio'];
const MEDIA_TYPE = { video: 'video', image: 'image', audio: 'audio' };

// NASA's renditions and their usual sizes (checked against real files: large 1920x1080,
// medium 1280x720, small 640x360). "orig" is the source upload, often much bigger.
const VIDEO_SIZES = { orig: [99999, 99999], large: [1920, 1080], medium: [1280, 720], small: [640, 360] };
const VIDEO_LABEL = { orig: 'original', large: '1080p', medium: '720p', small: 'sd' };

function https(u) { return String(u || '').replace(/^http:\/\//i, 'https://'); }
// An address with a stray "%" cannot be decoded: encode it as it is.
function safeUrl(u) {
    let url = https(u);
    try { url = decodeURI(url); } catch { /* keep */ }
    return encodeURI(url);
}

function asset(item) {
    const d = (item.data || [])[0] || {};
    const kind = d.media_type === 'video' ? 'video' : d.media_type === 'audio' ? 'audio' : 'image';
    const links = item.links || [];
    const thumb = (links.find(l => l.rel === 'preview') || links.find(l => l.render === 'image') || {}).href || '';
    const big = (links.find(l => /~large\.jpg$/i.test(l.href || '')) || {}).href || thumb;
    return {
        key: assetKey(NAME, kind, d.nasa_id), source: NAME, id: String(d.nasa_id), kind,
        title: d.title || d.nasa_id, tags: (d.keywords || []).join(', '),
        description: d.description || '',
        author: d.photographer || d.secondary_creator || (d.center ? `NASA ${d.center}` : 'NASA'), authorUrl: '',
        pageUrl: `https://images.nasa.gov/details/${encodeURIComponent(d.nasa_id)}`,
        thumb: safeUrl(thumb), preview: kind === 'image' ? safeUrl(big) : '', previewLarge: kind === 'image' ? safeUrl(big) : '',
        duration: 0, width: 0, height: 0,
        license: 'NASA media (public domain)', licenseUrl: 'https://www.nasa.gov/nasa-brand-center/images-and-media/', credit: false, nc: false,
        manifest: safeUrl(item.href), lazy: true, variants: [],
    };
}

function isPodcast(a) {
    return /podcast|\bHWHAP\b|^Ep\s?\d+|\bepisode\b/i.test(`${a.title} ${a.tags}`) || /podcast/i.test(a.description || '');
}

async function search({ query, kind, page, perPage }, { fetchFn }) {
    if (!KINDS.includes(kind)) throw new SourceError(NAME, 'NASA has no such media.');
    const p = new URLSearchParams({ q: query || 'earth', media_type: MEDIA_TYPE[kind], page: String(page), page_size: String(perPage) });
    const data = await getJson(fetchFn, 'NASA', `https://images-api.nasa.gov/search?${p}`);
    const c = data.collection || {};
    // NASA's audio is mostly podcast episodes, which are no use as sound effects.
    const items = (c.items || []).map(asset).filter(a => a.id && a.id !== 'undefined' && !(kind === 'audio' && isPodcast(a)));
    const total = (c.metadata || {}).total_hits || 0;
    return { items, total, hasMore: (c.links || []).some(l => l.rel === 'next') };
}

// Fills in the files from the item's collection.json.
async function resolve(a, fetchFn) {
    const files = await getJson(fetchFn, 'NASA', a.manifest);
    const urls = (Array.isArray(files) ? files : []).map(safeUrl);
    const find = re => urls.find(u => re.test(decodeURI(u)));
    if (a.kind === 'video') {
        const variants = Object.keys(VIDEO_SIZES).map(name => {
            const url = find(new RegExp(`~${name}\\.(mp4|mov)$`, 'i'));
            if (!url) return null;
            const [width, height] = VIDEO_SIZES[name];
            return { quality: VIDEO_LABEL[name], width, height, url, ext: extFromUrl(url, 'mp4') };
        }).filter(Boolean);
        const prev = find(/~preview\.mp4$/i) || find(/~small\.mp4$/i) || find(/~mobile\.mp4$/i);
        return { ...a, variants, preview: prev || '', previewLarge: find(/~medium\.mp4$/i) || prev || '', lazy: false };
    }
    if (a.kind === 'audio') {
        const orig = find(/~orig\.(wav|mp3|m4a|aif+)$/i) || find(/\.(wav|mp3|m4a)$/i);
        const mp3 = find(/~128k\.mp3$/i) || find(/\.mp3$/i);
        const variants = [
            mp3 ? { quality: 'hq-mp3', url: mp3, ext: 'mp3' } : null,
            orig && orig !== mp3 ? { quality: 'original', url: orig, ext: extFromUrl(orig, 'wav') } : null,
        ].filter(Boolean);
        return { ...a, variants, preview: mp3 || orig || '', previewLarge: mp3 || orig || '', lazy: false };
    }
    const orig = find(/~orig\.(jpe?g|png|tiff?)$/i);
    const large = find(/~large\.(jpe?g|png)$/i);
    const variants = [
        large ? { quality: 'large', url: large, ext: extFromUrl(large, 'jpg') } : null,
        orig ? { quality: 'original', url: orig, ext: extFromUrl(orig, 'jpg') } : null,
    ].filter(Boolean);
    return { ...a, variants, previewLarge: large || orig || a.previewLarge, lazy: false };
}

module.exports = { NAME, KINDS, NOT_IN_ALL_KINDS, search, resolve, asset, label: 'NASA', keyUrl: '' };
