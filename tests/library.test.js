const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Writable } = require('stream');
const { Library } = require('../plugin/core/library');
const { tempSettings, fakeFetch, tempDir } = require('./helpers');

const FILE_720 = 'https://cdn.example/sky_720.mp4';
const FILE_1080 = 'https://cdn.example/sky_1080.mp4';
const THUMB = 'https://cdn.example/sky.jpg';

function skyAsset() {
    return {
        key: 'pexels:video:42', source: 'pexels', id: '42', kind: 'video', title: 'blue sky clouds',
        tags: 'sky, clouds', author: 'Ana', thumb: THUMB, duration: 12, license: 'Pexels License', credit: false,
        pageUrl: 'https://www.pexels.com/video/42/',
        variants: [
            { quality: '720p', width: 1280, height: 720, url: FILE_720, ext: 'mp4' },
            { quality: '1080p', width: 1920, height: 1080, url: FILE_1080, ext: 'mp4' },
        ],
    };
}

function routes() {
    return { [FILE_720]: Buffer.from('720-bytes'), [FILE_1080]: Buffer.from('1080-bytes-here'), [THUMB]: Buffer.from('jpg') };
}

test('downloads once, then reuses the file', async () => {
    const settings = tempSettings();
    const fetchFn = fakeFetch(routes());
    const lib = new Library(settings, fetchFn);

    const first = await lib.ensure(skyAsset());
    assert.equal(first.reused, false);
    assert.equal(first.quality, '1080p');
    assert.equal(fs.readFileSync(first.path, 'utf8'), '1080-bytes-here');

    const second = await lib.ensure(skyAsset());
    assert.equal(second.reused, true);
    assert.equal(second.path, first.path);
    assert.equal(fetchFn.count(FILE_1080), 1);
});

test('another project / another session sees the same library', async () => {
    const settings = tempSettings();
    const fetchA = fakeFetch(routes());
    await new Library(settings, fetchA).ensure(skyAsset());

    // A new Library object reading the same folder, like Resolve reopening the panel in a different project.
    const fetchB = fakeFetch(routes());
    const r = await new Library(settings, fetchB).ensure(skyAsset());
    assert.equal(r.reused, true);
    assert.equal(fetchB.calls.length, 0, 'nothing fetched the second time');
});

test('double click shares one download', async () => {
    const settings = tempSettings();
    const fetchFn = fakeFetch(routes());
    const lib = new Library(settings, fetchFn);
    const [a, b] = await Promise.all([lib.ensure(skyAsset()), lib.ensure(skyAsset())]);
    assert.equal(a.path, b.path);
    assert.equal(fetchFn.count(FILE_1080), 1);
});

test('two processes keep every library index write', async () => {
    const root = path.join(tempDir(), 'lib');
    const modulePath = require.resolve('../plugin/core/library');
    const script = `const { Library } = require(process.argv[1]); const lib = new Library({ get: () => process.argv[2] }); for (let i = 0; i < 30; i++) lib.mutate(idx => { idx.items[process.argv[3] + i] = { files: {} }; });`;
    const run = id => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['-e', script, modulePath, root, id]);
        let error = '';
        child.stderr.on('data', chunk => { error += chunk; });
        child.on('error', reject);
        child.on('close', code => code === 0 ? resolve() : reject(new Error(error)));
    });
    await Promise.all([run('a'), run('b')]);
    assert.equal(Object.keys(new Library({ get: () => root }).readIndex().items).length, 60);
});

test('file deleted from disk -> downloads again', async () => {
    const settings = tempSettings();
    const fetchFn = fakeFetch(routes());
    const lib = new Library(settings, fetchFn);
    const first = await lib.ensure(skyAsset());
    fs.rmSync(first.path);
    assert.deepEqual(lib.status([skyAsset().key]), {});
    const again = await lib.ensure(skyAsset());
    assert.equal(again.reused, false);
    assert.equal(fetchFn.count(FILE_1080), 2);
});

test('reuseAnyQuality: having 720p stops a 1080p download', async () => {
    const settings = tempSettings({ videoQuality: '720p' });
    const fetchFn = fakeFetch(routes());
    const lib = new Library(settings, fetchFn);
    await lib.ensure(skyAsset());
    settings.update({ videoQuality: '1080p' });
    const r = await lib.ensure(skyAsset());
    assert.equal(r.reused, true);
    assert.equal(r.quality, '720p');
    assert.equal(fetchFn.count(FILE_1080), 0);

    settings.update({ reuseAnyQuality: false });
    const r2 = await lib.ensure(skyAsset());
    assert.equal(r2.reused, false);
    assert.equal(r2.quality, '1080p');
    // Both qualities are now kept, best first.
    assert.equal(lib.status([skyAsset().key])[skyAsset().key].quality, '1080p');
});

test('library folder can be moved', async () => {
    const settings = tempSettings();
    const lib = new Library(settings, fakeFetch(routes()));
    await lib.ensure(skyAsset());
    const moved = path.join(tempDir(), 'moved-lib');
    fs.cpSync(settings.get('libraryDir'), moved, { recursive: true });
    settings.update({ libraryDir: moved });
    const fetchFn = fakeFetch(routes());
    const r = await new Library(settings, fetchFn).ensure(skyAsset());
    assert.equal(r.reused, true);
    assert.ok(r.path.startsWith(moved));
    assert.equal(fetchFn.calls.length, 0);
});

test('failed download leaves nothing behind', async () => {
    const settings = tempSettings();
    const lib = new Library(settings, fakeFetch({}));
    await assert.rejects(lib.ensure(skyAsset()), /HTTP 404/);
    assert.deepEqual(lib.status([skyAsset().key]), {});
    assert.equal(lib.inflight.size, 0);
});

test('disk write error rejects a download', async () => {
    const settings = tempSettings();
    const original = fs.createWriteStream;
    fs.createWriteStream = () => new Writable({ write(chunk, encoding, done) { done(new Error('disk full')); } });
    try {
        const lib = new Library(settings, fakeFetch(routes()));
        await assert.rejects(lib.ensure({ ...skyAsset(), thumb: '' }), /disk full/);
        assert.deepEqual(lib.status([skyAsset().key]), {});
    } finally { fs.createWriteStream = original; }
});

test('failed category move leaves completed files indexed and can be retried', () => {
    const settings = tempSettings();
    const lib = new Library(settings);
    const asset = { key: 'freesound:audio:move', source: 'freesound', kind: 'audio', category: 'sfx' };
    const oldDir = path.join(lib.saveDir(asset), asset.source);
    fs.mkdirSync(oldDir, { recursive: true });
    const first = path.join(oldDir, 'first.mp3');
    const second = path.join(oldDir, 'second.wav');
    fs.writeFileSync(first, 'first');
    fs.writeFileSync(second, 'second');
    lib.mutate(idx => { idx.items[asset.key] = { asset, files: { mp3: { file: lib.ref(first) }, wav: { file: lib.ref(second) } } }; });
    const rename = fs.renameSync;
    fs.renameSync = (from, to) => { if (from === second) throw new Error('move failed'); return rename(from, to); };
    try { assert.throws(() => lib.setCategory(asset.key, 'music'), /move failed/); }
    finally { fs.renameSync = rename; }
    assert.equal(lib.readIndex().items[asset.key].asset.category, 'sfx');
    assert.equal(lib.presentFiles(lib.readIndex().items[asset.key]).length, 2);
    lib.setCategory(asset.key, 'music');
    assert.equal(lib.presentFiles(lib.readIndex().items[asset.key]).length, 2);
    assert.equal(lib.readIndex().items[asset.key].asset.category, 'music');
});

test('library list, thumbnails and credits', async () => {
    const settings = tempSettings();
    const lib = new Library(settings, fakeFetch({ ...routes(), 'https://fs.example/boom.mp3': Buffer.from('mp3') }));
    await lib.ensure(skyAsset());
    await lib.ensure({
        key: 'freesound:audio:7', source: 'freesound', id: '7', kind: 'audio', title: 'Boom', tags: 'explosion', author: 'bob',
        license: 'CC BY', credit: true, pageUrl: 'https://freesound.org/s/7/', duration: 2,
        variants: [{ quality: 'hq-mp3', url: 'https://fs.example/boom.mp3', ext: 'mp3' }],
    });
    assert.equal(lib.list({ kind: 'video' }).length, 1);
    assert.equal(lib.list({ kind: 'audio', query: 'explo' }).length, 1);
    assert.equal(lib.list({ kind: 'audio', query: 'sky' }).length, 0);
    assert.ok(lib.list({ kind: 'video' })[0].localThumb);
    assert.ok(lib.thumbPath('pexels:video:42'));
    const credits = lib.credits();
    assert.match(credits, /"Boom" by bob/);
    assert.doesNotMatch(credits, /blue sky/, 'Pexels needs no credit');
});

test('Freesound original needs a login, otherwise the MP3 is used', async () => {
    const settings = tempSettings({ soundQuality: 'original' });
    const lib = new Library(settings, fakeFetch({}));
    const asset = {
        key: 'freesound:audio:9', kind: 'audio',
        variants: [{ quality: 'hq-mp3', url: 'a' }, { quality: 'original', url: 'b', auth: 'freesound-oauth' }],
    };
    assert.equal(lib.chooseVariant(asset).quality, 'hq-mp3');
    assert.equal(lib.chooseVariant(asset, { hasFreesoundLogin: true }).quality, 'original');
});
