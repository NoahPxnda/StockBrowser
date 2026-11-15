// "Change cover" on an album / series card: a picture from a file dialog, the clipboard, a cover
// address or the cropped editor. The picture is copied into `dir` (so it survives the original moving).
// how: 'pick' | 'paste' | 'url' | 'data' | 'clear'. Returns the new cover path (null after 'clear').
const fs = require('fs');
const path = require('path');

function resolveGroupCover(group, covers = {}, migration = {}) {
    if (!group) return undefined;
    if (Object.prototype.hasOwnProperty.call(group, 'reviewCover')) return group.reviewCover;
    if (Object.prototype.hasOwnProperty.call(covers, group.id)) return covers[group.id];
    const prefix = `${group.division}:`;
    for (const [key, id] of Object.entries(migration.groupIds || {})) {
        if (id !== group.id || !key.startsWith(prefix)) continue;
        const oldId = key.slice(prefix.length);
        if (Object.prototype.hasOwnProperty.call(covers, oldId)) return covers[oldId];
    }
    return group.firstAlbumId ? covers[group.firstAlbumId] : undefined;
}

async function effectiveTrackCover(asset, organization, coverFor) {
    const album = organization.albumFor(asset.key);
    if (!album) return asset.localThumb || null;
    const state = organization.doc.state;
    const key = state.placements.find(p => p.groupId.value === album.id)?.assetKey;
    const first = state.assets.find(a => a.key === key)?.path;
    return coverFor({ ...album.metadata?.value, id: album.id, division: 'music', type: 'album', virtual: true, title: album.label.value,
        album: album.label.value, first, dir: path.dirname(first || '.') });
}

function writePicture(file, bytes) {
    const handle = fs.openSync(file, 'wx');
    try { fs.writeFileSync(handle, bytes); fs.fsyncSync(handle); }
    finally { fs.closeSync(handle); }
}

// One cover picture as bytes: how = 'pick' (file dialog) | 'paste' (clipboard) | 'url' (an allowed cover host).
// undefined = the dialog was cancelled.
async function readCover(how, arg, { dialog, clipboard, parent, coverHosts, fetchFn }) {
    if (how === 'pick') {
        const r = await dialog.showOpenDialog(parent, { title: 'Choose a cover picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
        if (r.canceled || !r.filePaths[0]) return undefined;
        const ext = path.extname(r.filePaths[0]).slice(1).toLowerCase();
        return { buf: fs.readFileSync(r.filePaths[0]), type: ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg', ext };
    }
    if (how === 'paste') {
        const img = clipboard.readImage();
        if (img.isEmpty()) throw new Error('There is no picture on the clipboard. Copy one first.');
        return { buf: img.toPNG(), type: 'image/png', ext: 'png' };
    }
    if (how === 'url') {
        if (!coverHosts.test(String(arg))) throw new Error('That is not a cover address.');
        const res = await fetchFn(arg, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error('That cover could not be downloaded.');
        return { buf: Buffer.from(await res.arrayBuffer()), type: (res.headers.get('content-type') || 'image/jpeg').split(';')[0], ext: 'jpg' };
    }
    throw new Error('Unknown cover source.');
}

async function setGroupCover(g, how, arg, { settings, dir, dialog, clipboard, parent, coverHosts, fetchFn, folderCover, save, validate }) {
    if (!g || !g.id) throw new Error('Only albums, series and seasons have a cover.');
    if (!['pick', 'paste', 'url', 'data', 'clear'].includes(how)) throw new Error('Unknown cover source.');
    const all = { ...(settings.get('coverOverrides') || {}) };
    let out = null;
    if (how === 'pick' || how === 'url') {
        const c = await readCover(how, arg, { dialog, clipboard, parent, coverHosts, fetchFn });
        if (!c) return undefined;
        fs.mkdirSync(dir, { recursive: true });
        if (c.buf.length > 20 * 1024 * 1024 || validate && !validate(c.buf)) throw new Error('That picture could not be read.');
        out = path.join(dir, `${require('crypto').randomUUID()}.${how === 'pick' ? c.ext : 'jpg'}`);
        writePicture(out, c.buf);
    } else if (how === 'data') {
        // A picture already cropped in the cover editor (a PNG / JPEG data address).
        const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(arg));
        if (!m) throw new Error('That picture could not be read.');
        const bytes = Buffer.from(m[2], 'base64');
        if (bytes.length > 20 * 1024 * 1024 || validate && !validate(bytes)) throw new Error('That picture could not be read.');
        fs.mkdirSync(dir, { recursive: true });
        out = path.join(dir, `${require('crypto').randomUUID()}.${m[1] === 'png' ? 'png' : 'jpg'}`);
        writePicture(out, bytes);
    } else if (how === 'paste') {
        const c = await readCover(how, arg, { dialog, clipboard, parent, coverHosts, fetchFn });
        fs.mkdirSync(dir, { recursive: true });
        if (c.buf.length > 20 * 1024 * 1024 || validate && !validate(c.buf)) throw new Error('That picture could not be read.');
        out = path.join(dir, `${require('crypto').randomUUID()}.png`);
        writePicture(out, c.buf);
    }
    all[g.id] = out;
    // Retained pictures are still needed by Undo and standalone tracks.
    if (save) await save(out); else settings.update({ coverOverrides: all });
    return how === 'clear' ? await folderCover(g).catch(() => null) : out;
}

module.exports = { readCover, setGroupCover, resolveGroupCover, effectiveTrackCover };
