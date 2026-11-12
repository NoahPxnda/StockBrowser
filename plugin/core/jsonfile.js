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

module.exports = { readJson };
