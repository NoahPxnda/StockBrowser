// Cover IPC: setting a group's cover and the pictures offered for it (MusicBrainz, TVmaze, iTunes, Deezer, YouTube, Brave).
const path = require('path');
const { showCovers } = require('../covers');
const brave = require('../sources/brave');

const BRAVE_PROXY = /^https:\/\/imgs\.search\.brave\.com\//i;
// Web pictures from Brave Image Search, or null when Brave is off or has no key (each search uses the user's paid credits).
// Only Brave's own image proxy is offered, so the cover download never reaches an arbitrary web host.
async function braveCovers(query, settings, fetchFn = fetch) {
    const key = String(settings.get('braveKey') || '').trim();
    if (!key || (settings.get('disabledSources') || []).includes('brave')) return null;
    const r = await brave.search({ query: `${query} cover` }, { key, fetchFn });
    return r.items.filter(a => BRAVE_PROXY.test(a.thumb)).slice(0, 24).map(a => ({ label: `${a.title} · Brave`, thumb: a.thumb, url: a.thumb }));
}
function register(ipcMain, { coverImage, setGroupCover, assetFor, coverCandidates, youtube, settings, wrap }) {
    ipcMain.handle('stock:coverImage', wrap((how, arg) => coverImage(how, arg)));
    ipcMain.handle('stock:setCover', wrap((key, how, arg, revision) => {
        if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0)) throw new Error('That cover change is out of date. Refresh and try again.');
        return setGroupCover(key, how, arg, revision);
    }));
    // Pictures to choose from: MusicBrainz for albums, TVmaze for series and seasons.
    ipcMain.handle('stock:coverChoices', wrap(async key => {
        const { title, group: g } = assetFor(key);
        if (!g) return [];
        // Names come from the card: reading track tags here waits behind every thumbnail in the ffmpeg queue.
        if (g.type === 'album' || (g.type === 'franchise' && g.division === 'music')) {
            return coverCandidates({ album: g.type === 'album' ? g.album : title, artist: g.artist }, { fetchFn: fetch });
        }
        return showCovers(path.basename(g.type === 'season' ? g.seriesDir || g.dir : g.dir), { fetchFn: fetch });
    }));
    // The cover dialog's own search: albums (MusicBrainz + iTunes + Deezer) or YouTube thumbnails (needs the user's YouTube key).
    ipcMain.handle('stock:coverSearch', wrap(async (query, source) => {
        const q = String(query || '').trim().slice(0, 200);
        if (!q) return [];
        if (source === 'youtube') {
            const r = await youtube.search({ query: q, kind: 'video', page: 1, perPage: 12 }, { key: settings.get('youtubeKey'), fetchFn: fetch });
            return r.items.filter(a => a.thumb).map(a => ({ label: a.title, thumb: a.thumb, url: a.thumbLarge || a.thumb }));
        }
        if (source === 'brave') {
            const got = await braveCovers(q, settings);
            if (!got) throw new Error('Turn on Brave and add its key in Settings to search the web for covers.');
            return got;
        }
        return coverCandidates({ album: q, artist: '' }, { fetchFn: fetch, limit: 10 });
    }));
}

module.exports = { register, braveCovers };
