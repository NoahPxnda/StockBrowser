// Jamendo: Creative Commons music from independent artists. Free key ("client ID") from
// https://devportal.jamendo.com/. Off by default. Most tracks are CC BY-NC (no commercial use
// without a paid Jamendo licence); they're marked so the "commercial use" filter hides them.
// API: https://developer.jamendo.com/v3.0/tracks
const { assetKey, SourceError, getJson, licenseInfo } = require('./common');

const NAME = 'jamendo';
const KINDS = ['music'];
const DEFAULT_OFF = true;
const WAVE_BARS = 160;

// Jamendo sends a waveform with every track ("{"peaks":[...]}"): bars for the card, no audio needed.
function peaksOf(waveform) {
    let raw;
    try { raw = (typeof waveform === 'string' ? JSON.parse(waveform) : waveform || {}).peaks; } catch { return null; }
    if (!Array.isArray(raw) || !raw.length) return null;
    const abs = raw.map(v => Math.abs(Number(v) || 0));
    const out = [];
    for (let b = 0; b < WAVE_BARS; b++) {
        const from = Math.floor((b * abs.length) / WAVE_BARS);
        const to = Math.max(from + 1, Math.floor(((b + 1) * abs.length) / WAVE_BARS));
        let v = 0;
        for (let i = from; i < to && i < abs.length; i++) v = Math.max(v, abs[i]);
        out.push(v);
    }
    const max = Math.max(...out);
    return max ? out.map(v => Math.round((v / max) * 255)) : null;
}

function asset(t) {
    const lic = licenseInfo(t.license_ccurl);
    const tags = t.musicinfo && t.musicinfo.tags ? [...(t.musicinfo.tags.genres || []), ...(t.musicinfo.tags.instruments || []), ...(t.musicinfo.tags.vartags || [])] : [];
    const cover = t.album_image || t.image || '';
    return {
        key: assetKey(NAME, 'audio', t.id), source: NAME, id: String(t.id), kind: 'audio', category: 'music',
        title: t.name || `Jamendo track ${t.id}`, tags: tags.join(', '),
        author: t.artist_name || '', authorUrl: t.artist_id ? `https://www.jamendo.com/artist/${t.artist_id}` : '',
        album: t.album_name || '',
        pageUrl: t.shareurl || `https://www.jamendo.com/track/${t.id}`,
        thumb: cover, thumbLarge: cover, thumbIsArt: !!cover,
        preview: t.audio || '', previewLarge: t.audio || '',
        peaks: peaksOf(t.waveform),
        duration: Number(t.duration) || 0, width: 0, height: 0,
        license: lic.license, licenseUrl: t.license_ccurl || '', credit: lic.credit, nc: lic.nc, rightsUnknown: !!lic.rightsUnknown,
        // Only tracks the artist allows to be downloaded. The stream URL is the same MP3 (mp32), used when
        // the download link answers with a page.
        variants: t.audiodownload && t.audiodownload_allowed !== false ? [{ quality: 'hq-mp3', url: t.audiodownload, fallbackUrl: t.audio || '', ext: 'mp3' }] : [],
    };
}

async function search({ query, page, perPage, sort, maxDuration, commercialOnly }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add a free Jamendo client ID in Settings to search Jamendo.', { needsKey: true });
    const p = new URLSearchParams({
        client_id: key, format: 'json', limit: String(Math.min(200, perPage)), offset: String((page - 1) * perPage),
        include: 'musicinfo licenses', audioformat: 'mp32', audiodlformat: 'mp32', imagesize: '300', fullcount: 'true',
        order: sort === 'latest' ? 'releasedate_desc' : query ? 'relevance' : 'popularity_month',
    });
    if (query) p.set('search', query);
    if (maxDuration) p.set('durationbetween', `0_${maxDuration}`);
    if (commercialOnly) p.set('ccnc', 'false');
    const data = await getJson(fetchFn, 'Jamendo', `https://api.jamendo.com/v3.0/tracks/?${p}`);
    const head = data.headers || {};
    if (head.status && head.status !== 'success') {
        const badKey = /client/i.test(head.error_message || '') || Number(head.code) === 5;
        throw new SourceError(NAME, badKey ? 'Jamendo rejected the client ID. Check it in Settings.' : `Jamendo: ${head.error_message || 'search failed'}`, { needsKey: badKey });
    }
    const items = (data.results || []).map(asset).filter(a => a.variants.length);
    const total = Number(head.results_fullcount) || items.length;
    return { items, total, hasMore: !!head.next || page * perPage < total };
}

module.exports = { NAME, KINDS, DEFAULT_OFF, search, asset, peaksOf, label: 'Jamendo', keyUrl: 'https://devportal.jamendo.com/' };
