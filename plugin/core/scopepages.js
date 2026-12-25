// Page 1 of each Scope (online, library, folders), kept as data so a switch can show it at once.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockScopePages = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    function create({ now = Date.now, onlineTtlMs = 30 * 60e3 } = {}) {
        const kept = new Map(); // scope → { calls: [{ name, key, response }], at, view }
        // `gen` numbers one run of a search: it is not part of what was asked.
        const keyOf = (name, { gen, ...args } = {}) => name + JSON.stringify(args);
        return {
            keyOf,
            put: (scope, entry) => { kept.set(scope, { ...entry, at: now() }); },
            take(scope, name, key) {
                const entry = kept.get(scope);
                if (!entry || entry.stale || (scope === 'online' && now() - entry.at > onlineTtlMs)) return null;
                const call = entry.calls.find(c => c.name === name && c.key === key);
                return call ? structuredClone(call.response) : null; // the panel changes the items it gets
            },
            has: scope => kept.has(scope),
            stale: scope => { const entry = kept.get(scope); if (entry) entry.stale = true; },
            drop: scope => { kept.delete(scope); },
            clear: () => kept.clear(),
            // For the dev log: why there was no hit.
            why(scope, name, key) {
                const call = kept.get(scope)?.calls.find(c => c.name === name);
                if (!call) return 'no page';
                const a = JSON.parse(call.key.slice(name.length)), b = JSON.parse(key.slice(name.length));
                return Object.keys({ ...a, ...b }).find(k => JSON.stringify(a[k]) !== JSON.stringify(b[k])) || 'too old';
            },
        };
    }

    // Calls after which a kept page may be wrong.
    const CHANGES = ['download', 'downloadPlaylist', 'addToTimeline', 'swapClip', 'importToPool', 'prepareDrag', 'setCategory', 'healthFix', 'dupApply', 'libraryRemove',
        'setCover', 'ungroup', 'draftSave', 'draftDiscard', 'editGroups', 'importDropped', 'undoDrop', 'reapplyDrop', 'editSections', 'editSteps',
        'undoOrganization', 'redoOrganization', 'setDivider', 'setFranchiseTag', 'tagAdd', 'tagRemove', 'rescanFolders', 'chooseLibraryDir',
        'chooseSaveDir', 'addLocalFolder', 'addKnownFolder', 'addExcludeFolder', 'importSetup', 'resetToDefaults', 'testKey', 'freesoundLogin', 'freesoundLogout'];
    // Settings that only change how the panel looks or sounds.
    const LOOKS = new Set(['hoverVolume', 'levelPreviews', 'compressVolume', 'alwaysOnTop', 'skipSilence', 'cardSize', 'folderUi', 'convertSaveTo', 'hoverPreviews', 'lastCollection', 'savedSearches', 'recentSearches']);
    // The panel's api, which calls `changed(name)` after a change (also a failed one: it may have changed part).
    function watch(api, changed) {
        const out = { ...api };
        // Looked up at each call: the UI checks (tools/check-*.cjs) replace functions after the panel has started.
        for (const name of Object.keys(api)) if (typeof api[name] === 'function') out[name] = (...args) => api[name](...args);
        for (const name of CHANGES) {
            if (api[name]) out[name] = async (...args) => { try { return await api[name](...args); } finally { changed(name); } };
        }
        if (api.saveSettings) {
            out.saveSettings = async patch => {
                const saved = await api.saveSettings(patch);
                if (Object.keys(patch || {}).some(k => !LOOKS.has(k))) changed('saveSettings');
                return saved;
            };
        }
        return out;
    }
    return { create, watch };
});
