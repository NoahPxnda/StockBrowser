// Previews fetched ahead into a disk cache, cleaned after a day; YouTube links looked up in batches.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { PreviewCache, DAY_MS } = require('../plugin/core/previewcache');
const { YtDlp } = require('../plugin/core/ytdlp');
const { tempDir, fakeFetch } = require('./helpers');

test('preview cache: fetched once, shared while running, too-big files skipped', async () => {
    const dir = tempDir();
    const fetchFn = fakeFetch({ 'https://x/a.mp3': Buffer.from('aaaa'), 'https://x/big.mp3': Buffer.alloc(64) });
    const c = new PreviewCache(dir, { fetchFn, maxFileBytes: 32 });
    const [f1, f2] = await Promise.all([c.file('k|preview', 'https://x/a.mp3'), c.file('k|preview', 'https://x/a.mp3')]);
    assert.equal(f1, f2);
    assert.equal(String(await c.bytes('k|preview', 'https://x/a.mp3')), 'aaaa');
    assert.equal(fetchFn.calls.length, 1);
    // Same preview, new link (YouTube links change): still the cached file.
    assert.equal(await c.file('k|preview', 'https://x/other-link.mp3'), f1);
    assert.equal(await c.bytes('b|preview', 'https://x/big.mp3'), null);
    assert.equal(await c.file('n|preview', 'http://not-https/a.mp3'), null);
    assert.deepEqual(fs.readdirSync(dir).filter(n => n.endsWith('.part')), []);
});

test('preview cache: a day later the files go, and the oldest go first over the size cap', async () => {
    const dir = tempDir();
    const fetchFn = fakeFetch({ 'https://x/1': Buffer.alloc(10), 'https://x/2': Buffer.alloc(10), 'https://x/3': Buffer.alloc(10) });
    const c = new PreviewCache(dir, { fetchFn, maxBytes: 25 });
    const f1 = await c.file('1', 'https://x/1');
    const f2 = await c.file('2', 'https://x/2');
    const f3 = await c.file('3', 'https://x/3');
    const t = Date.now() / 1000;
    fs.utimesSync(f1, t - 3600, t - 3600);
    fs.utimesSync(f2, t - 60, t - 60);
    assert.equal(c.sweep(), 1); // 30 bytes > 25: the oldest (1) goes
    assert.deepEqual([f1, f2, f3].map(f => fs.existsSync(f)), [false, true, true]);
    assert.equal(c.sweep(Date.now() + DAY_MS + 1000), 2);
    assert.equal(fs.readdirSync(dir).length, 0);
    // An old file is fetched again instead of used.
    const again = await c.file('3', 'https://x/3');
    assert.ok(fs.existsSync(again));
    assert.equal(fetchFn.calls.length, 4);
    fs.rmSync(path.dirname(again), { recursive: true, force: true });
});

test('preview cache: clear() removes every preview and leftover part file but keeps other files', async () => {
    const dir = tempDir();
    const c = new PreviewCache(dir, { fetchFn: fakeFetch({ 'https://x/1': Buffer.alloc(10) }) });
    const f = await c.file('1', 'https://x/1');
    fs.writeFileSync(`${f}.1.part`, 'half');
    fs.writeFileSync(path.join(dir, 'links.json'), '{}');
    assert.equal(c.clear(), 2);
    assert.deepEqual(fs.readdirSync(dir), ['links.json']);
});

test('YouTube links asked together are looked up in one yt-dlp run, and remembered on disk', async () => {
    const file = path.join(tempDir(), 'links.json');
    const y = new YtDlp({ get: () => null });
    y.useStreamFile(file);
    const runs = [];
    y.lookUpStreams = async (kind, list) => {
        runs.push([kind, list.map(x => x.link)]);
        for (const x of list) {
            if (x.link.endsWith('bad')) x.reject(new Error('No audio found for this one.'));
            else x.resolve({ url: `https://media/${x.link.slice(-3)}?expire=${Math.floor(Date.now() / 1000) + 3600}`, expires: Date.now() + 3600e3 });
        }
    };
    const r = await Promise.allSettled(['aaa', 'bbb', 'bad'].map(id => y.streamUrl(id)));
    assert.deepEqual(r.map(x => x.status), ['fulfilled', 'fulfilled', 'rejected']);
    assert.equal(runs.length, 1);
    assert.equal(runs[0][1].length, 3);
    await y.streamUrl('aaa'); // known: no new run
    await y.streamUrl('aaa', 'video'); // the video link is a separate lookup
    assert.deepEqual(runs.map(x => x[0]), ['audio', 'video']);
    await new Promise(res => setTimeout(res, 600)); // saved after a moment
    const again = new YtDlp({ get: () => null });
    again.useStreamFile(file);
    again.lookUpStreams = async () => { throw new Error('should not run'); };
    assert.match((await again.streamUrl('bbb')).url, /bbb/);
});

test('YouTube links: a hover skips the queue, a new search drops lookups not started, failures are asked again', async () => {
    const y = new YtDlp({ get: () => null });
    const runs = [];
    let release;
    const gate = new Promise(r => { release = r; });
    y.lookUpStreams = async (kind, list) => {
        runs.push(list.map(x => x.link.slice(-3)));
        if (runs.length <= 3) await gate; // the first three runs keep every slot busy
        for (const x of list) x.resolve({ url: `https://media/${x.link.slice(-3)}`, expires: Date.now() + 3600e3 });
    };
    const ahead = Array.from({ length: 15 }, (_, i) => `v${String(i).padStart(2, '0')}`).map(id => y.streamUrl(id));
    await new Promise(r => setTimeout(r, 60));
    assert.equal(runs.length, 3); // 9 asked, 6 waiting
    const hovered = y.streamUrl('v14', 'audio', { urgent: true }); // waiting near the end: hurried
    const fresh = y.streamUrl('new', 'audio', { urgent: true });
    y.dropQueuedStreams();
    release();
    assert.match((await hovered).url, /v14/);
    assert.match((await fresh).url, /new/);
    assert.deepEqual(runs.slice(3), [['v14'], ['new']]); // hovers run alone
    const settled = await Promise.allSettled(ahead);
    assert.equal(settled.filter(s => s.status === 'rejected').length, 5); // v09..v13 dropped
    assert.equal(runs.length, 5);
    // A dropped one is looked up again when asked again.
    assert.match((await y.streamUrl('v10')).url, /v10/);
});

test('YouTube links: each link is handed back as yt-dlp prints it', async () => {
    const y = new YtDlp({ get: () => null });
    y.find = async () => 'yt-dlp';
    let release;
    const gate = new Promise(r => { release = r; });
    y.run = async (bin, args, opts) => {
        opts.onLine('https://yt/1\thttps://media/1');
        await gate;
        return ['https://yt/1\thttps://media/1\nhttps://yt/2\thttps://media/2\n', ''];
    };
    const first = y.streamUrl('https://yt/1');
    const second = y.streamUrl('https://yt/2');
    assert.match((await first).url, /media\/1/); // while run is still pending
    let secondDone = false;
    second.then(() => { secondDone = true; });
    await new Promise(r => setTimeout(r, 30));
    assert.equal(secondDone, false);
    release();
    assert.match((await second).url, /media\/2/);
});

test('preview cache: a download that stops sending gives up after stallMs', async () => {
    const dir = tempDir();
    const fetchFn = async (url, { signal }) => new Response(new ReadableStream({
        start(c) {
            c.enqueue(new Uint8Array([1, 2, 3]));
            signal.addEventListener('abort', () => c.error(new Error('aborted')));
        },
    }));
    const cache = new PreviewCache(dir, { fetchFn, stallMs: 50 });
    const t = Date.now();
    assert.equal(await cache.file('x', 'https://x/stuck'), null);
    assert.ok(Date.now() - t < 1000);
    assert.deepEqual(fs.readdirSync(dir).filter(n => n.endsWith('.part')), []);
});

test('preview cache: a download that grows past the cap or breaks off leaves no file', async () => {
    const dir = tempDir();
    const fetchFn = async url => {
        let n = 0;
        return new Response(new ReadableStream({
            pull(c) {
                if (n++ < 3) return c.enqueue(new Uint8Array(16));
                if (url.endsWith('broken')) c.error(new Error('connection lost')); else c.close();
            },
        }));
    };
    const cache = new PreviewCache(dir, { fetchFn, maxFileBytes: 40 });
    assert.equal(await cache.file('big', 'https://x/big'), null);
    cache.maxFileBytes = 100;
    assert.equal(await cache.file('cut', 'https://x/broken'), null);
    assert.deepEqual(fs.readdirSync(dir), []);
    assert.equal(fs.statSync(await cache.file('ok', 'https://x/ok')).size, 48);
});
