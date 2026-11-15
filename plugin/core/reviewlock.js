const fs = require('fs');
const path = require('path');

// A dead writer must not leave recovery permanently locked out.
function withLock(file, action) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let handle;
    try { handle = fs.openSync(file, 'wx'); }
    catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const pid = Number(fs.readFileSync(file, 'utf8'));
        if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Organization store is locked');
        try { process.kill(pid, 0); throw new Error('Organization store is locked'); }
        catch (probe) { if (probe.code !== 'ESRCH') throw probe; }
        fs.unlinkSync(file);
        return withLock(file, action);
    }
    try { fs.writeFileSync(handle, String(process.pid)); return action(); }
    finally { fs.closeSync(handle); fs.unlinkSync(file); }
}

module.exports = { withLock };
