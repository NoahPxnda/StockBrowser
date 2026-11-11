// Installs yt-dlp from the official GitHub release into the app's own folder and adds that folder to the user PATH.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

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

const reg = args => new Promise((res, rej) => execFile('reg', args, { windowsHide: true }, (e, out) => e ? rej(e) : res(String(out))));

// shortcut: writes HKCU\Environment directly without broadcasting WM_SETTINGCHANGE, so an already-open Explorer
// hands the new PATH only to terminals opened after the next sign-in; upgrade to a broadcast if that bites.
async function setUserPath(dir) {
    let current = '';
    try { current = (/Path\s+REG_(?:EXPAND_)?SZ\s+(.*)/i.exec(await reg(['query', 'HKCU\\Environment', '/v', 'Path'])) || [])[1] || ''; } catch { /* no user PATH yet */ }
    const next = addToPath(current.trim(), dir);
    if (next) await reg(['add', 'HKCU\\Environment', '/v', 'Path', '/t', 'REG_EXPAND_SZ', '/d', next, '/f']);
}

// detect() -> { version, path } of any yt-dlp already on this computer, or null. Never overwrites one.
async function install({ dir, detect, fetch: get = httpGet, setPath = setUserPath }) {
    const existing = await detect();
    if (existing) return { found: true, version: existing.version, path: existing.path };
    const [bin, sums] = await Promise.all([get(BASE + 'yt-dlp.exe'), get(BASE + 'SHA2-256SUMS')]);
    const want = (/^([0-9a-f]{64})\s+\*?yt-dlp\.exe\s*$/im.exec(String(sums)) || [])[1];
    if (!want || want !== crypto.createHash('sha256').update(bin).digest('hex')) throw new Error('The yt-dlp download failed its checksum check, so nothing was installed.');
    fs.mkdirSync(dir, { recursive: true });
    const target = path.join(dir, 'yt-dlp.exe');
    const tmp = target + '.part';
    fs.writeFileSync(tmp, bin);
    fs.renameSync(tmp, target);
    await setPath(dir);
    return { installed: true, path: target };
}

// The app's own copy lives here; ytdlp.js looks in it too.
const appDir = () => path.join(process.env.LOCALAPPDATA || require('os').homedir(), 'StockBrowser', 'bin');

module.exports = { install, addToPath, appDir };
