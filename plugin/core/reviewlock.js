const fs = require('fs');
const path = require('path');

const { sleepSync: pause } = require('./jsonfile');

// A dead writer must not leave recovery permanently locked out; a live one is waited for up to waitMs.
function withLock(file, action, { waitMs = 5000 } = {}) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const deadline = Date.now() + waitMs;
    let handle;
    // Windows answers EPERM, not EEXIST, while a just-released lock is still being deleted.
    const deleting = error => error.code === 'EPERM' && Date.now() < deadline;
    while (handle === undefined) {
        try { handle = fs.openSync(file, 'wx'); break; }
        catch (error) {
            if (deleting(error)) { pause(25); continue; }
            if (error.code !== 'EEXIST') throw error;
        }
        let pid = 0;
        try { pid = Number(fs.readFileSync(file, 'utf8')); }
        catch (error) { if (error.code === 'ENOENT' || deleting(error)) continue; throw error; } // just released
        if (Number.isSafeInteger(pid) && pid > 0) {
            try { process.kill(pid, 0); }
            catch (probe) {
                if (probe.code === 'ESRCH') {
                    try { fs.unlinkSync(file); } catch (error) { if (error.code !== 'ENOENT' && !deleting(error)) throw error; }
                    continue;
                }
                if (probe.code !== 'EPERM') throw probe; // EPERM: the process exists
            }
        } else {
            // No pid: a writer died between create and write. A fresh empty file is still being written, so only an old one is stale.
            try {
                if (Date.now() - fs.statSync(file).mtimeMs > 30000) { fs.unlinkSync(file); continue; }
            } catch (error) { if (error.code === 'ENOENT' || deleting(error)) continue; throw error; }
        }
        if (Date.now() >= deadline) throw new Error('Organization store is locked');
        pause(25);
    }
    try { fs.writeFileSync(handle, String(process.pid)); return action(); }
    finally { fs.closeSync(handle); fs.unlinkSync(file); }
}

module.exports = { withLock };
