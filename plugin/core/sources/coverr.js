// Coverr: free stock video and music. Free key from https://coverr.co/developers, sent as x-api-key.
// Docs: https://api.coverr.co/docs  (new apps are "demo": about 50 calls an hour).
// Licence text follows coverr.co/license (free for commercial use, no credit needed); the API docs only
// ask apps to show where clips come from, so each card links back to Coverr.
const { assetKey, extFromUrl, qualityLabel, SourceError, getJson } = require('./common');

const NAME = 'coverr';
const KINDS = ['video', 'music'];
const API = 'https://api.coverr.co';
const LICENSE = { license: 'Coverr licence (free to use)', licenseUrl: 'https://coverr.co/license', credit: false, nc: false };

function videoAsset(v) {
    const u = v.urls || {};
    const file = u.mp4_download || u.mp4 || '';
    const width = v.max_width || 0, height = v.max_height || 0;
    const id = String(v.id);
    return {
        key: assetKey(NAME, 'video', id), source: NAME, id, kind: 'video',
        title: v.title || `Coverr video ${id}`, tags: Array.isArray(v.tags) ? v.tags.join(', ') : '',
        author: '', authorUrl: '', pageUrl: `https://coverr.co/videos/${id}`,
        thumb: v.thumbnail || v.poster || '', preview: u.mp4_preview || u.mp4 || '', previewLarge: u.mp4_preview || u.mp4 || '',
        duration: Number(v.duration) || 0, width, height, ...LICENSE,
        variants: file ? [{ quality: qualityLabel(width, height), width, height, url: file, ext: 'mp4' }] : [],
    };
}

function audioAsset(t) {
    const u = t.urls || {};
    const file = u.masterDownload || u.previewDownload || u.preview || '';
    const id = String(t.id);
    return {
        key: assetKey(NAME, 'audio', id), source: NAME, id, kind: 'audio', category: 'music',
        title: t.title || t.name || `Coverr track ${id}`,
        tags: [...(t.genres || []), ...(t.instruments || []), ...(t.moods || []), ...(t.tags || [])].join(', '),
        author: '', authorUrl: '', pageUrl: `https://coverr.co/music/${t.slug || id}`,
        thumb: '', preview: u.preview || file, previewLarge: u.preview || file,
        peaks: null, duration: Number(t.duration) || 0, width: 0, height: 0, ...LICENSE,
        variants: file ? [{ quality: 'hq-mp3', url: file, ext: extFromUrl(file, 'mp3') }] : [],
    };
}

async function search({ query, kind, sort, page, perPage }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add a free Coverr API key in Settings to search Coverr.', { needsKey: true });
    const music = kind === 'music' || kind === 'audio'; // the Music tab is asked for kind 'audio'
    const p = new URLSearchParams({
        query: query || '', page: String(page - 1), page_size: String(Math.min(50, perPage)), sort: sort === 'latest' ? 'date' : 'popular',
    });
    if (!music) p.set('urls', 'true');
    let data;
    try {
        data = await getJson(fetchFn, 'Coverr', `${API}/${music ? 'audios' : 'videos'}?${p}`, { 'x-api-key': key });
    } catch (e) {
        // The free tier allows about 50 calls an hour.
        if (/limit reached/.test(e.message)) throw new SourceError(NAME, 'Coverr hourly limit reached (a new key allows about 50 searches an hour). Try again later.');
        throw e;
    }
    const items = (data.hits || []).map(music ? audioAsset : videoAsset).filter(a => a.variants.length);
    const total = Number(data.total) || items.length;
    return { items, total, hasMore: page < (Number(data.pages) || 0) };
}

module.exports = { NAME, KINDS, search, videoAsset, audioAsset, label: 'Coverr', keyUrl: 'https://coverr.co/developers' };
