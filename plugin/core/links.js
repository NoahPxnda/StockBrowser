// A link pasted into the search box becomes result cards like any other:
//   - pages of the sites the panel knows are looked up through that site's API by the ID in the
//     link (title, credit and licence known; downloaded once, like a search result);
//   - YouTube videos and playlists (a watch link with &list= gives both);
//   - direct file links (.mp4, .mp3, .png ...) are fetched as they are;
//   - anything else goes through yt-dlp, which knows most video and audio sites. Their licence
//     isn't known, so they're marked "check the rights yourself".
const crypto = require('crypto');
const path = require('path');
const { getJson } = require('./sources/common');
const freesound = require('./sources/freesound');
const pexels = require('./sources/pexels');
const pixabay = require('./sources/pixabay');
const unsplash = require('./sources/unsplash');
const archive = require('./sources/archive');
const nasa = require('./sources/nasa');
const wikimedia = require('./sources/wikimedia');
const jamendo = require('./sources/jamendo');
const giphy = require('./sources/giphy');
const youtube = require('./sources/youtube');
const { met } = require('./sources/museums');

const FILE_KIND = [
    [/\.(mp4|mov|m4v|mkv|webm|avi|mxf)$/i, 'video'],
    [/\.(mp3|wav|flac|aiff?|m4a|ogg|opus)$/i, 'audio'],
    [/\.(jpe?g|png|webp|tiff?|bmp|exr)$/i, 'image'],
];
const UNKNOWN = { license: 'Unknown: check the rights yourself', licenseUrl: '', credit: true, nc: false, rightsUnknown: true };

function isLink(text) {
    return /^https?:\/\/\S+$/i.test(String(text || '').trim());
}

function hash(s) { return crypto.createHash('sha1').update(s).digest('hex').slice(0, 16); }

// ctx: { kind (the panel's type), keys: { pexels, pixabay, ... }, fetchFn, ytdlp }
// -> [asset, ...]. Throws in plain words when nothing usable is there.
async function resolveLink(raw, ctx) {
    let u;
    try { u = new URL(String(raw).trim()); } catch { throw new Error('That doesn\'t look like a link.'); }
    const host = u.hostname.toLowerCase().replace(/^(www|m)\./, '');
    const sound = ctx.kind === 'audio' || ctx.kind === 'music';
    const category = ctx.kind === 'music' ? 'music' : 'sfx';
    const keys = ctx.keys || {};
    const f = ctx.fetchFn || fetch;
    const p = u.pathname;
    let m;

    if (/(^|\.)youtube\.com$|^youtu\.be$/.test(host)) return youtubeLink(u, host, sound ? 'audio' : 'video', category, ctx);

    if (host === 'freesound.org' && (m = /\/(?:people\/[^/]+\/)?s(?:ounds)?\/(\d+)/.exec(p)) && keys.freesound) {
        const s = await getJson(f, 'Freesound', `https://freesound.org/apiv2/sounds/${m[1]}/?${new URLSearchParams({ fields: 'id,name,username,duration,license,previews,images,tags,url,type,filesize,samplerate,channels', token: keys.freesound })}`);
        return [freesound.soundAsset(s)];
    }
    if (host === 'pexels.com' && (m = /\/(?:[a-z-]{2,5}\/)?(photo|video)\/(?:[\w-]*-)?(\d+)/.exec(p)) && keys.pexels) {
        const video = m[1] === 'video';
        const d = await getJson(f, 'Pexels', video ? `https://api.pexels.com/videos/videos/${m[2]}` : `https://api.pexels.com/v1/photos/${m[2]}`, { Authorization: keys.pexels });
        return [video ? pexels.videoAsset(d) : pexels.photoAsset(d)];
    }
    if (host === 'pixabay.com' && (m = /\/(photos|illustrations|vectors|videos)\/(?:[\w-]*-)?(\d+)/.exec(p)) && keys.pixabay) {
        const video = m[1] === 'videos';
        const d = await getJson(f, 'Pixabay', `https://pixabay.com/api/${video ? 'videos/' : ''}?${new URLSearchParams({ key: keys.pixabay, id: m[2] })}`);
        const hit = (d.hits || [])[0];
        if (hit) return [video ? pixabay.videoAsset(hit) : pixabay.imageAsset(hit)];
    }
    if (host === 'unsplash.com' && (m = /\/photos\/([^/?#]+)/.exec(p)) && keys.unsplash) {
        const id = m[1].length > 11 ? m[1].slice(-11) : m[1]; // "a-title-AbCdEfGhIjK": the ID is the end
        const d = await getJson(f, 'Unsplash', `https://api.unsplash.com/photos/${encodeURIComponent(id)}`, { Authorization: `Client-ID ${keys.unsplash}`, 'Accept-Version': 'v1' });
        return [unsplash.asset(d)];
    }
    if (host === 'jamendo.com' && (m = /\/track\/(\d+)/.exec(p)) && keys.jamendo) {
        const d = await getJson(f, 'Jamendo', `https://api.jamendo.com/v3.0/tracks/?${new URLSearchParams({ client_id: keys.jamendo, format: 'json', id: m[1], include: 'musicinfo licenses', audioformat: 'mp32', audiodlformat: 'mp32', imagesize: '300' })}`);
        const t = (d.results || [])[0];
        if (t) return [jamendo.asset(t)];
    }
    if (host === 'giphy.com' && (m = /\/(gifs|stickers|clips)\/(?:[\w-]*-)?([A-Za-z0-9]+)\/?$/.exec(p)) && keys.giphy) {
        const d = await getJson(f, 'GIPHY', `https://api.giphy.com/v1/gifs/${m[2]}?${new URLSearchParams({ api_key: keys.giphy })}`);
        if (d.data && d.data.id) return [giphy.asset(d.data, m[1] === 'stickers' || !!d.data.is_sticker)];
    }
    if (host === 'archive.org' && (m = /\/details\/([^/?#]+)/.exec(p))) {
        const d = await getJson(f, 'Internet Archive', `https://archive.org/metadata/${encodeURIComponent(decodeURIComponent(m[1]))}`);
        const md = d.metadata || {};
        if (md.identifier) {
            const kind = md.mediatype === 'audio' || md.mediatype === 'etree' ? 'audio' : 'video';
            return [{ ...archive.asset(md, kind), category: kind === 'audio' ? category : '' }];
        }
    }
    if (host === 'images.nasa.gov' && (m = /\/details\/([^/?#]+)/.exec(p))) {
        const d = await getJson(f, 'NASA', `https://images-api.nasa.gov/search?${new URLSearchParams({ nasa_id: decodeURIComponent(m[1]) })}`);
        const item = ((d.collection || {}).items || [])[0];
        if (item) return [nasa.asset(item)];
    }
    if (host === 'commons.wikimedia.org' && (m = /\/wiki\/(File:[^?#]+)/.exec(p))) {
        const q = new URLSearchParams({
            action: 'query', format: 'json', titles: decodeURIComponent(m[1]), prop: 'imageinfo', iiprop: 'url|size|mime|extmetadata', iiurlwidth: '480',
            iiextmetadatafilter: 'LicenseShortName|LicenseUrl|Artist|AttributionRequired|ImageDescription',
        });
        const d = await getJson(f, 'Wikimedia Commons', `https://commons.wikimedia.org/w/api.php?${q}`, { 'User-Agent': 'StockBrowser/1.0 (DaVinci Resolve panel)' });
        const page = Object.values((d.query || {}).pages || {})[0];
        const mime = page && page.imageinfo && page.imageinfo[0] && page.imageinfo[0].mime || '';
        if (page && page.imageinfo) return [wikimedia.asset(page, /^video/.test(mime) ? 'video' : /^audio/.test(mime) ? 'audio' : 'image')];
    }
    if (host === 'metmuseum.org' && (m = /\/search\/(\d+)/.exec(p))) {
        const o = await getJson(f, 'The Met', `https://collectionapi.metmuseum.org/public/collection/v1/objects/${m[1]}`);
        if (o && o.primaryImage) return [met.asset(o)];
    }

    // A file itself.
    const byExt = FILE_KIND.find(([re]) => re.test(p));
    if (byExt) return [fileAsset(u, byExt[1], category)];

    // Any other page: yt-dlp.
    return [await ytdlpAsset(u.href, sound, category, ctx)];
}

async function youtubeLink(u, host, kind, category, ctx) {
    const p = u.pathname;
    const id = host === 'youtu.be' ? p.slice(1, 12) : u.searchParams.get('v') || ((/\/(?:shorts|live|embed)\/([\w-]{11})/.exec(p) || [])[1]);
    const list = u.searchParams.get('list');
    const yt = { key: (ctx.keys || {}).youtube, fetchFn: ctx.fetchFn || fetch };
    const out = [];
    if (id) out.push((await youtube.videoById(id, kind, yt).catch(() => null)) || youtubeFromYtdlp(await ctx.ytdlp.info(`https://www.youtube.com/watch?v=${id}`), kind));
    // "RD..." lists are YouTube's endless auto-mixes, not real playlists.
    if (list && !/^RD/.test(list)) {
        let pl = await youtube.playlistById(list, kind, category, yt).catch(() => null);
        if (!pl) {
            const d = await ctx.ytdlp.playlist(`https://www.youtube.com/playlist?list=${list}`);
            pl = youtube.playlistAsset({ id: list, snippet: { title: d.title, channelTitle: d.author, thumbnails: { high: { url: d.thumb } } } }, kind, category, d.entries.length);
        }
        out.push(pl);
    }
    if (!out.length) throw new Error('That YouTube link has no video or playlist in it.');
    return out;
}

// No YouTube key: the same result from yt-dlp's details, so it's still recognised as that video.
function youtubeFromYtdlp(d, kind) {
    const details = {
        snippet: { title: d.title, channelTitle: d.channel || d.uploader || '', channelId: d.channel_id, description: d.description || '', tags: d.tags || [], categoryId: (d.categories || []).includes('Music') ? '10' : '', thumbnails: { high: { url: d.thumbnail } } },
        contentDetails: { duration: `PT${Math.round(Number(d.duration) || 0)}S` },
        player: { embedWidth: d.width || 0, embedHeight: d.height || 0 },
    };
    return youtube.asset({ id: d.id, snippet: details.snippet }, details, kind);
}

function fileAsset(u, kind, category) {
    const name = decodeURIComponent(path.basename(u.pathname));
    const id = hash(u.href);
    const raw = path.extname(name).slice(1).toLowerCase();
    const ext = /^[a-z0-9]{1,5}$/.test(raw) ? raw : 'bin';
    return {
        key: `link:${kind}:${id}`, source: 'link', id, kind,
        title: name.replace(/\.[^.]+$/, '').replace(/[_+]/g, ' ') || u.hostname, tags: '',
        author: u.hostname.replace(/^www\./, ''), authorUrl: '', pageUrl: u.href,
        thumb: kind === 'image' ? u.href : '', preview: u.href, previewLarge: u.href,
        duration: 0, width: 0, height: 0, category: kind === 'audio' ? category : '', fromLink: true, ...UNKNOWN,
        variants: [{ quality: 'original', url: u.href, ext }],
    };
}

async function ytdlpAsset(url, sound, category, ctx) {
    const d = await ctx.ytdlp.info(url);
    if (d._type === 'playlist') {
        const id = hash(d.webpage_url || url);
        const entries = (d.entries || []).length;
        return {
            key: `link:playlist:${id}`, source: 'link', id, kind: sound ? 'audio' : 'video', playlist: { id, count: entries },
            title: d.title || 'Playlist', tags: '', author: d.uploader || d.channel || '', authorUrl: d.uploader_url || '', pageUrl: d.webpage_url || url,
            thumb: (d.thumbnails || []).slice(-1)[0]?.url || '', thumbIsArt: true, preview: '', previewLarge: '',
            duration: 0, width: 0, height: 0, category: sound ? category : '', fromLink: true, ytdlp: true, ytdlpUrl: d.webpage_url || url, ...UNKNOWN, variants: [],
        };
    }
    const hasVideo = (d.vcodec && d.vcodec !== 'none') || (!d.vcodec && d.width);
    const kind = hasVideo && !sound ? 'video' : 'audio';
    const id = `${String(d.extractor_key || d.extractor || 'site').toLowerCase()}-${d.id || hash(url)}`.replace(/[^\w-]/g, '').slice(0, 60);
    return {
        key: `link:${kind}:${id}`, source: 'link', id, kind, site: d.extractor_key || '',
        title: d.title || d.id || url, tags: (d.tags || []).join(', ').slice(0, 200),
        author: d.uploader || d.channel || d.creator || '', authorUrl: d.uploader_url || d.channel_url || '', pageUrl: d.webpage_url || url,
        thumb: d.thumbnail || '', thumbIsArt: kind === 'audio' && !!d.thumbnail, preview: '', previewLarge: '',
        duration: Number(d.duration) || 0, width: Number(d.width) || 0, height: Number(d.height) || 0,
        category: kind === 'audio' ? category : '', fromLink: true, ytdlp: true, ytdlpUrl: d.webpage_url || url, ...UNKNOWN,
        hasVideo: !!hasVideo, variants: [],
    };
}

module.exports = { isLink, resolveLink, fileAsset };
