// Cover IPC: setting a group's cover and the pictures offered for it (MusicBrainz, TVmaze, iTunes, Deezer, YouTube).
const path = require('path');
const { showCovers } = require('../covers');
function register(ipcMain, { coverImage, setGroupCover, assetFor, localMedia, coverCandidates, youtube, settings, wrap }) {
    ipcMain.handle('stock:coverImage', wrap((how, arg) => coverImage(how, arg)));
    ipcMain.handle('stock:setCover', wrap((key, how, arg, revision) => {
        if (revision !== undefined && (!Number.isSafeInteger(revision) || revision < 0)) throw new Error('Invalid cover revision.');
        return setGroupCover(key, how, arg, revision);
    }));
    // Pictures to choose from: MusicBrainz for albums, TVmaze for series and seasons.
    ipcMain.handle('stock:coverChoices', wrap(async key => {
        const g = assetFor(key).group;
        if (!g) return [];
        if (g.type === 'album') {
            const t = await localMedia.tags(g.first).catch(() => null) || {};
            const album = t.album || g.album, artist = t.album_artist || t.artist || g.artist;
            return coverCandidates({ album, artist }, { fetchFn: fetch });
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
        return coverCandidates({ album: q, artist: '' }, { fetchFn: fetch, limit: 10 });
    }));
}

module.exports = { register };
