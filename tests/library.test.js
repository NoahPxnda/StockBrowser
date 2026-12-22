const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { Writable } = require('stream');
const { Library } = require('../plugin/core/library');
const { tempSettings, fakeFetch, tempDir, indexFileOf } = require('./helpers');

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

test('a gzip-encoded download is not reported as cut off', async () => {
    const plain = fakeFetch(routes());
    const fetchFn = async (url, opts) => {
        const res = await plain(url, opts);
        if (url !== FILE_1080) return res;
        const get = res.headers.get;
        res.headers = { get: h => (h.toLowerCase() === 'content-encoding' ? 'gzip' : h.toLowerCase() === 'content-length' ? '5' : get(h)) };
        return res;
    };
    const r = await new Library(tempSettings(), fetchFn).ensure(skyAsset());
    assert.equal(fs.readFileSync(r.path, 'utf8'), '1080-bytes-here');
});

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
    const settingsFile = path.join(tempDir(), 'settings.json');
    const modulePath = require.resolve('../plugin/core/library');
    const script = `const { Library } = require(process.argv[1]); const lib = new Library({ get: () => process.argv[2], file: process.argv[4] }); for (let i = 0; i < 30; i++) lib.mutate(idx => { idx.items[process.argv[3] + i] = { files: {} }; });`;
    const run = id => new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['-e', script, modulePath, root, id, settingsFile]);
        let error = '';
        child.stderr.on('data', chunk => { error += chunk; });
        child.on('error', reject);
        child.on('close', code => code === 0 ? resolve() : reject(new Error(error)));
    });
    await Promise.all([run('a'), run('b')]);
    assert.equal(Object.keys(new Library({ get: () => root, file: settingsFile }).readIndex().items).length, 60);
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
    const from = settings.get('libraryDir');
    settings.update({ libraryDir: moved });
    assert.equal(require('../plugin/core/appdirs').adoptMovedLibrary(settings, from, moved), true, 'the index follows the folder');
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

test('empty successful response leaves no file or index entry and can be retried', async () => {
    const settings = tempSettings();
    let empty = true;
    const fetchFn = fakeFetch({ [FILE_1080]: () => empty ? Buffer.alloc(0) : Buffer.from('video') });
    const lib = new Library(settings, fetchFn);
    const item = { ...skyAsset(), thumb: '' };
    await assert.rejects(lib.ensure(item), /empty/);
    assert.deepEqual(lib.status([item.key]), {});
    const dir = path.join(settings.get('libraryDir'), 'Videos', 'pexels');
    assert.deepEqual(fs.readdirSync(dir), []);
    empty = false;
    const result = await lib.ensure(item);
    assert.equal(fs.readFileSync(result.path, 'utf8'), 'video');
    assert.equal(fetchFn.count(FILE_1080), 2);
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

test('category move puts files back when the index cannot be saved', () => {
    const lib = new Library(tempSettings());
    const asset = { key: 'freesound:audio:back', source: 'freesound', kind: 'audio', category: 'sfx' };
    const oldDir = path.join(lib.saveDir(asset), asset.source);
    fs.mkdirSync(oldDir, { recursive: true });
    const file = path.join(oldDir, 'clip.mp3');
    fs.writeFileSync(file, 'clip');
    fs.writeFileSync(path.join(oldDir, 'clip.txt'), 'credit');
    lib.mutate(idx => { idx.items[asset.key] = { asset, files: { mp3: { file: lib.ref(file) } } }; });
    lib.mutate = () => { throw new Error('Library is busy. Try again.'); };
    assert.throws(() => lib.setCategory(asset.key, 'music'), /busy/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'clip');
    assert.equal(fs.readFileSync(path.join(oldDir, 'clip.txt'), 'utf8'), 'credit');
    assert.ok(!fs.existsSync(path.join(lib.saveDir({ ...asset, category: 'music' }), asset.source, 'clip.mp3')));
});

test('category move checks media and credit collisions before moving, then retries', () => {
    for (const conflict of ['file', 'sidecar']) {
        const settings = tempSettings();
        const lib = new Library(settings);
        const asset = { key: 'freesound:audio:collision', source: 'freesound', kind: 'audio', category: 'sfx' };
        const oldDir = path.join(lib.saveDir(asset), asset.source);
        const newDir = path.join(lib.saveDir({ ...asset, category: 'music' }), asset.source);
        fs.mkdirSync(oldDir, { recursive: true });
        fs.mkdirSync(newDir, { recursive: true });
        const first = path.join(oldDir, 'first.mp3');
        const second = path.join(oldDir, 'second.wav');
        fs.writeFileSync(first, 'first');
        fs.writeFileSync(second, 'second');
        fs.writeFileSync(path.join(oldDir, 'second.txt'), 'credit');
        const occupied = path.join(newDir, conflict === 'file' ? 'second.wav' : 'second.txt');
        fs.writeFileSync(occupied, 'someone else');
        lib.mutate(idx => { idx.items[asset.key] = { asset, files: { mp3: { file: lib.ref(first) }, wav: { file: lib.ref(second) } } }; });
        assert.throws(() => lib.setCategory(asset.key, 'music'), /target already exists/);
        assert.equal(lib.readIndex().items[asset.key].asset.category, 'sfx');
        assert.equal(fs.readFileSync(occupied, 'utf8'), 'someone else');
        assert.ok(fs.existsSync(first) && fs.existsSync(second));
        assert.ok(!fs.existsSync(path.join(newDir, 'first.mp3')));
        fs.rmSync(occupied);
        const result = lib.setCategory(asset.key, 'music');
        assert.equal(result.moved, true);
        assert.equal(lib.readIndex().items[asset.key].asset.category, 'music');
        assert.equal(fs.readFileSync(path.join(newDir, 'second.txt'), 'utf8'), 'credit');
    }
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

test('thumbnail cache name cannot escape through a site ID', async () => {
    const settings = tempSettings();
    const item = { ...skyAsset(), id: '../../outside', key: 'pexels:video:../../outside' };
    const lib = new Library(settings, fakeFetch(routes()));
    await lib.ensure(item);
    const thumb = lib.thumbPath(item.key);
    assert.ok(thumb);
    assert.equal(path.dirname(thumb), lib.thumbsDir);
    assert.ok(path.isAbsolute(lib.readIndex().items[item.key].thumb), 'index points at the cache with a full path');
    assert.match(path.basename(thumb), /^[0-9a-f]{64}\.jpg$/);
    assert.equal(fs.readFileSync(thumb, 'utf8'), 'jpg');
    assert.equal(lib.list({ kind: 'video' })[0].key, item.key);
});

test('YouTube av-1080p ranks above audio-mp3 so the video plays, not the audio', () => {
    const settings = tempSettings();
    const lib = new Library(settings);
    const key = 'youtube:video:abc';
    const dir = path.join(settings.get('libraryDir'), 'Videos', 'youtube');
    fs.mkdirSync(dir, { recursive: true });
    const mp3 = path.join(dir, 'clip_abc_audio-mp3.mp3');
    const mp4 = path.join(dir, 'clip_abc_av-1080p.mp4');
    fs.writeFileSync(mp3, 'audio');
    fs.writeFileSync(mp4, 'video');
    // Audio listed first: a broken ranking would hand back the MP3.
    lib.mutate(idx => {
        idx.items[key] = {
            asset: { key, source: 'youtube', id: 'abc', kind: 'video', title: 'clip' },
            files: {
                'audio-mp3': { file: lib.ref(mp3) },
                'av-1080p': { file: lib.ref(mp4) },
            },
        };
    });
    const s = lib.status([key])[key];
    assert.equal(s.quality, 'av-1080p');
    assert.ok(s.usePath.endsWith('.mp4'), `player should get the video, got ${s.usePath}`);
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

test('index write retries when the replace is briefly denied', () => {
    const lib = new Library(tempSettings());
    const real = fs.renameSync; let first = true;
    fs.renameSync = (...a) => { if (first) { first = false; throw Object.assign(new Error('busy'), { code: 'EPERM' }); } return real(...a); };
    try { lib.mutate(idx => { idx.items.k = { files: {} }; }); }
    finally { fs.renameSync = real; }
    assert.ok(lib.readIndex().items.k);
});

test('a saved Pixabay photo loses the wrong illustration label; real illustrations keep it', () => {
    const settings = tempSettings();
    const entry = (id, tags) => ({ asset: { key: `pixabay:image:${id}`, source: 'pixabay', id, kind: 'image', title: 't', tags, illustration: true }, files: {} });
    const photo = entry('1', 'sky, 2024, 3'), drawing = entry('2', 'sky, vector');
    fs.writeFileSync(indexFileOf(settings), JSON.stringify({
        version: 1,
        items: { [photo.asset.key]: photo, [drawing.asset.key]: drawing },
        collections: [{ id: 'c', name: 'C', items: [{ key: photo.asset.key, asset: { ...photo.asset } }] }],
    }));
    const idx = new Library(settings).readIndex();
    for (const a of [idx.items['pixabay:image:1'].asset, idx.collections[0].items[0].asset]) {
        assert.equal(a.tags, 'sky, 2024');
        assert.equal(a.illustration, undefined);
    }
    assert.deepEqual(idx.items['pixabay:image:2'].asset, drawing.asset);
});
