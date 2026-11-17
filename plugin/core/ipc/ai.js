// AI tag and "Ask AI" IPC (Settings → AI): the tagging loop, hand tag edits, the assistant and the model files.
function register(ipcMain, { tagger, tags, settings, descriptive, assistant, orgAssistant, ai, devlog, shell, library, regroupFromAssistant, modelFiles, getMainWindow, librarySetup, wrap }) {
    // ---------- AI tags (Settings → AI) ----------
    // The panel runs the background loop: one step at a time while the user is idle.
    const tidyTags = apply => {
        const min = Number(settings.get('aiTagMinFiles'));
        return tags.tidy(new Set(tagger.vocabNames().map(n => n.toLowerCase())), { apply: !!apply, min: [2, 3, 5, 10].includes(min) ? min : 3 });
    };
    ipcMain.handle('stock:aiStep', wrap(async () => {
        const r = await tagger.step();
        return r;
    }));
    ipcMain.handle('stock:aiSave', wrap((key, names, p, lease) => tagger.saveLocal(key, names, p, lease)));
    ipcMain.handle('stock:aiFail', wrap((key, why, lease) => tagger.failKey(key, why, lease)));
    ipcMain.handle('stock:aiRelease', wrap((key, lease) => tagger.release(key, lease)));
    ipcMain.handle('stock:aiProgress', wrap(() => tagger.progress()));
    ipcMain.handle('stock:aiApprove', wrap(() => tagger.approve()));
    const advanced = action => { if (librarySetup?.status().runId && !['completed', 'completed-with-exceptions'].includes(librarySetup.status().state)) throw new Error('Finish Library setup before retagging.'); return action(); };
    let maintenancePreview = null;
    ipcMain.handle('stock:librarySetupMaintenance', wrap(async value => {
        if (!value || typeof value !== 'object' || Array.isArray(value)
            || Object.keys(value).some(k => !['choices', 'action', 'apply', 'confirmation'].includes(k))
            || !['tidy', 'retag'].includes(value.action) || typeof value.apply !== 'boolean'
            || value.confirmation !== undefined && typeof value.confirmation !== 'string') throw Error('Invalid tag maintenance.');
        const selected = require('../librarysetup').choices(value.choices);
        if (!selected.pools || selected.divisions.length !== 1) throw Error('Choose one exact media pool.');
        const idle = () => { const s = librarySetup.status(); if (s.runId && !['completed', 'completed-with-exceptions', 'cancelled'].includes(s.state)) throw Error('Finish or cancel Library setup before tag maintenance.'); };
        idle();
        const scope = await librarySetup.scope(selected);
        idle();
        const { digest } = require('../organizationjobs');
        const pool = selected.pools[selected.divisions[0]];
        const options = { apply: value.apply, min: Number(pool.tagging.minFiles || settings.get('aiTagMinFiles') || 3), keys: new Set(scope.keys) };
        const keep = new Set(tagger.vocabNames().map(n => n.toLowerCase()));
        const fingerprint = digest([selected, scope, value.action, options.min, [...keep].sort(), tags.read()]);
        if (value.apply && (!maintenancePreview || maintenancePreview.fingerprint !== fingerprint || value.confirmation !== maintenancePreview.token)) throw Error('Tag scope changed. Preview and confirm again.');
        const plan = value.action === 'tidy' ? tags.tidy(keep, options) : { removed: 0, merged: 0 };
        if (value.apply) { if (value.action === 'retag') tags.forget(scope.keys); maintenancePreview = null; tagger.refresh(); }
        else maintenancePreview = { fingerprint, token: require('node:crypto').randomUUID() };
        return { ...plan, files: scope.keys.length, confirmation: maintenancePreview?.token || null };
    }));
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
    // Ask AI inside one media pool of the Library review: bounded, validated proposals; nothing changes until orgAssistantApply.
    const POOLS = ['video', 'image', 'texture', 'gif', 'music', 'sfx'];
    const pool = v => { if (!v || typeof v !== 'object' || Array.isArray(v) || !POOLS.includes(v.division)) throw new Error('Invalid media pool.'); return v.division; };
    ipcMain.handle('stock:orgAssistantStatus', wrap(v => {
        const division = pool(v), c = ai.connection(settings);
        const reason = !c ? 'Choose an AI service and model in Settings to use Ask AI.' : !c.model ? 'Pick a model for ' + c.label + ' in Settings to use Ask AI.' : c.key && !c.apiKey ? 'Add a key for ' + c.label + ' in Settings to use Ask AI.' : '';
        return { available: !reason, reason, transcript: orgAssistant.transcript(division) };
    }));
    ipcMain.handle('stock:orgAssistantAsk', wrap(v => {
        const division = pool(v);
        if (Object.keys(v).some(k => !['division', 'selection', 'text', 'research'].includes(k)) || typeof v.text !== 'string' || v.research !== undefined && typeof v.research !== 'boolean') throw new Error('Invalid Ask AI request.');
        return orgAssistant.ask(new ai.AiClient(ai.connection(settings), null, devlog), { division, selection: v.selection, text: v.text, research: v.research === true });
    }));
    ipcMain.handle('stock:orgAssistantApply', wrap((id, v) => orgAssistant.apply(String(id), { division: pool(v), confirmAlbumArt: v.confirmAlbumArt === true })));
    ipcMain.handle('stock:orgAssistantDiscard', wrap(id => orgAssistant.discard(String(id))));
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
