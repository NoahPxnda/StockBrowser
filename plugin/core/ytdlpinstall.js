// Installs yt-dlp from the official GitHub release into the app's own folder and adds that folder to the user PATH.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { extractAll } = require('./unzip');

const BASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';

async function httpGet(url) {
    const r = await fetch(url, { redirect: 'follow' });
    if (!r.ok) throw new Error(`Download failed (${r.status}) for ${url.split('/').pop()}.`);
    return Buffer.from(await r.arrayBuffer());
}

// The new user PATH with `dir` appended, or null when it is already there. Existing entries are kept as they are.
function addToPath(current, dir) {
    const norm = p => p.trim().replace(/[\\/]+$/, '').toLowerCase();
    const parts = String(current || '').split(';').filter(Boolean);
    if (parts.some(p => norm(p) === norm(dir))) return null;
    return [...parts, dir].join(';');
}

const defaultReg = args => new Promise((res, rej) => execFile('reg', args, { windowsHide: true }, (e, out) => e ? rej(e) : res(String(out))));

// shortcut: writes HKCU\Environment directly without broadcasting WM_SETTINGCHANGE, so an already-open Explorer
// hands the new PATH only to terminals opened after the next sign-in; upgrade to a broadcast if that bites.
async function setUserPath(dir, reg = defaultReg) {
    let current = '';
    try { current = (/Path\s+REG_(?:EXPAND_)?SZ\s+(.*)/i.exec(await reg(['query', 'HKCU\\Environment', '/v', 'Path'])) || [])[1] || ''; } catch (e) { if (!/unable to find/i.test(String(e.message) + String(e.stderr))) throw e; /* no user PATH yet */ }
    const next = addToPath(current.trim(), dir);
    if (next) await reg(['add', 'HKCU\\Environment', '/v', 'Path', '/t', 'REG_EXPAND_SZ', '/d', next, '/f']);
}

const folderBin = dir => path.join(dir, 'yt-dlp', 'yt-dlp.exe');

// detect() -> { version, path } of any yt-dlp already on this computer, or null. Never overwrites one outside `dir`;
// the app's own copy (the old single exe or the folder build) is replaced by the faster folder build.
async function install({ dir, detect, fetch: get = httpGet, setPath = setUserPath }) {
    const existing = await detect();
    const own = existing && [path.join(dir, 'yt-dlp.exe'), folderBin(dir)].some(p => path.resolve(p).toLowerCase() === path.resolve(existing.path).toLowerCase());
    if (existing && !own) return { found: true, version: existing.version, path: existing.path };
    const [zip, sums] = await Promise.all([get(BASE + 'yt-dlp_win.zip'), get(BASE + 'SHA2-256SUMS')]);
    const want = (/^([0-9a-f]{64})\s+\*?yt-dlp_win\.zip\s*$/im.exec(String(sums)) || [])[1];
    if (!want || want !== crypto.createHash('sha256').update(zip).digest('hex')) throw new Error('The yt-dlp download failed its checksum check, so nothing was installed.');
    fs.mkdirSync(dir, { recursive: true });
    const part = path.join(dir, 'yt-dlp_win.zip.part'), fresh = path.join(dir, 'yt-dlp.new'), target = path.join(dir, 'yt-dlp'), old = path.join(dir, 'yt-dlp.old');
    try {
        fs.rmSync(fresh, { recursive: true, force: true });
        fs.writeFileSync(part, zip);
        extractAll(part, fresh);
        if (!fs.existsSync(path.join(fresh, 'yt-dlp.exe'))) throw new Error('The yt-dlp download did not contain yt-dlp.exe, so nothing was installed.');
        fs.rmSync(old, { recursive: true, force: true });
        const hadOld = fs.existsSync(target);
        if (hadOld) fs.renameSync(target, old);
        try { fs.renameSync(fresh, target); } catch (e) { if (hadOld) fs.renameSync(old, target); throw e; } // rollback
        fs.rmSync(old, { recursive: true, force: true });
    } finally {
        fs.rmSync(part, { force: true });
        fs.rmSync(fresh, { recursive: true, force: true });
    }
    fs.rmSync(path.join(dir, 'yt-dlp.exe'), { force: true }); // the old single-file build
    await setPath(target);
    return { installed: true, path: folderBin(dir) };
}

// The app's own copy lives here; ytdlp.js looks in it too.
const appDir = () => path.join(process.env.LOCALAPPDATA || require('os').homedir(), 'StockBrowser', 'bin');

module.exports = { install, addToPath, setUserPath, appDir, folderBin };
