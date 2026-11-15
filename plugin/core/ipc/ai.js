// AI tag and "Ask AI" IPC (Settings → AI): the tagging loop, hand tag edits, the assistant and the model files.
function register(ipcMain, { tagger, tags, settings, descriptive, assistant, ai, devlog, shell, library, regroupFromAssistant, modelFiles, getMainWindow, librarySetup, wrap }) {
    // ---------- AI tags (Settings → AI) ----------
    // The panel runs the background loop: one step at a time while the user is idle.
    const tidyTags = apply => {
        const min = Number(settings.get('aiTagMinFiles'));
        return tags.tidy(new Set(tagger.vocabNames().map(n => n.toLowerCase())), { apply: !!apply, min: [2, 3, 5, 10].includes(min) ? min : 3 });
    };
    let tidiedIdle = false; // run the minimum-files tidy once per idle stretch, not on every poll
    ipcMain.handle('stock:aiStep', wrap(async () => {
        const r = await tagger.step();
        if (!r.idle) tidiedIdle = false;
        else if (!librarySetup?.ownsAutomation() && !tidiedIdle) { tidiedIdle = true; tidyTags(true); }
        return r;
    }));
    ipcMain.handle('stock:aiSave', wrap((key, names, p, lease) => tagger.saveLocal(key, names, p, lease)));
    ipcMain.handle('stock:aiFail', wrap((key, why, lease) => tagger.failKey(key, why, lease)));
    ipcMain.handle('stock:aiRelease', wrap((key, lease) => tagger.release(key, lease)));
    ipcMain.handle('stock:aiProgress', wrap(() => tagger.progress()));
    ipcMain.handle('stock:aiApprove', wrap(() => tagger.approve()));
    const advanced = action => { if (librarySetup?.status().runId && !['completed', 'completed-with-exceptions'].includes(librarySetup.status().state)) throw new Error('Finish Library setup before retagging.'); return action(); };
    ipcMain.handle('stock:aiRetagAll', wrap(() => advanced(() => { tagger.allowAdvanced?.(null); tags.forget(null, { clear: true }); tagger.refresh(); return tagger.progress(); })));
    ipcMain.handle('stock:aiRetag', wrap(key => advanced(() => { tagger.allowAdvanced?.([key]); tags.forget([key]); tagger.refresh(); return tags.shown(key); })));
    ipcMain.handle('stock:tagAdd', wrap((key, name) => tags.add(key, name)));
    ipcMain.handle('stock:tagRemove', wrap((key, name) => tags.remove(key, name)));
    ipcMain.handle('stock:tagList', wrap(() => tags.counts(descriptive)));
    ipcMain.handle('stock:tagTidy', wrap(apply => advanced(() => tidyTags(apply))));
    // "Ask AI" (Settings → AI): the answer plus proposals; nothing changes until aiApply.
    ipcMain.handle('stock:aiAsk', wrap(text => assistant.ask(new ai.AiClient(ai.connection(settings), null, devlog), text)));
    ipcMain.handle('stock:aiApply', wrap(async id => {
        const r = assistant.apply(id);
        if (r.ui && r.ui.open) { shell.openExternal(r.ui.open); delete r.ui; }
        if (r.ui && r.ui.regroup) { await regroupFromAssistant(r.ui.regroup); delete r.ui; r.regrouped = true; }
        return { ...r, collections: library.collections(), settings: settings.all() };
    }));
    ipcMain.handle('stock:aiDismiss', wrap(id => assistant.dismiss(id)));
    ipcMain.handle('stock:aiAskReset', wrap(() => assistant.reset()));
    ipcMain.handle('stock:aiTest', wrap(id => ai.testConnection(settings, null, String(id || ''), devlog)));
    // A model file for the panel's worker (only Hugging Face model files; downloaded once).
    ipcMain.handle('stock:aiModelFile', wrap(async url => {
        if (librarySetup?.ownsAutomation() && !tagger.permitted()) throw new Error('Library setup has not authorized model downloads.');
        const win = getMainWindow();
        const r = await modelFiles.get(url, p => {
            if (win && !win.isDestroyed()) win.webContents.send('stock:aiDownload', p);
        });
        return { status: r.status, bytes: r.bytes ? new Uint8Array(r.bytes) : null };
    }));
}

module.exports = { register };
