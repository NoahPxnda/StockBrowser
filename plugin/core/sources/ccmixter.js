// ccMixter: Creative Commons remixes and samples. No key. Every upload carries its own CC licence,
// which is mapped per track (BY needs credit; NC is hidden by the "commercial use" filter).
// f=js, not f=json: the json format repeats the whole body in an X-JSON header (22 KB), which Node's fetch refuses.
// Query API: https://ccmixter.org/query-api
const { assetKey, SourceError, getJson, licenseInfo } = require('./common');

const NAME = 'ccmixter';
const KINDS = ['music'];

// "3:29" -> 209
function seconds(ps) {
    const parts = String(ps || '').split(':').map(Number);
    return parts.length && parts.every(Number.isFinite) ? parts.reduce((t, n) => t * 60 + n, 0) : 0;
}

function asset(u) {
    const audio = (u.files || []).filter(f => f.file_format_info && f.file_format_info['media-type'] === 'audio' && f.download_url);
    // MP3 first: it's the preview and the small download; other formats (FLAC) follow.
    audio.sort((a, b) => (b.file_format_info['default-ext'] === 'mp3') - (a.file_format_info['default-ext'] === 'mp3'));
    const lic = licenseInfo(u.license_url);
    const tags = String(u.upload_extra && u.upload_extra.usertags || '').split(',').filter(Boolean).map(t => t.replace(/_/g, ' '));
    return {
        key: assetKey(NAME, 'audio', u.upload_id), source: NAME, id: String(u.upload_id), kind: 'audio', category: 'music',
        title: u.upload_name || `ccMixter ${u.upload_id}`, tags: tags.join(', '),
        author: u.user_real_name || u.user_name || '', authorUrl: u.artist_page_url || '',
        pageUrl: u.file_page_url || `https://ccmixter.org/files/${u.user_name}/${u.upload_id}`,
        thumb: '', thumbLarge: '', preview: audio[0] ? audio[0].download_url : '', previewLarge: audio[0] ? audio[0].download_url : '',
        duration: audio[0] ? seconds(audio[0].file_format_info.ps) : 0, width: 0, height: 0,
        license: lic.license, licenseUrl: u.license_url || '', credit: lic.credit, nc: lic.nc,
        variants: audio.map(f => ({ quality: f.file_format_info['default-ext'] === 'mp3' ? 'hq-mp3' : 'original', url: f.download_url, ext: f.file_format_info['default-ext'] || 'mp3' })),
    };
}

async function search({ query, page, perPage, sort, maxDuration, commercialOnly }, { fetchFn }) {
    const p = new URLSearchParams({ f: 'js', limit: String(Math.min(100, perPage)), offset: String((page - 1) * perPage), sort: sort === 'latest' ? 'date' : 'rank' });
    if (query) p.set('search', query);
    const data = await getJson(fetchFn, 'ccMixter', `https://ccmixter.org/api/query?${p}`);
    if (!Array.isArray(data)) throw new SourceError(NAME, 'ccMixter sent an answer that could not be read.');
    const items = data.map(asset).filter(a => a.variants.length && !(commercialOnly && a.nc) && !(maxDuration && a.duration > maxDuration));
    // The API has no total without a second call; a full page means there may be more.
    return { items, total: data.length < perPage ? (page - 1) * perPage + data.length : page * perPage + 1, hasMore: data.length >= perPage };
}

module.exports = { NAME, KINDS, search, asset, label: 'ccMixter', keyUrl: '' };
