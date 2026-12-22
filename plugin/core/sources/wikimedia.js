// Wikimedia Commons: free photos, video, audio and old scans. No key, but Wikimedia asks for a
// User-Agent naming the app. Licenses vary per file (all free; many need credit).
// Video is mostly WebM and audio often Ogg; main.js converts those so Resolve can open them.
const { assetKey, SourceError, getJson, licenseInfo, extFromUrl } = require('./common');

const NAME = 'wikimedia';
const KINDS = ['video', 'image', 'audio', 'illustration'];
const DEFAULT_OFF = true;
const HEADERS = { 'User-Agent': 'StockBrowser/1.0 (DaVinci Resolve panel)' };
const FILETYPE = { video: 'video', image: 'bitmap', audio: 'audio' };

function strip(html) {
    return String(html || '').replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#039;/g, "'").replace(/\s+/g, ' ').trim();
}

function clean(url) {
    return String(url || '').replace(/\?utm_[^#]*$/, '');
}

function asset(page, kind) {
    const ii = (page.imageinfo || [])[0] || {};
    const meta = ii.extmetadata || {};
    const name = page.title.replace(/^File:/, '');
    const short = (meta.LicenseShortName || {}).value || '';
    const lic = licenseInfo((meta.LicenseUrl || {}).value || short);
    const url = clean(ii.url);
    return {
        key: assetKey(NAME, kind, page.pageid), source: NAME, id: String(page.pageid), kind,
        title: name.replace(/\.[^.]+$/, '').replace(/_/g, ' '), tags: strip((meta.ImageDescription || {}).value).slice(0, 200),
        author: strip((meta.Artist || {}).value).slice(0, 80), authorUrl: '', pageUrl: ii.descriptionurl || '',
        thumb: clean(ii.thumburl), preview: kind === 'image' ? clean(ii.thumburl) : url, previewLarge: kind === 'image' ? clean((ii.responsiveUrls || {})['2'] || ii.thumburl) : url,
        duration: ii.duration || 0, width: ii.width || 0, height: ii.height || 0,
        license: short || lic.license, licenseUrl: (meta.LicenseUrl || {}).value || ii.descriptionurl || '',
        credit: (meta.AttributionRequired || {}).value !== 'false' && !/public domain|cc0/i.test(short), nc: lic.nc, rightsUnknown: !!lic.rightsUnknown,
        variants: url ? [{ quality: 'original', url, ext: extFromUrl(url, 'bin'), bytes: ii.size || null, width: ii.width, height: ii.height }] : [],
    };
}

async function search({ query, kind, illustration, page, perPage }, { fetchFn }) {
    if (!['video', 'image', 'audio'].includes(kind)) throw new SourceError(NAME, 'Wikimedia Commons has no such media.');
    const p = new URLSearchParams({
        action: 'query', format: 'json', generator: 'search', gsrnamespace: '6',
        gsrsearch: `${query || 'nature'} filetype:${illustration ? 'drawing' : FILETYPE[kind]}`, gsrlimit: String(Math.min(50, perPage)), gsroffset: String((page - 1) * perPage),
        prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '480',
        iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|AttributionRequired|ImageDescription',
    });
    const data = await getJson(fetchFn, 'Wikimedia Commons', `https://commons.wikimedia.org/w/api.php?${p}`, HEADERS);
    const pages = Object.values((data.query || {}).pages || {}).sort((a, b) => (a.index || 0) - (b.index || 0));
    // GIFs and SVGs don't belong on a Resolve timeline, except in Illustrations where SVG is the point.
    const bad = illustration ? /\.(gif|pdf|djvu|tiff?)$/i : /\.(gif|svg|pdf|djvu|tiff?)$/i;
    const items = pages.map(pg => asset(pg, kind)).filter(a => a.variants.length && !bad.test(a.variants[0].url))
        .map(a => (illustration ? { ...a, illustration: true } : a));
    return { items, total: (data.query || {}).searchinfo?.totalhits || items.length, hasMore: !!data.continue };
}

module.exports = { NAME, KINDS, DEFAULT_OFF, search, asset, strip, label: 'Wikimedia Commons', keyUrl: '' };
