// Tag IPC: hand tag edits and the tag list.
function register(ipcMain, { tags, descriptive, wrap }) {
    ipcMain.handle('stock:tagAdd', wrap((key, name) => tags.add(key, name)));
    ipcMain.handle('stock:tagRemove', wrap((key, name) => tags.remove(key, name)));
    ipcMain.handle('stock:tagList', wrap(() => tags.counts(descriptive)));
}

module.exports = { register };
