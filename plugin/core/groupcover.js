// "Change cover" on an album / series card: a picture from a file dialog, the clipboard, a cover
// address or the cropped editor. The picture is copied into `dir` (so it survives the original moving).
// how: 'pick' | 'paste' | 'url' | 'data' | 'clear'. Returns the new cover path (null after 'clear').
const fs = require('fs');
const path = require('path');

function resolveGroupCover(group, covers = {}, migration = {}) {
    if (!group) return undefined;
    if (Object.prototype.hasOwnProperty.call(covers, group.id)) return covers[group.id];
    const prefix = `${group.division}:`;
    for (const [key, id] of Object.entries(migration.groupIds || {})) {
        if (id !== group.id || !key.startsWith(prefix)) continue;
        const oldId = key.slice(prefix.length);
        if (Object.prototype.hasOwnProperty.call(covers, oldId)) return covers[oldId];
    }
    return group.firstAlbumId ? covers[group.firstAlbumId] : undefined;
}

async function setGroupCover(g, how, arg, { settings, dir, dialog, clipboard, parent, coverHosts, fetchFn, folderCover }) {
    if (!g || !g.id) throw new Error('Only albums, series and seasons have a cover.');
    const all = { ...(settings.get('coverOverrides') || {}) };
    let out = null;
    if (how === 'pick') {
        const r = await dialog.showOpenDialog(parent, { title: 'Choose a cover picture', properties: ['openFile'], filters: [{ name: 'Pictures', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] });
        if (r.canceled || !r.filePaths[0]) return undefined;
        fs.mkdirSync(dir, { recursive: true });
        out = path.join(dir, `${g.id}-${Date.now()}${path.extname(r.filePaths[0]).toLowerCase()}`);
        fs.copyFileSync(r.filePaths[0], out);
    } else if (how === 'url') {
        if (!coverHosts.test(String(arg))) throw new Error('That is not a cover address.');
        const res = await fetchFn(arg, { signal: AbortSignal.timeout(20000) });
        if (!res.ok) throw new Error('That cover could not be downloaded.');
        fs.mkdirSync(dir, { recursive: true });
        out = path.join(dir, `${g.id}-${Date.now()}.jpg`);
        fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
    } else if (how === 'data') {
        // A picture already cropped in the cover editor (a PNG / JPEG data address).
        const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(arg));
        if (!m) throw new Error('That picture could not be read.');
        fs.mkdirSync(dir, { recursive: true });
        out = path.join(dir, `${g.id}-${Date.now()}.${m[1] === 'png' ? 'png' : 'jpg'}`);
        fs.writeFileSync(out, Buffer.from(m[2], 'base64'));
    } else if (how === 'paste') {
        const img = clipboard.readImage();
        if (img.isEmpty()) throw new Error('There is no picture on the clipboard. Copy one first.');
        fs.mkdirSync(dir, { recursive: true });
        out = path.join(dir, `${g.id}-${Date.now()}.png`);
        fs.writeFileSync(out, img.toPNG());
    }
    const previous = all[g.id];
    all[g.id] = out;
    if (previous && previous !== out && !Object.values(all).includes(previous)) fs.rmSync(previous, { force: true });
    settings.update({ coverOverrides: all });
    return how === 'clear' ? await folderCover(g).catch(() => null) : out;
}

module.exports = { setGroupCover, resolveGroupCover };
