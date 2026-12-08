const fs = require('fs');
const path = require('path');

// Parsed JSON from `file`, or `fallback` when it is missing. An unreadable file (locked, no access) throws.
// A file that isn't valid JSON is kept as `<file>.bad-<time>` first, so the next save can't silently overwrite it.
// `onBad(copyPath)` is told when a file was invalid, with the path of its kept copy (when the rename worked).
function readJson(file, fallback, onBad) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch (e) {
        if (e.code === 'ENOENT') return fallback;
        throw new Error(`Can't read ${path.basename(file)} (${e.code}). Close other programs using it and try again.`);
    }
    try { return JSON.parse(text); } catch {
        const copy = `${file}.bad-${Date.now()}`;
        try { fs.renameSync(file, copy); } catch { /* the next save overwrites it */ }
        if (onBad) onBad(copy);
        return fallback;
    }
}

// Blocks this thread for ms (retry back-off in synchronous file code).
const sleepSync = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// Windows scanners can briefly deny replacement after a file has been closed.
function replaceFileSync(temporary, file) {
    for (let attempt = 0; ; attempt++) {
        try { fs.renameSync(temporary, file); return; }
        catch (error) {
            if (attempt >= 4 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
            sleepSync(25);
        }
    }
}

// Writes `content` (text or a Buffer) to a temp file beside `file`, then swaps it in, so a crash or a full disk
// leaves the old file whole instead of a truncated one.
function writeFileAtomic(file, content) {
    const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
    try {
        const fd = fs.openSync(tmp, 'w');
        try { fs.writeFileSync(fd, content); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
        replaceFileSync(tmp, file);
    } catch (error) {
        try { fs.rmSync(tmp, { force: true }); } catch { /* nothing more to clean */ }
        throw error;
    }
}

function writeJsonAtomic(file, data, space) { writeFileAtomic(file, JSON.stringify(data, null, space)); }

module.exports = { readJson, sleepSync, replaceFileSync, writeFileAtomic, writeJsonAtomic };
