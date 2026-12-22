// Installs yt-dlp from the official GitHub release into the app's own folder and adds that folder to the user PATH.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { extractAll } = require('./unzip');

const BASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';

async function httpGet(url) {
    const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(5 * 60_000) });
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

// Values travel as environment variables and Base64: reg.exe answers in the console code page, which breaks letters like ü.
const powershell = (script, env) => new Promise((res, rej) => execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; ${script}`],
    { windowsHide: true, env: { ...process.env, ...env } }, (e, out) => e ? rej(e) : res(String(out).trim())));
const READ_PATH = `$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($env:SB_KEY); if($k){[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$k.GetValue('Path','','DoNotExpandEnvironmentNames')))}`;
const WRITE_PATH = `$k=[Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($env:SB_KEY); $k.SetValue('Path',$env:SB_PATH,'ExpandString'); $k.Close()`;

// shortcut: writes HKCU\Environment directly without broadcasting WM_SETTINGCHANGE, so an already-open Explorer
// hands the new PATH only to terminals opened after the next sign-in; upgrade to a broadcast if that bites.
async function setUserPath(dir, { run = powershell, key = 'Environment' } = {}) {
    const current = Buffer.from(await run(READ_PATH, { SB_KEY: key }), 'base64').toString('utf8'); // '' = no user PATH yet
    const next = addToPath(current.trim(), dir);
    if (next) await run(WRITE_PATH, { SB_KEY: key, SB_PATH: next });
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
    unpack({ dir, zip, name: 'yt-dlp', exe: 'yt-dlp.exe' });
    fs.rmSync(path.join(dir, 'yt-dlp.exe'), { force: true }); // the old single-file build
    await setPath(path.join(dir, 'yt-dlp'));
    return { installed: true, path: folderBin(dir) };
}

// Extracts a checked zip into <dir>/<name>. A previous folder stays until the new one is in place.
function unpack({ dir, zip, name, exe }) {
    fs.mkdirSync(dir, { recursive: true });
    const part = path.join(dir, `${name}.zip.part`), fresh = path.join(dir, `${name}.new`), target = path.join(dir, name), old = path.join(dir, `${name}.old`);
    try {
        fs.rmSync(fresh, { recursive: true, force: true });
        fs.writeFileSync(part, zip);
        extractAll(part, fresh);
        if (!fs.existsSync(path.join(fresh, exe))) throw new Error(`The ${name} download did not contain ${exe}, so nothing was installed.`);
        fs.rmSync(old, { recursive: true, force: true });
        const hadOld = fs.existsSync(target);
        if (hadOld) fs.renameSync(target, old);
        try { fs.renameSync(fresh, target); } catch (e) { if (hadOld) fs.renameSync(old, target); throw e; } // rollback
        fs.rmSync(old, { recursive: true, force: true });
    } finally {
        fs.rmSync(part, { force: true });
        fs.rmSync(fresh, { recursive: true, force: true });
    }
}

const DENO_BASE = 'https://github.com/denoland/deno/releases/latest/download/';
const DENO_ZIP = 'deno-x86_64-pc-windows-msvc.zip';
const denoBin = dir => path.join(dir, 'deno', 'deno.exe');

// Deno is the JavaScript runtime yt-dlp needs for YouTube. detect() -> any runtime already usable, or null.
async function installDeno({ dir, detect, fetch: get = httpGet }) {
    const found = await detect();
    if (found) return { found };
    const [zip, sums] = await Promise.all([get(DENO_BASE + DENO_ZIP), get(DENO_BASE + DENO_ZIP + '.sha256sum')]);
    // The checksum file holds this one zip's hash (PowerShell Get-FileHash text or "hash  name").
    const want = (/\b[0-9a-f]{64}\b/i.exec(String(sums)) || [])[0];
    if (!want || want.toLowerCase() !== crypto.createHash('sha256').update(zip).digest('hex')) throw new Error('The Deno download failed its checksum check, so nothing was installed.');
    unpack({ dir, zip, name: 'deno', exe: 'deno.exe' });
    return { installed: true, path: denoBin(dir) };
}

// The app's own copy lives here; ytdlp.js looks in it too.
const appDir = () => path.join(process.env.LOCALAPPDATA || require('os').homedir(), 'StockBrowser', 'bin');

module.exports = { install, installDeno, addToPath, setUserPath, appDir, folderBin, denoBin };
