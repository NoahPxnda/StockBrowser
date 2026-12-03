// Where the app keeps its own data, so the media folder holds media only (chunk 213):
//
//   data   %APPDATA%\StockBrowser                                 settings, and per library:
//          <data>\libraries\<12 hex of the library path>\          library.json, tags.json, conversions.json, clips.json
//   cache  %LOCALAPPDATA%\StockBrowser\cache                      thumbs\ (download thumbnails), local\ (your folders' thumbnails,
//                                                                 waveforms, AI tag cache). Settings elsewhere (tests): <settings folder>\cache.
//
// Paths inside the per-library files keep their meaning: relative entries are relative to the library folder.
const fs = require('fs');
const { replaceFileSync } = require('./jsonfile');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const MOVED = '.moved-to-appdata';
const FILES = { 'library.json': 'items', 'tags.json': 'items', 'conversions.json': 'files' };

const dataDir = settings => path.dirname(settings.file);

function libraryDataDirFor(settings, libraryDir) {
    const id = crypto.createHash('sha1').update(path.resolve(libraryDir).toLowerCase()).digest('hex').slice(0, 12);
    return path.join(dataDir(settings), 'libraries', id);
}
const libraryDataDir = settings => libraryDataDirFor(settings, settings.get('libraryDir'));

function resetLibraryData(settings, commitSettings) {
    const root = dataDir(settings);
    const files = ['organization.json', 'library-setup.json', 'library-details.json', 'library-tv-details.json', 'library-film-details.json']
        .map(name => path.join(root, name));
    const libraries = path.join(root, 'libraries');
    if (fs.lstatSync(libraries, { throwIfNoEntry: false })?.isDirectory()) {
        for (const entry of fs.readdirSync(libraries, { withFileTypes: true })) {
            if (!entry.isDirectory() || !/^[a-f0-9]{12}$/.test(entry.name)) continue;
            for (const name of [...Object.keys(FILES), 'clips.json']) files.push(path.join(libraries, entry.name, name));
        }
    }
    const suffix = `.reset-${crypto.randomUUID()}`;
    const moved = [];
    try {
        for (const file of files) {
            if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
            fs.renameSync(file, file + suffix);
            moved.push(file);
        }
        commitSettings();
    } catch (error) {
        for (const file of moved.reverse()) fs.renameSync(file + suffix, file);
        throw error;
    }
}

function cacheDir(settings) {
    const { defaultSettingsPath } = require('./settings');
    if (path.resolve(settings.file).toLowerCase() !== path.resolve(defaultSettingsPath()).toLowerCase()) return path.join(dataDir(settings), 'cache');
    return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'StockBrowser', 'cache');
}

const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const sizeOf = p => { try { return fs.statSync(p).size; } catch { return -1; } };
const tryRmdir = p => { try { fs.rmdirSync(p); } catch { /* not empty, or gone */ } };

// Copies one library file to the data folder, checks the copy (parses, same entry count), and only then renames the
// old one. A corrupt or unreadable old file, an existing new file, or any failing step leaves the old file in place.
function moveJson(from, to, field) {
    if (!fs.existsSync(from) || fs.existsSync(to)) return false;
    const text = fs.readFileSync(from, 'utf8');
    const count = data => (data && typeof data === 'object' && data[field] && typeof data[field] === 'object' ? Object.keys(data[field]).length : -1);
    const wanted = count(JSON.parse(text));
    if (wanted < 0) return false;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    const tmp = `${to}.${crypto.randomUUID()}.tmp`;
    try {
        fs.writeFileSync(tmp, text);
        if (count(JSON.parse(fs.readFileSync(tmp, 'utf8'))) !== wanted) return false;
        if (fs.existsSync(to)) return false;
        replaceFileSync(tmp, to);
    } finally {
        fs.rmSync(tmp, { force: true });
    }
    fs.renameSync(from, fs.existsSync(from + MOVED) ? `${from}${MOVED}-${Date.now()}` : from + MOVED);
    return true;
}

// library.json, tags.json and conversions.json: from the library folder to its data folder. Returns the names moved.
function migrateLibraryData(settings, libraryDir = settings.get('libraryDir')) {
    const target = libraryDataDirFor(settings, libraryDir);
    const moved = [];
    for (const [name, field] of Object.entries(FILES)) {
        try { if (moveJson(path.join(libraryDir, name), path.join(target, name), field)) moved.push(name); } catch { /* the old file stays in use */ }
    }
    return moved;
}

// <library>\.thumbs\local -> <cache>\local. A whole-folder rename when the target is new, else file by file
// (copy, check the size, then remove the old one). Returns how many files moved.
function migrateLocal(settings, libraryDir = settings.get('libraryDir')) {
    const from = path.join(libraryDir, '.thumbs', 'local');
    const to = path.join(cacheDir(settings), 'local');
    if (!isDir(from) || path.resolve(from).toLowerCase() === path.resolve(to).toLowerCase()) return 0;
    let count = 0;
    try {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        if (!fs.existsSync(to)) { count = fs.readdirSync(from).length; fs.renameSync(from, to); }
    } catch { count = 0; }
    if (isDir(from)) {
        fs.mkdirSync(to, { recursive: true });
        for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
            if (!entry.isFile()) continue;
            const old = path.join(from, entry.name), fresh = path.join(to, entry.name);
            try {
                if (sizeOf(fresh) !== sizeOf(old)) {
                    fs.copyFileSync(old, fresh, fs.constants.COPYFILE_EXCL);
                    if (sizeOf(fresh) !== sizeOf(old)) { fs.rmSync(fresh, { force: true }); continue; }
                }
                fs.rmSync(old);
                count++;
            } catch { /* this file stays where it is */ }
        }
        tryRmdir(from);
    }
    tryRmdir(path.dirname(from));
    return count;
}

// <library>\.thumbs\<hash>.jpg|png -> <cache>\thumbs, with the index pointing at the new files. Old files are
// removed only after the index was written. A file that cannot be copied keeps its old place and entry.
// copy: replaceable for tests.
function migrateThumbs(library, { copy = fs.copyFileSync } = {}) {
    const from = path.join(library.root, '.thumbs');
    const to = path.join(cacheDir(library.settings), 'thumbs');
    if (!isDir(from)) return 0;
    const made = new Map(); // file name -> verified copy
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const old = path.join(from, entry.name), fresh = path.join(to, entry.name);
        try {
            fs.mkdirSync(to, { recursive: true });
            if (sizeOf(fresh) !== sizeOf(old)) copy(old, fresh);
            if (sizeOf(fresh) === sizeOf(old)) made.set(entry.name, fresh);
            else fs.rmSync(fresh, { force: true });
        } catch { /* stays where it is */ }
    }
    if (!made.size) return 0;
    try {
        if (fs.existsSync(library.indexFile)) {
            const here = path.resolve(from).toLowerCase();
            library.mutate(idx => {
                for (const e of Object.values(idx.items)) {
                    if (!e.thumb) continue;
                    const file = path.resolve(library.abs(e.thumb));
                    if (path.dirname(file).toLowerCase() === here && made.has(path.basename(file))) e.thumb = made.get(path.basename(file));
                }
            });
        }
    } catch { return 0; } // the index is unchanged, so every old file is still the one in use
    for (const name of made.keys()) fs.rmSync(path.join(from, name), { force: true });
    tryRmdir(from);
    return made.size;
}

// The library folder was moved (the old data folder belongs to its old path): when the new folder is where the old index's
// files now are, copy the data over. The old data stays. Switching to a different library copies nothing.
function adoptMovedLibrary(settings, oldDir, newDir) {
    if (!oldDir || !newDir || path.resolve(oldDir).toLowerCase() === path.resolve(newDir).toLowerCase()) return false;
    const from = libraryDataDirFor(settings, oldDir), to = libraryDataDirFor(settings, newDir);
    if (!fs.existsSync(path.join(from, 'library.json')) || fs.existsSync(path.join(to, 'library.json'))) return false;
    let index;
    try { index = JSON.parse(fs.readFileSync(path.join(from, 'library.json'), 'utf8')); } catch { return false; }
    const relative = Object.values((index && index.items) || {}).flatMap(e => Object.values(e.files || {}).map(f => f.file)).filter(f => f && !path.isAbsolute(f)).slice(0, 50);
    if (!relative.some(f => fs.existsSync(path.join(newDir, f)))) return false;
    fs.mkdirSync(to, { recursive: true });
    for (const name of ['tags.json', 'conversions.json', 'clips.json', 'library.json']) { // the index last: it is what says "moved in"
        try { if (fs.existsSync(path.join(from, name))) fs.copyFileSync(path.join(from, name), path.join(to, name), fs.constants.COPYFILE_EXCL); } catch { /* that file starts empty */ }
    }
    return true;
}

// Everything above, for the current library. Never throws: a failed step leaves the old place in use.
function migrateAll(settings, library, previousDir = null) {
    const done = { data: [], local: 0, thumbs: 0 };
    try { adoptMovedLibrary(settings, previousDir, settings.get('libraryDir')); } catch { /* starts with what the new folder holds */ }
    try { done.data = migrateLibraryData(settings); } catch { /* old place stays */ }
    try { done.local = migrateLocal(settings); } catch { /* old place stays */ }
    try { done.thumbs = migrateThumbs(library); } catch { /* old place stays */ }
    return done;
}

module.exports = { adoptMovedLibrary, dataDir, libraryDataDir, libraryDataDirFor, cacheDir, migrateLibraryData, migrateLocal, migrateThumbs, migrateAll, resetLibraryData, MOVED };
