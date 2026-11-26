// SFXMint: CC0 sound effects, no key. https://sfxmint.com/api/docs
// Its homepage says every sound is "AI-generated or procedurally synthesized", so the whole site is AI only:
// items carry ai: true (the "hide AI" filter removes them) and the site is flagged AI_ONLY for the picker.
// Free limits without a key: 20 searches and 5 downloads a day. MP3 URLs are permanent and free to hotlink;
// WAV needs their paid download pack, so only MP3 is offered.
const { assetKey, SourceError, getJson } = require('./common');

const NAME = 'sfxmint';
const KINDS = ['audio'];
const AI_ONLY = true;
const DEFAULT_OFF = true; // AI only and 20 searches a day: opt-in

function asset(s) {
    const mp3 = s.mp3_url || '';
    return {
        key: assetKey(NAME, 'audio', s.slug), source: NAME, id: String(s.slug), kind: 'audio', category: 'sound_effect', ai: true,
        title: s.title || s.slug, tags: [s.category, ...(s.tags || [])].filter(Boolean).join(', '),
        author: 'SFXMint', authorUrl: 'https://sfxmint.com', pageUrl: s.page_url || `https://sfxmint.com/sounds/${s.slug}`,
        thumb: '', thumbLarge: '', preview: mp3, previewLarge: mp3,
        duration: (Number(s.duration_ms) || 0) / 1000, width: 0, height: 0,
        license: 'CC0 (AI generated)', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/', credit: false, nc: false,
        variants: mp3 ? [{ quality: 'hq-mp3', url: mp3, ext: 'mp3' }] : [],
    };
}

async function search({ query, page, maxDuration }, { fetchFn }) {
    // One answer per search, no paging; the API needs a query.
    if (page > 1) return { items: [], total: 0, hasMore: false };
    let data;
    try {
        data = await getJson(fetchFn, 'SFXMint', `https://sfxmint.com/api/v1/search?q=${encodeURIComponent(query || 'sound')}`);
    } catch (e) {
        if (/limit reached/.test(e.message)) throw new SourceError(NAME, 'SFXMint daily limit reached (20 searches a day without a key). Try again tomorrow.');
        throw e;
    }
    if (!Array.isArray(data)) throw new SourceError(NAME, 'SFXMint sent an answer that could not be read.');
    const items = data.map(asset).filter(a => a.variants.length && !(maxDuration && a.duration > maxDuration));
    return { items, total: items.length, hasMore: false };
}

module.exports = { NAME, KINDS, AI_ONLY, DEFAULT_OFF, search, asset, label: 'SFXMint', keyUrl: '' };
