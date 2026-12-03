// YouTube: search with the official API (free key), download with yt-dlp (see ytdlp.js).
// Off by default. Each search costs 100 of the key's 10,000 daily units (about 100 searches a day;
// with playlists shown on the YouTube tab, page 1 costs 200).
// The "Commercial use allowed only" filter limits results to Creative Commons videos.
const path = require('path');
const { assetKey, SourceError, getJson } = require('./common');
const { FolderIndex } = require('./folders');
const { videoIdFromName, isVideoOnlyName } = require('../ytdlp');

const NAME = 'youtube';
const KINDS = ['video', 'audio', 'music'];
const DEFAULT_OFF = true;
const API = 'https://www.googleapis.com/youtube/v3';
const DETAIL_PARTS = 'snippet,contentDetails,status,player,topicDetails,liveStreamingDetails'; // one call, 1 unit, whatever the parts
const PLAYLISTS_SHOWN = 6;

// YouTube pages with tokens, not numbers: remember the token for each next page.
const tokens = new Map(); // search signature -> [token for page 2, page 3, ...]

// "PT1H2M3S" -> seconds
function isoDuration(s) {
    const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(s || '');
    if (!m) return 0;
    return (Number(m[1]) || 0) * 86400 + (Number(m[2]) || 0) * 3600 + (Number(m[3]) || 0) * 60 + (Number(m[4]) || 0);
}

function decode(s) {
    return String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

// Music or sound effect, from what YouTube says about the video. Anything that isn't clearly
// music counts as a sound effect (the user's rule).
const SFX_WORDS = /\b(sound ?effects?|sfx|s\.f\.x|fx|free sounds?|foley)\b/i;
const MUSIC_WORDS = /\b(ost|soundtrack|original score|bgm|main theme|theme song|full album)\b/i;
function classify(details) {
    const sn = (details || {}).snippet || {};
    // Official releases: certain.
    if (/ - Topic$/.test(sn.channelTitle || '') || /^\s*Provided to YouTube by/i.test(sn.description || '')) return 'music';
    const words = `${sn.title || ''} ${(sn.tags || []).join(' ')}`;
    if (SFX_WORDS.test(words)) return 'sfx';
    // Game, anime and film soundtracks (fan uploads too) are music, not sound effects.
    if (MUSIC_WORDS.test(words)) return 'music';
    // A Gaming upload of a minute or more with no sound-effect words is almost always its soundtrack.
    if (sn.categoryId === '20' && isoDuration(((details || {}).contentDetails || {}).duration) >= 60) return 'music';
    const topics = (((details || {}).topicDetails || {}).topicCategories || []).map(t => t.split('/').pop());
    if (sn.categoryId === '10' || topics.some(t => /music|^jazz$|^reggae$|rhythm_and_blues/i.test(t))) return 'music';
    return 'sfx';
}

// Live and upcoming streams are never shown. Finished ones are, but only as videos: their sound
// is mostly talk and silence, not music or sound effects.
function liveExcluded(item, details, kind) {
    const live = ((details || {}).snippet || {}).liveBroadcastContent || (item.snippet || {}).liveBroadcastContent;
    if (live === 'live' || live === 'upcoming') return true;
    return kind !== 'video' && !!(details || {}).liveStreamingDetails;
}

function asset(item, details, kind) {
    const sn = item.snippet || (details || {}).snippet || {};
    const id = item.id.videoId || item.id;
    const th = sn.thumbnails || {};
    const cd = (details || {}).contentDetails || {};
    const cc = ((details || {}).status || {}).license === 'creativeCommon';
    // The embed size YouTube suggests follows the video's shape, so vertical videos (Shorts) are known.
    const pl = (details || {}).player || {};
    const w = Number(pl.embedWidth) || 0;
    const hgt = Number(pl.embedHeight) || 0;
    return {
        key: assetKey(NAME, kind, id), source: NAME, id, kind,
        title: decode(sn.title) || id, tags: decode(sn.description).slice(0, 200),
        author: decode(sn.channelTitle), authorUrl: sn.channelId ? `https://www.youtube.com/channel/${sn.channelId}` : '',
        pageUrl: `https://www.youtube.com/watch?v=${id}`,
        thumb: (th.medium || th.high || th.default || {}).url || '', thumbLarge: (th.high || th.medium || {}).url || '', thumbIsArt: kind === 'audio',
        preview: '', previewLarge: '', embed: `https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0`,
        duration: isoDuration(cd.duration), width: w, height: hgt, sizeIsShape: true, // shape only, not the resolution
        short: hgt > w && isoDuration(cd.duration) <= 180,
        // Also known for videos: an audio-only download of one goes to Music or Sound Effects by it.
        category: classify(details),
        license: cc ? 'CC BY (YouTube Creative Commons)' : 'Standard YouTube license (not free to reuse)',
        licenseUrl: cc ? 'https://creativecommons.org/licenses/by/3.0/' : 'https://www.youtube.com/t/terms',
        credit: true, nc: !cc, ytdlp: true,
        variants: [], // made at download time from the chosen mode (main.js)
    };
}

// A playlist as one result. kind: how its tracks are shown and downloaded (audio or video);
// category: what an audio download counts as (from the tab it was found under, changeable).
function playlistAsset(pl, kind, category, count) {
    const sn = pl.snippet || {};
    const id = pl.id.playlistId || pl.id;
    const th = sn.thumbnails || {};
    return {
        key: assetKey(NAME, 'playlist', id), source: NAME, id, kind,
        playlist: { id, count: count || 0 },
        title: decode(sn.title) || id, tags: decode(sn.description).slice(0, 200),
        author: decode(sn.channelTitle), authorUrl: sn.channelId ? `https://www.youtube.com/channel/${sn.channelId}` : '',
        pageUrl: `https://www.youtube.com/playlist?list=${id}`,
        thumb: (th.medium || th.high || th.default || {}).url || '', thumbLarge: (th.high || th.medium || {}).url || '', thumbIsArt: true,
        preview: '', previewLarge: '', embed: `https://www.youtube-nocookie.com/embed/videoseries?list=${id}&autoplay=1&rel=0`,
        duration: 0, width: 0, height: 0,
        category: kind === 'video' ? '' : category,
        license: 'Standard YouTube license (not free to reuse)', licenseUrl: 'https://www.youtube.com/t/terms',
        credit: true, nc: true, ytdlp: true, variants: [],
    };
}

// kind: 'video' | 'audio'; audioCategory: 'music' (Music tab) | 'sound_effect' (Sound tab).
async function search({ query, kind, page = 1, perPage, sort, commercialOnly, audioCategory, playlists }, { key, fetchFn }) {
    if (!key) throw new SourceError(NAME, 'Add a free YouTube API key in Settings to search YouTube.', { needsKey: true });
    const music = kind === 'audio' && audioCategory === 'music';
    let q = query || (music ? 'music' : kind === 'audio' ? 'sound effect' : 'stock footage');
    // The Sound tab leans towards sound effects (results that still look like music are left out later).
    if (kind === 'audio' && !music && query && !SFX_WORDS.test(query)) q = `${query} sound effect`;
    const sig = JSON.stringify([q, kind, sort, commercialOnly, audioCategory]);
    const p = new URLSearchParams({ part: 'snippet', type: 'video', maxResults: String(Math.min(50, perPage)), key, q });
    if (commercialOnly) p.set('videoLicense', 'creativeCommon');
    if (sort === 'latest') p.set('order', 'date');
    if (music) p.set('videoCategoryId', '10');
    if (page > 1) {
        const t = (tokens.get(sig) || [])[page - 2];
        if (!t) return { items: [], total: 0, hasMore: false };
        p.set('pageToken', t);
    }
    // Playlists: only on YouTube's own tab, page 1, and not for Creative Commons only (playlists have no license).
    const wantLists = playlists && page === 1 && !commercialOnly;
    const [data, lists] = await Promise.all([
        youtubeJson(fetchFn, `${API}/search?${p}`),
        wantLists ? searchPlaylists(q, kind, music ? 'music' : 'sfx', { key, fetchFn }).catch(() => []) : [],
    ]);
    if (data.nextPageToken) {
        const list = tokens.get(sig) || [];
        list[page - 1] = data.nextPageToken;
        tokens.set(sig, list);
        while (tokens.size > 200) tokens.delete(tokens.keys().next().value);
    }
    const ids = (data.items || []).map(i => i.id.videoId).filter(Boolean);
    // Lengths, licenses and categories need a second (cheap, 1 unit) call.
    const byId = await details(ids, { key, fetchFn });
    const items = (data.items || []).filter(i => i.id.videoId && !liveExcluded(i, byId.get(i.id.videoId), kind))
        .map(i => asset(i, byId.get(i.id.videoId), kind));
    return { items: [...lists, ...items], total: (data.pageInfo || {}).totalResults || items.length, hasMore: !!data.nextPageToken };
}

async function details(ids, { key, fetchFn }) {
    if (!ids.length) return new Map();
    const det = await youtubeJson(fetchFn, `${API}/videos?${new URLSearchParams({ part: DETAIL_PARTS, maxWidth: '640', id: ids.join(','), key })}`);
    return new Map((det.items || []).map(d => [d.id, d]));
}

async function searchPlaylists(q, kind, category, { key, fetchFn }) {
    const p = new URLSearchParams({ part: 'snippet', type: 'playlist', maxResults: String(PLAYLISTS_SHOWN), key, q });
    const data = await youtubeJson(fetchFn, `${API}/search?${p}`);
    const ids = (data.items || []).map(i => i.id.playlistId).filter(Boolean);
    const counts = await playlistCounts(ids, { key, fetchFn });
    return (data.items || []).filter(i => i.id.playlistId && counts.get(i.id.playlistId) !== 0)
        .map(i => playlistAsset(i, kind, category, counts.get(i.id.playlistId)));
}

async function playlistCounts(ids, { key, fetchFn }) {
    if (!ids.length) return new Map();
    const d = await youtubeJson(fetchFn, `${API}/playlists?${new URLSearchParams({ part: 'contentDetails', id: ids.join(','), key })}`);
    return new Map((d.items || []).map(x => [x.id, (x.contentDetails || {}).itemCount || 0]));
}

// Pasted links (see links.js): one video or one playlist by ID, or null without a key.
async function videoById(id, kind, { key, fetchFn }) {
    if (!key) return null;
    const d = (await details([id], { key, fetchFn })).get(id);
    return d ? asset({ id, snippet: d.snippet }, d, kind) : null;
}

async function playlistById(id, kind, category, { key, fetchFn }) {
    if (!key) return null;
    const d = await youtubeJson(fetchFn, `${API}/playlists?${new URLSearchParams({ part: 'snippet,contentDetails', id, key })}`);
    const pl = (d.items || [])[0];
    return pl ? playlistAsset(pl, kind, category, (pl.contentDetails || {}).itemCount) : null;
}

// Google's errors come as JSON with a reason; turn the usual ones into plain words.
async function youtubeJson(fetchFn, url) {
    try {
        return await getJson(fetchFn, 'YouTube', url);
    } catch (e) {
        if (/HTTP 403/.test(e.message) || /rejected/.test(e.message)) {
            throw new SourceError(NAME, 'YouTube refused the request: the key is wrong, the YouTube Data API isn\'t enabled for it, or today\'s search limit is used up.', { needsKey: true });
        }
        throw e;
    }
}

// Earlier yt-dlp downloads in your folders (Settings > Your folders), found by the video ID
// yt-dlp puts in their names ("Title [ID].mp4"). Scanned in the background: a search never
// waits for it, and onFresh() is called when the list of found files changes.
const index = new FolderIndex({ withTimes: false, keep: name => !!videoIdFromName(name) });
let byId = new Map(); // id -> [{ path, kind }]
let byIdSig = '';
let scanning = null;

// Your folders, plus the library's own save folders: the panel names its downloads the same way, so
// they're found again even when the library index is gone (a reinstall, a new PC).
function scanFolders(settings) {
    const all = [...(settings.get('localFolders') || []), ...(settings.get('youtubeFolders') || []),
        settings.get('libraryDir'), ...Object.values(settings.get('saveDirs') || {})].filter(Boolean).map(f => path.resolve(f));
    const inside = (f, g) => f.toLowerCase().startsWith(g.toLowerCase() + path.sep);
    return [...new Set(all)].filter(f => !all.some(g => inside(f, g)));
}

async function rebuild(settings) {
    const folders = scanFolders(settings);
    const map = new Map();
    for (const f of folders.length ? await index.get(folders, null) : []) {
        if (f.kind === 'image') continue;
        const id = videoIdFromName(f.name);
        if (!map.has(id)) map.set(id, []);
        map.get(id).push({ path: f.path, kind: f.kind, videoOnly: f.kind === 'video' && isVideoOnlyName(f.name) });
    }
    return map;
}

// Returns what's known now and starts a fresh scan in the background.
function existingFiles(settings, onFresh) {
    if (!scanning) {
        scanning = rebuild(settings)
            .then(map => {
                // Only tell the panel when the list really changed (it searches again, which calls this again).
                const sig = [...map].map(([id, l]) => id + l.map(f => f.path).join('|')).sort().join(';');
                const changed = sig !== byIdSig;
                byId = map; byIdSig = sig;
                if (onFresh && changed) onFresh();
            })
            .catch(() => {})
            .finally(() => { scanning = null; });
    }
    return byId;
}

// For tests: wait for the running scan.
async function existingFilesNow(settings) {
    existingFiles(settings);
    if (scanning) await scanning;
    return byId;
}

function rescanExisting() { index.dirty = true; }

// { folder: recognised files in it } for Settings, from a map made by existingFiles().
function countByFolder(settings, map) {
    const folders = [...(settings.get('localFolders') || []), ...(settings.get('youtubeFolders') || [])].filter(Boolean);
    const out = Object.fromEntries(folders.map(f => [f, 0]));
    const roots = [...new Set(folders)].map(f => [f, path.resolve(f).toLowerCase() + path.sep]);
    for (const list of map.values()) {
        for (const file of list) {
            const p = path.resolve(file.path).toLowerCase();
            // Counted under every listed folder it's in: a folder in both lists, or one inside another,
            // shows its files on each row.
            for (const [f, r] of roots) if (p.startsWith(r)) out[f]++;
        }
    }
    return out;
}

module.exports = {
    NAME, KINDS, DEFAULT_OFF, search, asset, playlistAsset, classify, isoDuration, liveExcluded, videoById, playlistById,
    existingFiles, existingFilesNow, rescanExisting, countByFolder, scanFolders, label: 'YouTube', keyUrl: 'https://console.cloud.google.com/apis/library/youtube.googleapis.com',
};
