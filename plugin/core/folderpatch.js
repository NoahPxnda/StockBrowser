'use strict';
const path = require('node:path');
// The renderer may shorten the folder allowlists but never add to them (adding goes through the folder dialogs).
const LISTS = ['localFolders', 'youtubeFolders', 'linkedPaths', 'linkSkip'];

function safeFolderPatch(patch, saved) {
    const out = { ...patch };
    delete out.libraryDir; // changed only by the library folder dialog
    for (const k of LISTS) {
        if (!(k in out)) continue;
        const keep = new Set(saved[k] || []);
        if (!Array.isArray(out[k])) delete out[k];
        else out[k] = out[k].filter(f => keep.has(f));
    }
    // Removing a link also forgets the duplicates it kept hidden.
    if (out.linkedPaths) {
        const links = out.linkedPaths.map(p => path.resolve(p).toLowerCase());
        out.linkSkip = (saved.linkSkip || []).filter(s => links.some(l => s === l || s.startsWith(l + path.sep)));
    }
    return out;
}

module.exports = { safeFolderPatch };
