// The only bridge between the panel page and the main process.
const { contextBridge, ipcRenderer } = require('electron/renderer');

async function call(channel, ...args) {
    const r = await ipcRenderer.invoke(channel, ...args);
    if (!r.ok) throw new Error(r.error);
    return r.value;
}

contextBridge.exposeInMainWorld('stockAPI', {
    state: () => call('stock:state'),
    resolveStatus: () => call('stock:resolveStatus'),
    resolvePreview: key => call('stock:resolvePreview', key),
    previewBytes: (key, which) => call('stock:previewBytes', key, which),
    localWave: key => call('stock:localWave', key),
    localThumb: key => call('stock:localThumb', key),
    previewWave: key => call('stock:previewWave', key),
    previewLevel: key => call('stock:previewLevel', key),
    previewStream: key => call('stock:previewStream', key),
    search: params => call('stock:search', params),
    resolveLink: (text, kind) => call('stock:resolveLink', text, kind),
    setCategory: (key, category) => call('stock:setCategory', key, category),
    downloadPlaylist: (key, opts) => call('stock:downloadPlaylist', key, opts),
    openPlaylistFolder: key => call('stock:openPlaylistFolder', key),
    library: params => call('stock:library', params),
    refreshFlags: keys => call('stock:refreshFlags', keys),
    saveSettings: patch => call('stock:saveSettings', patch),
    download: (key, opts) => call('stock:download', key, opts),
    addToTimeline: (key, opts) => call('stock:addToTimeline', key, opts),
    importToPool: (key, opts) => call('stock:importToPool', key, opts),
    showInFolder: key => call('stock:showInFolder', key),
    openExternal: url => call('stock:openExternal', url),
    chooseLibraryDir: () => call('stock:chooseLibraryDir'),
    openLibraryFolder: () => call('stock:openLibraryFolder'),
    addLocalFolder: () => call('stock:addLocalFolder'),
    rescanFolders: () => call('stock:rescanFolders'),
    chooseSaveDir: (group, reset) => call('stock:chooseSaveDir', group, reset),
    testKey: (site, key) => call('stock:testKey', site, key),
    toolStatus: () => call('stock:toolStatus'),
    updateYtdlp: () => call('stock:updateYtdlp'),
    timelineCredits: () => call('stock:timelineCredits'),
    copyText: text => call('stock:copyText', text),
    checkUpdate: force => call('stock:checkUpdate', force),
    installUpdate: () => call('stock:installUpdate'),
    freesoundLogin: () => call('stock:freesoundLogin'),
    freesoundLogout: () => call('stock:freesoundLogout'),
    startDrag: key => ipcRenderer.send('stock:startDrag', key),
    onProgress: fn => ipcRenderer.on('stock:progress', (e, data) => fn(data)),
    onPoolFresh: fn => ipcRenderer.on('stock:poolFresh', () => fn()),
});
