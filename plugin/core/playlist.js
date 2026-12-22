// Downloads every track of a playlist (YouTube, or another site yt-dlp knows) into
//   <Music | Sound Effects | Videos>\<playlist name>\<title> [ID].ext
// one at a time. Each track counts on its own: tracks already in the library (or found in your
// yt-dlp folders) are skipped, and a track downloaded here is never fetched again later.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Windows-safe file and folder names.
function safeName(s, max = 120) {
    const n = String(s || '').replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)
        .replace(/[\ud800-\udbff]$/, '') // the cut went through an emoji: half of one is not a valid file name
        .replace(/[. ]+$/, '') || 'untitled';
    // Windows checks the device name before the first dot, regardless of extension.
    return n.replace(/^(con|prn|aux|nul|(?:com|lpt)[1-9¹²³]) *(?=\.|$)/i, '$1_');
}

// One video of a playlist as a normal result (the same key a search would give it, so the
// library knows it either way). inPlaylist: its download goes into the playlist's folder.
function trackAsset(pl, list, e, kind, category) {
    const yt = pl.source === 'youtube';
    const id = yt ? e.id : crypto.createHash('sha1').update(e.url).digest('hex').slice(0, 16);
    return {
        key: `${yt ? 'youtube' : 'link'}:${kind}:${id}`, source: yt ? 'youtube' : 'link', id, kind,
        title: e.title, tags: list.title, author: e.author || list.author || pl.author, authorUrl: '', pageUrl: e.url,
        thumb: yt ? `https://i.ytimg.com/vi/${e.id}/mqdefault.jpg` : '', thumbIsArt: kind === 'audio',
        preview: '', previewLarge: '', embed: yt ? `https://www.youtube-nocookie.com/embed/${e.id}?autoplay=1&rel=0` : '',
        duration: e.duration, width: 0, height: 0, sizeIsShape: true, category, album: list.title,
        license: pl.license, licenseUrl: pl.licenseUrl, credit: true, nc: pl.nc, rightsUnknown: pl.rightsUnknown,
        ytdlp: true, ytdlpUrl: e.url, hasVideo: kind === 'video', variants: [],
        inPlaylist: { key: pl.key, name: safeName(list.title || pl.title), fileId: e.id },
    };
}

// A playlist entry id from yt-dlp, safe inside a file name (no path separators, no Windows-reserved characters).
const safeId = id => String(id).replace(/[^\w-]/g, '_');

// Where a track lands inside its playlist's folder: "<title> [ID]" (+ extension).
function trackStem(folder, track) {
    return path.join(folder, `${safeName(track.title)} [${safeId(track.inPlaylist.fileId)}]`);
}

// The playlist's videos as result cards, without downloading anything (yt-dlp --flat-playlist).
// Shown as the playlist's own kind (audio or video); category: what a sound download counts as.
async function listTracks(pl, ytdlp, { category } = {}) {
    const yt = pl.source === 'youtube';
    const list = await ytdlp.playlist(yt ? `https://www.youtube.com/playlist?list=${pl.id}` : pl.ytdlpUrl);
    const kind = pl.kind === 'audio' ? 'audio' : 'video';
    const cat = category || pl.category || (kind === 'audio' ? 'sfx' : '');
    return { title: list.title || pl.title, tracks: list.entries.map(e => trackAsset(pl, list, e, kind, cat)) };
}

// pl: the playlist result; opts: { mode: 'audio' | 'av' | 'video', category: 'music' | 'sfx' }
// deps: { library, ytdlp, variantFor(track, { mode }), earlierFile(key), remember(assets), progress(fraction|null), defaultMode, signal }
// -> { folder, total, downloaded, already, failed: [{ title, reason }], updateYtdlp?, cancelled? }
// Cancelled (signal): the running track's half file is removed, finished tracks stay.
async function downloadPlaylist(pl, opts, deps) {
    const { library, ytdlp, variantFor, earlierFile = () => null, remember = () => {}, progress = () => {}, signal } = deps;
    progress(null);
    const yt = pl.source === 'youtube';
    const list = await ytdlp.playlist(yt ? `https://www.youtube.com/playlist?list=${pl.id}` : pl.ytdlpUrl);
    if (!list.entries.length) throw new Error('This playlist is empty, or all of its videos are private.');
    const mode = pl.kind === 'audio' ? 'audio' : opts.mode || deps.defaultMode || 'av';
    const kind = mode === 'audio' ? 'audio' : 'video';
    const category = kind === 'audio' ? (opts.category || pl.category || 'sfx') : '';
    const folder = library.downloadDir({ kind, category, source: pl.source }, safeName(list.title || pl.title));
    fs.mkdirSync(folder, { recursive: true });
    // Windows shows folder.jpg as the folder's picture (and WAVs can't hold a cover themselves).
    const cover = path.join(folder, 'folder.jpg');
    const coverUrl = pl.thumbLarge || pl.thumb || list.thumb;
    if (coverUrl && folder !== library.saveDir({ kind, category, source: pl.source }) && !fs.existsSync(cover)) await library.download(coverUrl, cover, {}).catch(() => {});

    const out = { folder, total: list.entries.length, downloaded: 0, already: 0, failed: [] };
    for (let i = 0; i < list.entries.length; i++) {
        if (signal && signal.aborted) { out.cancelled = true; break; }
        const e = list.entries[i];
        const track = trackAsset(pl, list, e, kind, category);
        remember([track]);
        const step = f => progress(Math.min(0.999, (i + (f || 0)) / list.entries.length));
        step(0);
        try {
            if (yt && earlierFile(track.key)) { out.already++; continue; }
            const r = await library.ensure({ ...track, variants: [variantFor(track, { mode })] }, {
                stem: trackStem(folder, track),
                onProgress: step, signal,
                externalDownload: (v, stem, onProgress, sig) => ytdlp.download(e.url, stem, v.opts, onProgress, sig),
            });
            if (r.reused) out.already++; else out.downloaded++;
        } catch (err) {
            if (err.cancelled) { out.cancelled = true; break; }
            out.failed.push({ title: e.title, reason: err.message });
            // yt-dlp itself is out of date: the rest would fail the same way.
            if (err.updateYtdlp && out.failed.length >= 3 && !out.downloaded) {
                out.failed.push({ title: `${list.entries.length - i - 1} more`, reason: 'not tried' });
                out.updateYtdlp = true;
                break;
            }
        }
    }
    return out;
}

module.exports = { downloadPlaylist, listTracks, trackAsset, trackStem, safeName, safeId };
