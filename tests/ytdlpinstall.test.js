const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { install, addToPath } = require('../plugin/core/ytdlpinstall');

const exe = Buffer.from('MZ fake yt-dlp');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
function setup(over = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ytinst-'));
    const calls = { fetch: [], paths: [] };
    const fetch = async url => { calls.fetch.push(url); return /SHA2-256SUMS$/.test(url) ? Buffer.from(`${over.sum || sha(exe)}  yt-dlp.exe\n${'0'.repeat(64)}  yt-dlp\n`) : exe; };
    const opts = { dir, fetch, setPath: async d => { calls.paths.push(d); }, detect: async () => null, ...over };
    return { dir, calls, opts };
}

test('an existing install is reported and nothing is downloaded or written', async () => {
    const { dir, calls, opts } = setup({ detect: async () => ({ version: '2026.01.01', path: 'C:/tools/yt-dlp.exe' }) });
    const r = await install(opts);
    assert.deepEqual(r, { found: true, version: '2026.01.01', path: 'C:/tools/yt-dlp.exe' });
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.paths.length, 0);
    assert.deepEqual(fs.readdirSync(dir), []);
});

test('a checksum mismatch writes nothing', async () => {
    const { dir, calls, opts } = setup({ sum: 'a'.repeat(64) });
    await assert.rejects(install(opts), /checksum/i);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.equal(calls.paths.length, 0);
});

test('success writes the exe into the app folder and adds PATH once', async () => {
    const { dir, calls, opts } = setup();
    const r = await install(opts);
    assert.equal(r.installed, true);
    assert.equal(r.path, path.join(dir, 'yt-dlp.exe'));
    assert.deepEqual(fs.readFileSync(r.path), exe);
    assert.deepEqual(fs.readdirSync(dir), ['yt-dlp.exe']);
    assert.deepEqual(calls.paths, [dir]);
    assert.ok(calls.fetch.every(u => u.startsWith('https://github.com/yt-dlp/yt-dlp/releases/latest/download/')));
});

test('addToPath keeps the old value and adds the folder once', () => {
    assert.equal(addToPath('C:/a;C:/b', 'C:/x'), 'C:/a;C:/b;C:/x');
    assert.equal(addToPath('C:/a;C:/X/', 'C:/x'), null);
    assert.equal(addToPath('', 'C:/x'), 'C:/x');
});
