const fs = require('fs');

// Parsed JSON from `file`, or `fallback` when it is missing. A file that exists but can't be read
// as JSON is kept as `<file>.bad` first, so the next save can't silently overwrite it.
function readJson(file, fallback) {
    let text;
    try { text = fs.readFileSync(file, 'utf8'); } catch { return fallback; }
    try { return JSON.parse(text); } catch {
        try { fs.renameSync(file, `${file}.bad`); } catch { /* the next save overwrites it */ }
        return fallback;
    }
}

module.exports = { readJson };
