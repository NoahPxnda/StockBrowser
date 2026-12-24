// Shared helpers for the source connectors.
//
// Every connector turns its site's JSON into the same "asset" shape:
// {
//   key, source, id, kind ('video'|'image'|'audio'), title, tags, author, authorUrl, pageUrl,
//   thumb, preview, duration (s), width, height, license, licenseUrl, credit (bool: credit needed),
//   variants: [{ quality, width, height, url, ext, bytes, auth? }]
// }
// `key` (source:kind:id) identifies the asset everywhere, never the URL, because
// download URLs change between searches.

const QUALITY_ORDER = ['sd', '720p', '1080p', '1440p', '4k'];

// Short side decides the label, so a vertical 1080x1920 clip counts as 1080p.
function qualityLabel(width, height) {
    const s = Math.min(width || 0, height || 0);
    if (s <= 540) return 'sd';
    if (s <= 720) return '720p';
    if (s <= 1080) return '1080p';
    if (s <= 1440) return '1440p';
    return '4k';
}

// Largest variant that is not above the wanted quality; the smallest one if all are above.
// Ranked by size, not by label, so variants labelled "original" sort correctly.
function pickVideoVariant(variants, wanted) {
    if (!variants.length) return null;
    const side = v => Math.min(v.width || 0, v.height || 0);
    const sorted = [...variants].sort((a, b) => side(a) - side(b));
    if (wanted === 'best') return sorted[sorted.length - 1];
    const limit = QUALITY_ORDER.indexOf(wanted);
    let pick = sorted[0];
    for (const v of sorted) {
        if (QUALITY_ORDER.indexOf(qualityLabel(v.width, v.height)) <= limit) pick = v;
    }
    return pick;
}

// Creative Commons license URL or code ("by-nc", "cc0") -> label, credit needed, commercial use allowed.
// Anything else is rightsUnknown: "Commercial use allowed only" hides it and the card says to check the rights.
function licenseInfo(urlOrCode) {
    const u = String(urlOrCode || '').toLowerCase();
    if (/publicdomain\/zero|^cc0$/.test(u)) return { license: 'CC0', credit: false, nc: false };
    if (/publicdomain|^pdm$/.test(u)) return { license: 'Public domain', credit: false, nc: false };
    const nc = /by-nc|noncommercial|nc-/.test(u);
    if (/sampling\+|sampling-plus/.test(u)) return { license: `Sampling+${nc ? ' (no commercial use)' : ''}`, credit: true, nc };
    const m = /(by(?:-nc)?(?:-sa|-nd)?)/.exec(u);
    if (m) return { license: `CC ${m[1].toUpperCase()}${nc ? ' (no commercial use)' : ''}`, credit: true, nc };
    if (/attribution/.test(u)) return { license: `CC BY${nc ? '-NC (no commercial use)' : ''}`, credit: true, nc };
    return { license: 'See the source page', credit: true, nc: false, rightsUnknown: true };
}

// "3:29" -> 209, "1:02:03" -> 3723, "2442.98" -> 2442.98; anything else 0.
function seconds(length) {
    const parts = String(length || '').split(':').map(Number);
    return parts.every(Number.isFinite) ? parts.reduce((t, n) => t * 60 + n, 0) : 0;
}

function assetKey(source, kind, id) {
    return `${source}:${kind}:${id}`;
}

function extFromUrl(url, fallback) {
    const m = /\.([a-z0-9]{2,5})(?:$|[?#])/i.exec(url || '');
    return m ? m[1].toLowerCase() : fallback;
}

// Sites lump related clips under one title, so fall back to tags.
function titleFromTags(tags, fallback) {
    const t = (tags || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!t.length) return fallback;
    return t.slice(0, 3).join(', ');
}

class SourceError extends Error {
    constructor(source, message, { needsKey = false } = {}) {
        super(message);
        this.source = source;
        this.needsKey = needsKey;
    }
}

// getJson callers that send no key: a refusal from these is not a key problem.
const KEYLESS = new Set(['ambientCG', 'Internet Archive', 'ccMixter', 'Cleveland Museum of Art', 'The Met', 'Library of Congress',
    'MatLib', 'NASA', 'Openverse', 'Poly Haven', 'SFXMint', 'Wikimedia Commons']);

async function getJson(fetchFn, source, url, headers = {}) {
    let res;
    try {
        res = await fetchFn(url, { headers, signal: AbortSignal.timeout(20000) });
    } catch (e) {
        if (e.name === 'TimeoutError') throw new SourceError(source, `${source} took too long to answer. Try again in a moment.`);
        throw new SourceError(source, `Can't reach ${source} (${e.message})`);
    }
    // Pixabay answers a bad key with a plain-text 400 instead of a 401.
    const keyProblem = res.status === 400 && res.text && /api key/i.test(await res.text().catch(() => ''));
    if ((res.status === 401 || res.status === 403) && KEYLESS.has(source)) {
        throw new SourceError(source, `${source} refused the request (HTTP ${res.status}). Try again later.`);
    }
    if (res.status === 401 || res.status === 403 || keyProblem) {
        throw new SourceError(source, `${source} rejected the API key. Check it in Settings.`, { needsKey: true });
    }
    if (res.status === 429) {
        throw new SourceError(source, `${source} search limit reached. Try again in a few minutes.`);
    }
    if (!res.ok) {
        throw new SourceError(source, `${source} search failed (HTTP ${res.status})`);
    }
    try {
        return await res.json();
    } catch {
        throw new SourceError(source, `${source} sent an answer that could not be read. Try again later.`);
    }
}

// A stray "%" (".../100%_rain") makes decodeURIComponent throw: keep the text as written.
function safeDecode(text) {
    try { return decodeURIComponent(text); } catch { return text; }
}

// Links from aggregators (Openverse) that point at a site we search directly get that
// site's key, so the same sound is one library entry and one search result.
function canonicalKey(landingUrl, kind) {
    const u = String(landingUrl || '');
    let m = /freesound\.org\/(?:people\/[^/]+\/)?s(?:ounds)?\/(\d+)/i.exec(u);
    if (m) return assetKey('freesound', 'audio', m[1]);
    m = /images\.nasa\.gov\/details\/([^/?#]+)/i.exec(u);
    if (m) return assetKey('nasa', kind, safeDecode(m[1]));
    m = /archive\.org\/details\/([^/?#]+)/i.exec(u);
    if (m) return assetKey('archive', kind, safeDecode(m[1]));
    m = /pexels\.com\/(photo|video)\/(?:[a-z0-9-]+-)?(\d+)\/?/i.exec(u);
    if (m) return assetKey('pexels', m[1] === 'video' ? 'video' : 'image', m[2]);
    m = /pixabay\.com\/(?:[a-z-]+\/)?(?:photos|illustrations|vectors|videos)\/(?:[a-z0-9-]+-)?(\d+)\/?/i.exec(u);
    if (m) return assetKey('pixabay', kind, m[1]);
    m = /flickr\.com\/photos\/[^/]+\/(\d+)/i.exec(u);
    if (m) return assetKey('flickr', 'image', m[1]);
    m = /ids\.si\.edu\/ids\/(?:deliveryService|download)\?id=([^&.]+)/i.exec(u);
    if (m) return assetKey('smithsonian', 'image', safeDecode(m[1]));
    m = /jamendo\.com\/(?:[a-z]{2}\/)?track\/(\d+)/i.exec(u);
    if (m) return assetKey('jamendo', 'audio', m[1]);
    return null;
}

// A sound's category: 'music' or 'sfx'. Results that don't say count as sound effects.
function isMusic(a) {
    return a.category === 'music';
}

// ccMixter answers 403 to a file request without its own Referer.
function siteHeaders(url) {
    return /^https:\/\/ccmixter\.org\//i.test(url) ? { Referer: 'https://ccmixter.org/' } : {};
}

module.exports = {
    qualityLabel, pickVideoVariant, assetKey, extFromUrl, titleFromTags, SourceError, getJson, QUALITY_ORDER,
    licenseInfo, canonicalKey, isMusic, siteHeaders, seconds, safeDecode,
};
