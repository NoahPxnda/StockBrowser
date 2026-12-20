// Magnific Music (formerly Freepik): royalty-free music. Key from https://www.magnific.com/api, sent as x-magnific-api-key.
// Docs: https://docs.magnific.com/api-reference/music/overview . Free tracks only (include-premium=false).
// Free tracks need the "Music by Freepik" credit unless the key owner is Premium, so credit is always shown.
// Sound effects (/v1/sound-effects) are not included: their search path was not confirmed.
const { assetKey, SourceError, getJson } = require('./common');

const NAME = 'magnific';
const KINDS = ['music'];
const DEFAULT_OFF = true;
const LICENSE = { license: 'Magnific licence (credit "Music by Freepik")', licenseUrl: 'https://www.magnific.com/legal/terms-of-use#api-services', credit: true, nc: false };

function asset(t) {
    const file = t.download_url || t.file_url || '';
    const preview = t.preview_url || t.file_url || file;
    const names = list => (list || []).map(x => x && x.name).filter(Boolean);
    return {
        key: assetKey(NAME, 'audio', t.id), source: NAME, id: String(t.id), kind: 'audio', category: 'music',
        title: t.title || `Magnific track ${t.id}`, tags: [...names(t.genres), ...names(t.moods)].join(', '),
        author: t.artist && t.artist.name || '', authorUrl: '', pageUrl: 'https://www.magnific.com/',
        thumb: t.cover_url || '', thumbLarge: t.cover_url || '', thumbIsArt: !!t.cover_url,
        preview, previewLarge: preview, duration: Number(t.seconds) || 0, width: 0, height: 0,
        ...LICENSE,
        variants: file ? [{ quality: 'hq-mp3', url: file, fallbackUrl: t.file_url || '', ext: 'mp3' }] : [],
    };
}

async function search({ query, page, perPage, sort, maxDuration }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add a Magnific API key in Settings to search Magnific Music.', { needsKey: true });
    const p = new URLSearchParams({ limit: String(Math.min(100, perPage)), offset: String((page - 1) * perPage), 'include-premium': 'false' });
    if (query) p.set('q', query);
    if (sort === 'latest') p.set('order_by', '-created_at');
    const data = await getJson(fetchFn, 'Magnific', `https://api.magnific.com/v1/music?${p}`, { 'x-magnific-api-key': key });
    const items = (data.results || []).map(asset).filter(a => a.variants.length && !(maxDuration && a.duration > maxDuration));
    const total = Number(data.count) || items.length;
    return { items, total, hasMore: page * perPage < total };
}

module.exports = { NAME, KINDS, DEFAULT_OFF, search, asset, label: 'Magnific Music', keyUrl: 'https://www.magnific.com/user/organization/api-keys' };
