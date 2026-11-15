const fs = require('fs');
const path = require('path');

// Parsed JSON from `file`, or `fallback` when it is missing. An unreadable file (locked, no access) throws.
// A file that isn't valid JSON is kept as `<file>.bad-<time>` first, so the next save can't silently overwrite it.
function readJson(file, fallback) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
        if (e.code === 'ENOENT') return fallback;
        throw new Error(`Can't read ${path.basename(file)} (${e.code}). Close other programs using it and try again.`);
    }
    try { return JSON.parse(text); } catch {
        try { fs.renameSync(file, `${file}.bad-${Date.now()}`); } catch { /* the next save overwrites it */ }
        return fallback;
    }
}

// Windows scanners can briefly deny replacement after a file has been closed.
function replaceFileSync(temporary, file) {
    for (let attempt = 0; ; attempt++) {
        try { fs.renameSync(temporary, file); return; }
        catch (error) {
            if (attempt >= 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
        }
    }
}

module.exports = { readJson, replaceFileSync };
