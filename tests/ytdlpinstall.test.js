const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { install, addToPath } = require('../plugin/core/ytdlpinstall');
const { tempDir } = require('./helpers');

// A stored (uncompressed) zip of { name: Buffer }.
function makeZip(files) {
    const locals = [], central = [];
    let off = 0;
    for (const [name, data] of Object.entries(files)) {
        const n = Buffer.from(name), crc = zlib.crc32(data);
        const l = Buffer.alloc(30); l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(20, 4); l.writeUInt32LE(crc, 14); l.writeUInt32LE(data.length, 18); l.writeUInt32LE(data.length, 22); l.writeUInt16LE(n.length, 26);
        const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16); c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(off, 42);
        locals.push(l, n, data); central.push(c, n);
        off += 30 + n.length + data.length;
    }
    const cd = Buffer.concat(central);
    const e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(central.length / 2, 8); e.writeUInt16LE(central.length / 2, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
    return Buffer.concat([...locals, cd, e]);
}

const exe = Buffer.from('MZ fake yt-dlp');
const goodZip = makeZip({ 'yt-dlp.exe': exe, '_internal/base.dll': Buffer.from('dll') });
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
function setup(over = {}) {
    const dir = path.join(tempDir('ytinst-'), 'bin');
    const zip = over.zip || goodZip;
    const calls = { fetch: [], paths: [] };
    const fetch = async url => { calls.fetch.push(url); return /SHA2-256SUMS$/.test(url) ? Buffer.from(`${over.sum || sha(zip)}  yt-dlp_win.zip\n${'0'.repeat(64)}  yt-dlp.exe\n`) : zip; };
    const opts = { dir, fetch, setPath: async d => { calls.paths.push(d); }, detect: async () => null, ...over.opts };
    return { dir, calls, opts };
}

test('an existing install elsewhere is reported and nothing is downloaded or written', async () => {
    const { dir, calls, opts } = setup({ opts: { detect: async () => ({ version: '2026.01.01', path: 'C:/tools/yt-dlp.exe' }) } });
    const r = await install(opts);
    assert.deepEqual(r, { found: true, version: '2026.01.01', path: 'C:/tools/yt-dlp.exe' });
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.paths.length, 0);
    assert.equal(fs.existsSync(dir), false);
});

test('a checksum mismatch writes nothing', async () => {
    const { dir, calls, opts } = setup({ sum: 'a'.repeat(64) });
    await assert.rejects(install(opts), /checksum/i);
    assert.equal(fs.existsSync(dir) ? fs.readdirSync(dir).length : 0, 0);
    assert.equal(calls.paths.length, 0);
});

test('success installs the folder build, adds its folder to PATH and leaves no temp files', async () => {
    const { dir, calls, opts } = setup();
    const r = await install(opts);
    assert.equal(r.installed, true);
    assert.equal(r.path, path.join(dir, 'yt-dlp', 'yt-dlp.exe'));
    assert.deepEqual(fs.readFileSync(r.path), exe);
    assert.equal(fs.readFileSync(path.join(dir, 'yt-dlp', '_internal', 'base.dll'), 'utf8'), 'dll');
    assert.deepEqual(fs.readdirSync(dir), ['yt-dlp']);
    assert.deepEqual(calls.paths, [path.join(dir, 'yt-dlp')]);
    assert.ok(calls.fetch.every(u => u.startsWith('https://github.com/yt-dlp/yt-dlp/releases/latest/download/')));
});

test('an old single yt-dlp.exe in the app folder is replaced by the folder build', async () => {
    const { dir, opts } = setup();
    fs.mkdirSync(dir, { recursive: true });
    const old = path.join(dir, 'yt-dlp.exe');
    fs.writeFileSync(old, 'old');
    opts.detect = async () => ({ version: '1', path: old });
    const r = await install(opts);
    assert.equal(r.installed, true);
    assert.deepEqual(fs.readdirSync(dir), ['yt-dlp']);
});

test('a zip without yt-dlp.exe keeps the previous folder working', async () => {
    const zip = makeZip({ 'readme.txt': Buffer.from('x') });
    const { dir, opts } = setup({ zip });
    fs.mkdirSync(path.join(dir, 'yt-dlp'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'yt-dlp', 'yt-dlp.exe'), 'prev');
    await assert.rejects(install(opts));
    assert.equal(fs.readFileSync(path.join(dir, 'yt-dlp', 'yt-dlp.exe'), 'utf8'), 'prev');
    assert.deepEqual(fs.readdirSync(dir), ['yt-dlp']);
});

test('an existing folder build is replaced by a newer one when install runs again', async () => {
    const { dir, opts } = setup();
    fs.mkdirSync(path.join(dir, 'yt-dlp'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'yt-dlp', 'yt-dlp.exe'), 'prev');
    opts.detect = async () => ({ version: '1', path: path.join(dir, 'yt-dlp', 'yt-dlp.exe') });
    const r = await install(opts);
    assert.deepEqual(fs.readFileSync(r.path), exe);
    assert.deepEqual(fs.readdirSync(dir), ['yt-dlp']);
});

test('addToPath keeps the old value and adds the folder once', () => {
    assert.equal(addToPath('C:/a;C:/b', 'C:/x'), 'C:/a;C:/b;C:/x');
    assert.equal(addToPath('C:/a;C:/X/', 'C:/x'), null);
    assert.equal(addToPath('', 'C:/x'), 'C:/x');
});

test('Chunk 128: a failed PATH query writes nothing; a missing PATH is created', async () => {
    const { setUserPath } = require('../plugin/core/ytdlpinstall');
    const calls = [];
    const run = answer => async (script, env) => { calls.push(env.SB_PATH || 'read'); return answer(); };
    await assert.rejects(setUserPath('C:/d', { run: run(() => { throw new Error('Access is denied'); }) }));
    assert.deepStrictEqual(calls, ['read']);
    calls.length = 0;
    await setUserPath('C:/d', { run: run(() => '') });
    assert.deepStrictEqual(calls, ['read', 'C:/d']);
});

test('PATH keeps accented letters, emoji and %variables% (a throwaway registry key)', { skip: process.platform !== 'win32' }, async t => {
    const { setUserPath } = require('../plugin/core/ytdlpinstall');
    const { execFileSync } = require('node:child_process');
    const key = `Software\\StockBrowserTest-${process.pid}`, before = '%USERPROFILE%\\bin;C:\\Jürgen\\Übung 東京 🎵';
    const ps = script => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, env: { ...process.env, SB_KEY: key } }).toString().trim();
    t.after(() => ps('[Microsoft.Win32.Registry]::CurrentUser.DeleteSubKey($env:SB_KEY, $false)'));
    await setUserPath(before, { key });
    await setUserPath('C:\\new', { key });
    const saved = ps("$k=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($env:SB_KEY); $k.GetValueKind('Path').ToString()+' '+[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($k.GetValue('Path','','DoNotExpandEnvironmentNames')))").split(' ');
    assert.equal(saved[0], 'ExpandString');
    assert.equal(Buffer.from(saved[1], 'base64').toString('utf8'), `${before};C:\\new`);
});

// Chunk 260: Deno, the JavaScript runtime yt-dlp needs for YouTube.
const { installDeno, denoBin } = require('../plugin/core/ytdlpinstall');

function denoSetup(over = {}) {
    const dir = path.join(tempDir('ytdeno-'), 'bin');
    const zip = makeZip({ 'deno.exe': Buffer.from('MZ fake deno') });
    const calls = [];
    // Deno's Windows checksum file is PowerShell Get-FileHash output.
    const fetch = async url => { calls.push(url); return url.endsWith('.sha256sum') ? Buffer.from(`\r\nAlgorithm : SHA256\r\nHash      : ${(over.sum || sha(zip)).toUpperCase()}\r\nPath      : C:\a\deno.zip\r\n`) : zip; };
    return { dir, calls, opts: { dir, fetch, detect: async () => over.found || null } };
}

test('deno: a checksum mismatch writes nothing', async () => {
    const { dir, opts } = denoSetup({ sum: 'a'.repeat(64) });
    await assert.rejects(installDeno(opts), /checksum/i);
    assert.equal(fs.existsSync(dir), false);
});

test('deno: a good download lands at denoBin and leaves no temp files', async () => {
    const { dir, calls, opts } = denoSetup();
    const r = await installDeno(opts);
    assert.deepEqual(r, { installed: true, path: denoBin(dir) });
    assert.equal(fs.readFileSync(denoBin(dir), 'utf8'), 'MZ fake deno');
    assert.deepEqual(fs.readdirSync(dir), ['deno']);
    assert.ok(calls.every(u => u.startsWith('https://github.com/denoland/deno/releases/latest/download/')));
});

test('deno: an existing runtime downloads nothing', async () => {
    const { dir, calls, opts } = denoSetup({ found: 'path' });
    assert.deepEqual(await installDeno(opts), { found: 'path' });
    assert.equal(calls.length, 0);
    assert.equal(fs.existsSync(dir), false);
});
