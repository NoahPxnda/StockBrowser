// Export / import of the whole configuration as one JSON file (Settings → General → Backup).
const { DEFAULTS, isSecret } = require('./settings');
const path = require('path');

const ALWAYS_DROPPED = new Set(['klipyCustomer', 'ytdlpCookies', 'recentSearches']); // this install's identity, sign-in choice and history
// Programs, feeds and servers belong to this computer: exported for backups, never imported.
const LOCAL_ONLY = new Set(['ffmpegPath', 'ytdlpPath', 'updateFeed', 'lastVersion', 'libraryDir',
    'folderUi', 'folderTypes', 'groupOverrides', 'coverOverrides']);
const lists = {
    localFolders: 'Search folders', linkedPaths: 'Links', youtubeFolders: 'Earlier download folders',
    scanExclude: 'Scan exclusions', linkSkip: 'Hidden linked duplicates',
};

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const validText = value => typeof value === 'string' && value.trim() && !/[\x00-\x1f]/.test(value);
const absolute = value => validText(value) && (path.posix.isAbsolute(value) || path.win32.isAbsolute(value));

function validateFolders(settings) {
    for (const key of Object.keys(lists)) {
        const values = settings[key];
        if (values !== undefined && (!Array.isArray(values) || !values.every(key === 'scanExclude' ? validText : absolute)))
            throw new Error('Invalid folder list in setup file (' + lists[key] + ').');
    }
    const dirs = settings.saveDirs;
    if (dirs !== undefined && (!record(dirs) || !Object.entries(dirs).every(([key, dir]) =>
        Object.hasOwn(DEFAULTS.saveDirs, key) && (dir === '' || absolute(dir)))))
        throw new Error('Invalid download folder in setup file.');
    for (const key of ['folderUi', 'folderTypes']) {
        if (key in settings && !record(settings[key])) throw new Error('Invalid folder settings in setup file.');
    }
}

// Keep path changes separate until the user chooses to replace them.
function previewSetup(patch, current) {
    const preferences = { ...patch }, folders = {}, lines = [];
    delete preferences.saveDirs;
    for (const [type, dir] of Object.entries(patch.saveDirs || {})) {
        const old = current.saveDirs?.[type] || '';
        if (old === dir) continue;
        folders.saveDirs ||= { ...current.saveDirs };
        folders.saveDirs[type] = dir;
        lines.push('Download (' + type + ')\n' + (old || 'Default') + ' → ' + (dir || 'Default'));
    }
    for (const [key, label] of Object.entries(lists)) {
        delete preferences[key];
        if (!(key in patch) || JSON.stringify(current[key]) === JSON.stringify(patch[key])) continue;
        folders[key] = patch[key];
        const show = values => Array.isArray(values) ? values.join('\n') || 'None' : 'Invalid list';
        lines.push(label + '\nCurrent: ' + show(current[key]) + '\nFrom backup: ' + show(patch[key]));
    }
    return { preferences, folders, detail: lines.join('\n\n') };
}

function buildSetup(all, { keys = false } = {}) {
    const settings = {};
    for (const k of Object.keys(DEFAULTS)) {
        if (!(k in all) || ALWAYS_DROPPED.has(k) || (!keys && isSecret(k))) continue;
        settings[k] = all[k];
    }
    return { app: 'StockBrowser', format: 1, exported: new Date().toISOString(), settings };
}

function readSetup(text) {
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('That file is not a valid setup file.'); }
    if (!data || data.app !== 'StockBrowser' || !record(data.settings)) throw new Error('That file is not a Stock Browser setup file.');
    validateFolders(data.settings);
    const patch = {};
    for (const [k, v] of Object.entries(data.settings)) if (Object.hasOwn(DEFAULTS, k) && !ALWAYS_DROPPED.has(k) && !LOCAL_ONLY.has(k)) patch[k] = v;
    // Backups from before music had its own setting.
    if ('normalizeSounds' in patch && !('normalizeMusic' in patch)) patch.normalizeMusic = patch.normalizeSounds;
    return patch;
}

module.exports = { buildSetup, readSetup, previewSetup, LOCAL_ONLY };
