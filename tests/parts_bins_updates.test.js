const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const { ResolveBridge } = require('../plugin/core/resolve');
const { fakeResolve } = require('./fake_resolve');
const klipy = require('../plugin/core/sources/klipy');
const { Updater, newer } = require('../plugin/core/updater');
const freesoundAuth = require('../plugin/core/freesoundAuth');
const { testKey } = require('../plugin/core/keytest');
const { tempSettings, tempDir } = require('./helpers');

test('only a part on the timeline: source in/out, length of the part', async () => {
    const f = fakeResolve({ clipFps: '25' });
    const b = new ResolveBridge(f.wi, 'id');
    await b.addToTimeline('C:\\Lib\\song.mp3', 'audio', 200, { part: { start: 80, end: 105 }, movePlayhead: false });
    const info = f.log.find(l => l[0] === 'Append')[1];
    assert.equal(info.startFrame, 2000, '80 s at the clip\'s 25 fps');
    assert.equal(info.endFrame, 2625, 'AppendToTimeline stops before endFrame');
    assert.equal(info.mediaType, 2);
    // No part (or a wrong one): the whole clip, as before.
    await b.addToTimeline('C:\\Lib\\v.mp4', 'video', 10, { part: { start: 5, end: 2 }, movePlayhead: false });
    const whole = f.log.filter(l => l[0] === 'Append')[1][1];
    assert.equal(whole.startFrame, undefined);
});

test('Media Pool bins: any path, made where missing; "" = the open bin; existing clips stay where they are', async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    await b.importOnly('C:\\Lib\\boom.wav', 'audio', { bin: 'Audio/SFX\\Hits' });
    assert.deepEqual(f.log.filter(l => l[0] === 'AddSubFolder').map(l => l[1]), ['Audio', 'SFX', 'Hits']);
    assert.deepEqual(f.log.find(l => l[0] === 'ImportMedia'), ['ImportMedia', 'Hits', 'C:\\Lib\\boom.wav']);
    const again = await b.importOnly('C:\\Lib\\boom.wav', 'audio', { bin: 'Audio/SFX/Hits' });
    assert.equal(again.imported, false, 'found in that bin: not imported twice');
    assert.equal(f.log.filter(l => l[0] === 'AddSubFolder').length, 3, 'bins not made twice');

    const g = fakeResolve();
    const c = new ResolveBridge(g.wi, 'id');
    await c.importOnly('C:\\Lib\\x.mp4', 'video', { bin: '' });
    assert.deepEqual(g.log.find(l => l[0] === 'ImportMedia'), ['ImportMedia', 'Master', 'C:\\Lib\\x.mp4'], 'the bin open in the Media Pool');
    await c.importOnly('C:\\Lib\\y.mp4', 'video');
    assert.deepEqual(g.log.filter(l => l[0] === 'ImportMedia')[1], ['ImportMedia', 'Videos', 'C:\\Lib\\y.mp4'], 'default: Stock Library/Videos');
    assert.equal((await c.status()).projectId, 'p1');
});

test('KLIPY: GIFs and stickers as GIF, key in the address, ads left out', async () => {
    const size = (fmt, n) => ({ url: `https://static.klipy.com/${n}.${fmt}`, width: 498, height: 280, size: 1000 });
    const file = n => ({ hd: { gif: size('gif', `${n}-hd`), mp4: size('mp4', `${n}-hd`), webp: size('webp', `${n}-hd`) }, sm: { jpg: size('jpg', `${n}-sm`), mp4: size('mp4', `${n}-sm`), webp: size('webp', `${n}-sm`) } });
    const urls = [];
    const f = async url => {
        urls.push(url);
        return { ok: true, status: 200, json: async () => ({ result: true, data: { data: [{ id: 80410716, slug: 'hello-hi-662', title: 'Hello', file: file('a'), tags: ['hi'] }, { type: 'ad', id: 1 }], current_page: 1, has_next: true } }) };
    };
    const settings = tempSettings({ klipyCustomer: 'anon-1' });
    const r = await klipy.search({ query: 'hello', page: 1, perPage: 30, gifType: 'gifs' }, { key: 'KEY', fetchFn: f, settings });
    assert.match(urls[0], /^https:\/\/api\.klipy\.com\/api\/v1\/KEY\/gifs\/search\?/);
    assert.match(urls[0], /customer_id=anon-1/);
    assert.equal(r.items.length, 1, 'the ad is left out');
    const a = r.items[0];
    assert.equal(a.key, 'klipy:video:80410716');
    assert.equal(a.variants[0].ext, 'gif');
    assert.equal(a.preview, 'https://static.klipy.com/a-sm.mp4');
    assert.equal(a.thumb, 'https://static.klipy.com/a-sm.jpg');
    assert.equal(a.rightsUnknown, true);
    assert.equal(r.hasMore, true);
    const st = klipy.asset({ id: 2, file: file('b') }, true);
    assert.equal(st.variants[0].ext, 'gif');
    assert.equal(st.hoverImage, 'https://static.klipy.com/b-sm.webp');
    await klipy.search({ page: 1, perPage: 30, gifType: 'stickers' }, { key: 'KEY', fetchFn: f, settings });
    assert.match(urls[1], /\/KEY\/stickers\/trending\?/);
    const notFound = async () => ({ ok: false, status: 404, json: async () => ({}), text: async () => 'not found' });
    await assert.rejects(klipy.search({ page: 1, perPage: 30 }, { key: 'BAD', fetchFn: notFound, settings }), e => e.needsKey);
    assert.equal((await testKey('klipy', 'BAD', notFound)).ok, false);
});

test('Freesound login: errors are recognised instead of leaving you on them', () => {
    assert.match(freesoundAuth.errorFromUrl('https://freesound.org/home/app_permissions/permission_granted/?error=access_denied'), /cancelled/);
    assert.equal(freesoundAuth.errorFromUrl('https://freesound.org/home/app_permissions/permission_granted/?code=abc'), null);
    assert.match(freesoundAuth.errorFromPage('https://freesound.org/apiv2/oauth2/authorize/?client_id=x', 'Oops! there were some errors...'), /client ID/);
    assert.equal(freesoundAuth.errorFromPage('https://freesound.org/apiv2/oauth2/authorize/?client_id=x', 'Log in to Freesound Username Password'), null);
    assert.equal(freesoundAuth.codeFromUrl('http://localhost:8000/callback?code=xyz&state=1'), 'xyz', 'an app callback URL works too');
    assert.equal(freesoundAuth.codeFromUrl('http://localhost:8000/callback?code=xyz&state=1', '1'), 'xyz');
    assert.equal(freesoundAuth.codeFromUrl('http://localhost:8000/callback?code=xyz&state=evil', '1'), null, 'a code with a foreign state is refused');
});

// A real ZIP (stored entries) with the files an update must have.
function zipOf(files) {
    const parts = [];
    const central = [];
    let offset = 0;
    for (const [name, text] of Object.entries(files)) {
        const data = Buffer.from(text);
        const nameBuf = Buffer.from(name);
        const crc = zlib.crc32 ? zlib.crc32(data) : 0;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
        parts.push(local, nameBuf, data);
        const c = Buffer.alloc(46);
        c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt32LE(crc, 16);
        c.writeUInt32LE(data.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(nameBuf.length, 28); c.writeUInt32LE(offset, 42);
        central.push(c, nameBuf);
        offset += 30 + nameBuf.length + data.length;
    }
    const cd = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 8); end.writeUInt16LE(Object.keys(files).length, 10);
    end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
    return Buffer.concat([...parts, cd, end]);
}

test('updates: newer version found, downloaded, checked and copied over; Resolve\'s module and dev copies untouched', async () => {
    assert.ok(newer('1.10.0', '1.9.2') && !newer('1.1.0', '1.1.0') && !newer('1.0.9', '1.1'));
    const dir = path.join(tempDir(), 'Workflow Integration Plugins', 'com.noahp.stockbrowser');
    fs.mkdirSync(path.join(dir, 'core'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.js'), 'old');
    fs.writeFileSync(path.join(dir, 'WorkflowIntegration.node'), 'resolve');
    const zip = zipOf({ 'main.js': 'new', 'manifest.xml': '<x/>', 'core/updater.js': 'u', 'WorkflowIntegration.node': 'not ours' });
    const feed = { version: '1.2.0', zip: 'https://example.com/StockBrowser-1.2.0.zip', sha256: crypto.createHash('sha256').update(zip).digest('hex'), notes: 'Faster.' };
    let feedCalls = 0;
    const fetchFn = async url => {
        if (url.endsWith('latest.json')) { feedCalls++; return { ok: true, status: 200, json: async () => feed }; }
        return { ok: true, status: 200, headers: { get: () => String(zip.length) }, body: { getReader: () => { let sent = false; return { read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: new Uint8Array(zip) })) }; } } };
    };
    const settings = tempSettings();
    const u = new Updater(settings, { current: '1.1.0', pluginDir: dir, feed: 'https://example.com/latest.json', workDir: path.join(tempDir(), 'updates'), fetchFn });
    const info = await u.check();
    assert.equal(info.available, true);
    assert.equal(info.version, '1.2.0');
    await new Updater(settings, { current: '1.1.0', pluginDir: dir, feed: 'https://example.com/latest.json', workDir: tempDir(), fetchFn }).check();
    assert.equal(feedCalls, 1, 'at most once a day');
    const r = await u.install();
    assert.deepEqual(r, { updated: true, version: '1.2.0' });
    assert.equal(fs.readFileSync(path.join(dir, 'main.js'), 'utf8'), 'new');
    assert.equal(fs.readFileSync(path.join(dir, 'core', 'updater.js'), 'utf8'), 'u');
    assert.equal(fs.readFileSync(path.join(dir, 'WorkflowIntegration.node'), 'utf8'), 'resolve', 'Resolve\'s module is never replaced');

    // A damaged download changes nothing.
    fs.writeFileSync(path.join(dir, 'main.js'), 'old');
    feed.sha256 = 'de'.repeat(32);
    await assert.rejects(new Updater(tempSettings(), { current: '1.1.0', pluginDir: dir, feed: 'https://example.com/latest.json', workDir: tempDir(), fetchFn }).install(), /damaged/);
    assert.equal(fs.readFileSync(path.join(dir, 'main.js'), 'utf8'), 'old');

    // A source folder (not in Resolve's plugin folder) never updates itself; no feed = no checks.
    await assert.rejects(new Updater(tempSettings(), { current: '1.1.0', pluginDir: tempDir(), feed: 'https://example.com/latest.json', workDir: tempDir(), fetchFn }).install(), /development/);
    assert.equal((await new Updater(tempSettings(), { current: '1.1.0', pluginDir: dir, feed: '', workDir: tempDir(), fetchFn }).check()).available, false);
});

test('updates: oversized download is refused before reading and leaves no staging files', async () => {
    const dir = path.join(tempDir(), 'Workflow Integration Plugins', 'com.noahp.stockbrowser');
    const workDir = tempDir();
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.js'), 'old');
    const feed = { version: '1.2.0', zip: 'https://example.com/update.zip', sha256: 'a'.repeat(64) };
    let signal;
    let reportedSize = true;
    const fetchFn = async (url, options = {}) => {
        if (url.endsWith('latest.json')) return { ok: true, json: async () => feed };
        signal = options.signal;
        return reportedSize
            ? { ok: true, headers: { get: () => String(256 * 1024 * 1024 + 1) }, body: { getReader: () => { throw new Error('body read'); } } }
            : { ok: true, headers: { get: () => null }, body: { getReader: () => ({ read: async () => ({ done: false, value: { length: 256 * 1024 * 1024 + 1 } }), cancel: async () => {} }) } };
    };
    const updater = new Updater(tempSettings(), { current: '1.1.0', pluginDir: dir, feed: 'https://example.com/latest.json', workDir, fetchFn });
    await assert.rejects(updater.install(), /compressed size limit/);
    assert.ok(signal instanceof AbortSignal);
    assert.deepEqual(fs.readdirSync(workDir), []);
    reportedSize = false;
    await assert.rejects(updater.install(), /compressed size limit/);
    assert.deepEqual(fs.readdirSync(workDir), []);
    assert.equal(fs.readFileSync(path.join(dir, 'main.js'), 'utf8'), 'old');
});

test('updates: a feed without a checksum or with a bad version is refused; a zip with ../ paths is refused; a failed copy is rolled back', async () => {
    const dir = path.join(tempDir(), 'Workflow Integration Plugins', 'com.noahp.stockbrowser');
    fs.mkdirSync(dir, { recursive: true });
    const mk = feed => new Updater(tempSettings(), { current: '1.1.0', pluginDir: dir, feed: 'https://example.com/latest.json', workDir: tempDir(), fetchFn: async () => ({ ok: true, status: 200, json: async () => feed }) });
    const good = { version: '1.2.0', zip: 'https://example.com/a.zip', sha256: 'a'.repeat(64) };
    await assert.rejects(mk({ ...good, sha256: '' }).check(), /broken/);
    await assert.rejects(mk({ ...good, version: '1.0/../x' }).check(), /broken/);
    assert.equal((await mk(good).check()).available, true);
    const { extractAll } = require('../plugin/core/unzip');
    const zipFile = path.join(tempDir(), 'evil.zip');
    fs.writeFileSync(zipFile, zipOf({ '../evil.js': 'x' }));
    assert.throws(() => extractAll(zipFile, path.join(tempDir(), 'out')), /outside/);

    // Windows PowerShell writes a folder without files of its own as "name\\": a folder, not an empty file.
    fs.writeFileSync(zipFile, zipOf({ 'updates\\media\\': '', 'updates\\media\\v1\\a.png': 'p' }));
    const unpacked = path.join(tempDir(), 'out');
    extractAll(zipFile, unpacked);
    assert.equal(fs.readFileSync(path.join(unpacked, 'updates/media/v1/a.png'), 'utf8'), 'p');

    // A copy that fails halfway puts the old files back.
    fs.writeFileSync(path.join(dir, 'a.js'), 'old-a');
    fs.mkdirSync(path.join(dir, 'b.js')); // a folder where a file must go: the copy of b.js fails
    const zip = zipOf({ 'a.js': 'new-a', 'b.js': 'new-b', 'main.js': 'm', 'manifest.xml': '<x/>' });
    const fetchFn = async url => (url.endsWith('latest.json')
        ? { ok: true, status: 200, json: async () => ({ ...good, sha256: crypto.createHash('sha256').update(zip).digest('hex') }) }
        : { ok: true, status: 200, headers: { get: () => '0' }, body: { getReader: () => { let s = false; return { read: async () => (s ? { done: true } : ((s = true), { done: false, value: new Uint8Array(zip) })) }; } } });
    await assert.rejects(new Updater(tempSettings(), { current: '1.1.0', pluginDir: dir, feed: 'https://example.com/latest.json', workDir: tempDir(), fetchFn }).install(), /put back/);
    assert.equal(fs.readFileSync(path.join(dir, 'a.js'), 'utf8'), 'old-a');
});

test('JSON stores: a file that will not parse is kept as .bad, never overwritten', () => {
    const { readJson } = require('../plugin/core/jsonfile');
    const f = path.join(tempDir(), 's.json');
    assert.deepEqual(readJson(f, { x: 1 }), { x: 1 });
    fs.writeFileSync(f, '{broken');
    assert.deepEqual(readJson(f, { x: 1 }), { x: 1 });
    assert.equal(fs.readFileSync(path.join(path.dirname(f), fs.readdirSync(path.dirname(f)).find(n => n.startsWith('s.json.bad-'))), 'utf8'), '{broken');
});

test('Chunk 128: an http update feed is refused', async () => {
    const u = new Updater(tempSettings(), { current: '1.1.0', pluginDir: tempDir(), feed: 'http://example.com/latest.json', workDir: tempDir(), fetchFn: async () => { throw new Error('should not fetch'); } });
    await assert.rejects(u.check({ force: true }), /https/);
});

test('updates: a second install while one runs shares it instead of downloading again', async () => {
    const dir = path.join(tempDir(), 'Workflow Integration Plugins', 'com.noahp.stockbrowser');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'main.js'), 'old');
    const zip = zipOf({ 'main.js': 'new', 'manifest.xml': '<x/>' });
    const feed = { version: '1.2.0', zip: 'https://example.com/StockBrowser-1.2.0.zip', sha256: crypto.createHash('sha256').update(zip).digest('hex') };
    let downloads = 0;
    const fetchFn = async url => {
        if (url.endsWith('latest.json')) return { ok: true, status: 200, json: async () => feed };
        downloads++;
        return { ok: true, status: 200, headers: { get: () => String(zip.length) }, body: { getReader: () => { let sent = false; return { read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: new Uint8Array(zip) })) }; } } };
    };
    const u = new Updater(tempSettings(), { current: '1.1.0', pluginDir: dir, feed: 'https://example.com/latest.json', workDir: tempDir(), fetchFn });
    const [a, b] = await Promise.all([u.install(), u.install()]);
    assert.deepEqual(a, { updated: true, version: '1.2.0' });
    assert.deepEqual(b, a);
    assert.equal(downloads, 1);
});

test('updates: missing feed points installed and development copies to Releases, configured feed checks normally', async () => {
    const current = '1.2.0';
    const feed = 'https://example.com/latest.json';
    const fetchFn = require('./helpers').fakeFetch({ [feed]: { version: current, zip: 'https://example.com/update.zip', sha256: 'ab'.repeat(32) } });
    const installed = path.join(tempDir(), 'Workflow Integration Plugins', 'StockBrowser');
    fs.mkdirSync(installed, { recursive: true });
    for (const pluginDir of [installed, tempDir()]) {
        const updater = new Updater(tempSettings(), { current, pluginDir, feed: '', fetchFn });
        assert.equal(updater.canInstall(), pluginDir === installed);
        const result = await updater.check({ force: true });
        assert.equal(result.available, false);
        assert.match(result.reason, /update checks.*unavailable/i);
        assert.match(result.reason, /Releases/);
        assert.doesNotMatch(result.reason, /install|development|source folder/i);
    }
    assert.equal(fetchFn.calls.length, 0);
    const configured = new Updater(tempSettings(), { current, pluginDir: installed, feed, fetchFn });
    assert.deepEqual(await configured.check({ force: true }), { available: false, current, version: current });
    assert.equal(fetchFn.count(feed), 1);
});
