'use strict';
// The renderer may shorten the folder allowlists but never add to them (adding goes through the folder dialogs).
const LISTS = ['localFolders', 'youtubeFolders'];

function safeFolderPatch(patch, saved) {
    const out = { ...patch };
    delete out.libraryDir; // changed only by the library folder dialog
    for (const k of LISTS) {
        if (!(k in out)) continue;
        const keep = new Set(saved[k] || []);
        if (!Array.isArray(out[k])) delete out[k];
        else out[k] = out[k].filter(f => keep.has(f));
    }
    return out;
}

module.exports = { safeFolderPatch };
