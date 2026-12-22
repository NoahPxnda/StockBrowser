// Openverse: openly licensed images and audio gathered from many sites (Jamendo music,
// Wikimedia, Flickr, ccMixter, Freesound...). No key needed. https://api.openverse.org/v1/
// Without a key it allows at most 20 results per page.
const { assetKey, extFromUrl, SourceError, getJson, licenseInfo, canonicalKey } = require('./common');

const NAME = 'openverse';
const KINDS = ['image', 'audio', 'music', 'illustration'];
const MAX_PAGE = 20;
const ASPECT = { landscape: 'wide', portrait: 'tall', square: 'square' };

// A Freesound preview URL (.../previews/351/351256_2247456-hq.mp3) has a matching waveform image.
function freesoundWaveform(url) {
    const m = /cdn\.freesound\.org\/previews\/(\d+)\/(\d+_\d+)-[hl]q\.mp3/i.exec(url || '');
    return m ? `https://cdn.freesound.org/displays/${m[1]}/${m[2]}_wave_M.png` : '';
}

function base(r, kind) {
    const lic = licenseInfo(r.license_url || r.license);
    const tags = (r.tags || []).map(t => t.name).filter(Boolean);
    const origin = r.source || r.provider || '';
    return {
        key: canonicalKey(r.foreign_landing_url, kind) || (kind === 'image' && canonicalKey(r.url, kind)) || assetKey(NAME, kind, r.id),
        source: NAME, origin, id: String(r.id), kind,
        title: r.title || `${origin} ${kind}`,
        tags: tags.join(', '),
        author: r.creator || '', authorUrl: r.creator_url || '', pageUrl: r.foreign_landing_url || '',
        license: lic.license, licenseUrl: r.license_url || '', credit: lic.credit, nc: lic.nc, rightsUnknown: !!lic.rightsUnknown,
        // Openverse writes the credit line itself.
        usage: lic.credit ? (r.attribution || '').replace(/\s+/g, ' ').trim() : '',
    };
}

function audioAsset(r) {
    const a = base(r, 'audio');
    const ext = (r.filetype || extFromUrl(r.url, 'mp3')).toLowerCase();
    const wave = freesoundWaveform(r.url);
    // Openverse files are usually the source's own MP3; treat MP3 like Freesound's HQ MP3 so the library matches.
    const quality = ext === 'mp3' ? 'hq-mp3' : 'original';
    const isMusic = r.category === 'music' || (r.genres && r.genres.length) || origin(r) === 'jamendo';
    return {
        ...a,
        thumb: wave || r.thumbnail || '', thumbIsArt: !wave && !!r.thumbnail,
        preview: r.url || '', previewLarge: r.url || '',
        duration: r.duration ? r.duration / 1000 : 0, width: 0, height: 0,
        category: isMusic ? 'music' : (r.category || ''),
        variants: r.url ? [{ quality, url: r.url, ext, bytes: r.filesize || null }] : [],
    };
}

function origin(r) { return (r.source || r.provider || '').toLowerCase(); }

function imageAsset(r) {
    const a = base(r, 'image');
    return {
        ...a,
        thumb: r.thumbnail || r.url || '', preview: r.url || '', previewLarge: r.url || '',
        duration: 0, width: r.width || 0, height: r.height || 0,
        variants: r.url ? [{ quality: 'original', width: r.width || null, height: r.height || null, url: r.url, ext: extFromUrl(r.url, 'jpg') }] : [],
    };
}

// hasNative: sources searched directly (so Openverse leaves them out, no duplicates).
async function search({ query, kind, orientation, page, perPage, cc0Only, commercialOnly, audioCategory, illustration, maxDuration, hasNative = [] }, { fetchFn }) {
    if (!['image', 'audio', 'music'].includes(kind)) throw new SourceError(NAME, 'Openverse has no videos.');
    const p = new URLSearchParams({ page: String(page), page_size: String(Math.min(MAX_PAGE, perPage)) });
    p.set('q', query || (kind === 'audio' ? 'sound' : 'nature'));
    if (cc0Only) p.set('license', 'cc0,pdm');
    else if (commercialOnly) p.set('license_type', 'commercial');
    if (hasNative.length) p.set('excluded_source', hasNative.join(','));
    if (kind === 'audio') {
        if (audioCategory) p.set('category', audioCategory);
        // Openverse length buckets aren't "up to" (short = 30 s to 2 min), so only the first one helps.
        if (maxDuration && maxDuration <= 30) p.set('length', 'shortest');
    } else if (illustration) {
        p.set('category', 'illustration');
        if (ASPECT[orientation]) p.set('aspect_ratio', ASPECT[orientation]);
    } else if (ASPECT[orientation]) {
        p.set('aspect_ratio', ASPECT[orientation]);
    }
    const data = await getJson(fetchFn, 'Openverse', `https://api.openverse.org/v1/${kind === 'audio' ? 'audio' : 'images'}/?${p}`);
    const items = (data.results || []).map(kind === 'audio' ? audioAsset : r => (illustration ? { ...imageAsset(r), illustration: true } : imageAsset(r))).filter(a => a.variants.length);
    return { items, total: data.result_count || 0, hasMore: page < (data.page_count || 0) };
}

module.exports = { NAME, KINDS, search, audioAsset, imageAsset, freesoundWaveform, label: 'Openverse', keyUrl: '' };
