const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { Library } = require('../plugin/core/library');
const { tempDir, tempSettings } = require('./helpers');

const add = key => idx => { idx.items[key] = { asset: { key, kind: 'video' }, files: {} }; };

test('a small write keeps the parsed index: no re-read of library.json', () => {
    const lib = new Library(tempSettings());
    lib.mutate(add('a:video:1'));
    const real = fs.readFileSync;
    let reads = 0;
    fs.readFileSync = (p, ...r) => { if (String(p).endsWith('library.json')) reads++; return real(p, ...r); };
    try {
        lib.touch('a:video:1');
        lib.touch('a:video:1');
        lib.flushTouches();
        assert.ok(lib.readIndex().items['a:video:1'].lastUsedAt);
    } finally { fs.readFileSync = real; }
    assert.equal(reads, 0);
});

test('a second running copy writing is still seen by the next mutate', () => {
    const settings = tempSettings();
    const first = new Library(settings);
    const second = new Library(settings);
    first.mutate(add('a:video:1'));
    second.mutate(add('a:video:2'));
    first.touch('a:video:1');
    assert.deepEqual(Object.keys(second.readIndex().items).sort(), ['a:video:1', 'a:video:2']);
});

test('keysVersion changes when entries are added or removed, not on touch', () => {
    const lib = new Library(tempSettings());
    const v0 = lib.keysVersion;
    lib.mutate(add('a:video:1'));
    const v1 = lib.keysVersion;
    assert.notEqual(v1, v0);
    lib.touch('a:video:1');
    assert.equal(lib.keysVersion, v1);
    lib.mutate(idx => { delete idx.items['a:video:1']; });
    assert.notEqual(lib.keysVersion, v1);
});

test('touches within the window are one index write, made on flush', () => {
    const lib = new Library(tempSettings());
    lib.mutate(add('a:video:1')); lib.mutate(add('a:video:2'));
    const real = lib.mutate.bind(lib);
    let writes = 0;
    lib.mutate = (...a) => { writes++; return real(...a); };
    lib.touch('a:video:1'); lib.touch('a:video:2'); lib.touch('a:video:1');
    assert.equal(writes, 0);
    lib.flushTouches();
    assert.equal(writes, 1);
    assert.ok(lib.readIndex().items['a:video:2'].lastUsedAt);
    lib.flushTouches();
    assert.equal(writes, 1);
});

test('setCategory on many keys inside a batch is one index write, and the categories stick', () => {
    const lib = new Library(tempSettings());
    const keys = ['a:audio:1', 'a:audio:2', 'a:audio:3'];
    for (const key of keys) lib.mutate(idx => { idx.items[key] = { asset: { key, kind: 'audio', category: 'music' }, files: {} }; });
    const real = fs.renameSync;
    let writes = 0;
    fs.renameSync = (from, to) => { if (String(to).endsWith('library.json')) writes++; return real(from, to); };
    try { lib.batch(() => { for (const key of keys) lib.setCategory(key, 'sfx'); }); }
    finally { fs.renameSync = real; }
    assert.equal(writes, 1);
    const idx = lib.readIndex();
    for (const key of keys) assert.equal(idx.items[key].asset.category, 'sfx');
});

test('discard: Remove keeps files; Delete trashes files, verified notes and thumbnails', async () => {
    const path = require('path');
    const lib = new Library(tempSettings());
    fs.mkdirSync(lib.root, { recursive: true });
    const put = name => { const f = path.join(lib.root, name); fs.writeFileSync(f, 'x'); return f; };
    const clip = put('a.mp4'), thumb = put('a_thumb.jpg'), kept = put('b.mp4');
    const asset = { key: 'a:video:1', kind: 'video', source: 'pexels', author: 'A' };
    const usage = require('../plugin/core/usage');
    const note = usage.sidecarPath(clip);
    fs.writeFileSync(note, usage.sidecarText(asset, usage.usageText(asset)));
    lib.mutate(idx => {
        idx.items['a:video:1'] = { asset, thumb: 'a_thumb.jpg', files: { hd: { file: 'a.mp4' } } };
        idx.items['a:video:2'] = { asset: { key: 'a:video:2', kind: 'video' }, files: { hd: { file: 'b.mp4' } } };
    });
    const trashed = [];
    const trashItem = async f => { trashed.push(f); fs.rmSync(f); };
    assert.deepEqual(await lib.discard(['a:video:2', 'nope'], { trash: false, trashItem }), { removed: 1, failed: [] });
    assert.ok(fs.existsSync(kept));
    assert.deepEqual(await lib.discard(['a:video:1'], { trash: true, trashItem }), { removed: 1, failed: [] });
    assert.deepEqual(trashed.sort(), [clip, note, thumb].sort());
    assert.deepEqual(Object.keys(lib.readIndex().items), []);
    // A file that cannot be trashed keeps its entry.
    lib.mutate(idx => { idx.items['a:video:3'] = { asset: { key: 'a:video:3' }, files: { hd: { file: 'b.mp4' } } }; });
    const r = await lib.discard(['a:video:3'], { trash: true, trashItem: async () => { throw new Error('in use'); } });
    assert.equal(r.removed, 0);
    assert.equal(r.failed[0].key, 'a:video:3');
    assert.ok(lib.readIndex().items['a:video:3']);
});

test('Delete preserves a picked failure’s shared file and an unpicked item’s shared note', async () => {
    const path = require('node:path');
    const { writeSidecar } = require('../plugin/core/usage');
    const lib = new Library(tempSettings());
    const folder = tempDir();
    const put = name => { const f = path.join(folder, name); fs.writeFileSync(f, 'x'); return f; };
    const video = put('clip.mp4'), alternate = put('clip.webm'), shared = put('copy.mp4'), locked = put('locked.mp4');
    const text = put('locked.txt');
    const asset = { source: 'pexels', author: 'A', kind: 'video' };
    const note = writeSidecar(video, asset);
    lib.mutate(idx => {
        idx.items.video = { asset, files: { hd: { file: video } }, derived: { compat: { file: shared } } };
        idx.items.locked = { asset, files: { hd: { file: locked }, sd: { file: shared } } };
        idx.items.alternate = { asset, files: { hd: { file: alternate } } };
    });
    const trashItem = async f => {
        if (f === locked) throw new Error('locked');
        fs.unlinkSync(f);
    };
    assert.deepEqual(await lib.discard(['video', 'locked'], { trash: true, trashItem }), {
        removed: 1, failed: [{ key: 'locked', error: 'locked' }],
    });
    assert.deepEqual(Object.keys(lib.readIndex().items), ['locked', 'alternate']);
    for (const f of [shared, locked, alternate, note, text]) assert.ok(fs.existsSync(f), f);
    assert.ok(!fs.existsSync(video));

    await lib.discard(['locked', 'alternate'], { trash: true, trashItem: async f => fs.unlinkSync(f) });
    assert.ok(!fs.existsSync(shared));
    assert.ok(!fs.existsSync(note));
    assert.ok(fs.existsSync(text));
});

test('Delete reports a locked shared file separately once all of its items are removed', async () => {
    const path = require('node:path');
    const file = path.join(tempDir(), 'shared.mp4');
    fs.writeFileSync(file, 'media');
    const lib = new Library(tempSettings());
    lib.mutate(idx => {
        for (const key of ['a', 'b']) idx.items[key] = { asset: { key }, files: { hd: { file } } };
    });
    const trashItem = async () => { throw new Error('locked'); };
    assert.deepEqual(await lib.discard(['a', 'b'], { trash: true, trashItem }), {
        removed: 2, failed: [], retainedFiles: [{ file, error: 'locked' }],
    });
    assert.deepEqual(Object.keys(lib.readIndex().items), []);
    assert.ok(fs.existsSync(file));
});

test('a malformed index structure blocks writes and preserves recoverable data', () => {
    const lib = new Library(tempSettings());
    lib.createCollection('saved');
    const original = fs.readFileSync(lib.indexFile, 'utf8');
    for (const items of [null, [], 'invalid', 2]) {
        const damaged = JSON.stringify({ ...JSON.parse(original), items });
        fs.writeFileSync(lib.indexFile, damaged);
        assert.throws(() => lib.createCollection('new'), /Library index could not be read/);
        assert.equal(fs.readFileSync(lib.indexFile, 'utf8'), damaged);
    }
    fs.writeFileSync(lib.indexFile, original);
    lib.createCollection('new');
});

test('same-time index replacements by a second panel preserve both writes', () => {
    const settings = tempSettings();
    const first = new Library(settings);
    const second = new Library(settings);
    first.mutate(add('a:video:1'));
    const stamp = new Date(1700000000000);
    fs.utimesSync(first.indexFile, stamp, stamp);
    first.readIndex();
    second.mutate(idx => { delete idx.items['a:video:1']; add('a:video:2')(idx); });
    fs.utimesSync(first.indexFile, stamp, stamp);
    first.mutate(add('a:video:3'));
    assert.deepEqual(Object.keys(new Library(settings).readIndex().items).sort(), ['a:video:2', 'a:video:3']);
});

for (const why of ['the index cannot be saved', 'another panel saved meanwhile']) test(`a batch of category moves puts every file back when ${why}`, () => {
    const path = require('path');
    const settings = tempSettings(), lib = new Library(settings);
    const keys = ['a:audio:1', 'a:audio:2'];
    for (const [i, key] of keys.entries()) {
        const asset = { key, id: String(i), source: 'a', kind: 'audio', category: 'music', title: key }, file = path.join(lib.saveDir(asset), `${i}.mp3`);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'x'); fs.writeFileSync(file.replace('.mp3', '.txt'), 'note');
        lib.mutate(idx => { idx.items[key] = { asset, files: { original: { file: lib.ref(file), bytes: 1 } } }; });
    }
    const files = () => fs.readdirSync(lib.root, { recursive: true }).filter(f => /\.(mp3|txt)$/.test(f)).sort();
    const before = files(), real = fs.renameSync;
    let movedFirst = false;
    if (why.startsWith('the index')) fs.renameSync = (from, to) => { if (String(to).endsWith('library.json')) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); return real(from, to); };
    try {
        assert.throws(() => lib.batch(() => {
            for (const key of keys) lib.setCategory(key, 'sfx');
            movedFirst = files().join() !== before.join();
            if (why.startsWith('another')) new Library(settings).mutate(add('b:video:9'));
        }), why.startsWith('the index') ? /disk full/ : /another open panel/);
    } finally { fs.renameSync = real; }
    assert.ok(movedFirst, 'the files had moved');
    assert.deepEqual(files(), before);
    const idx = lib.readIndex();
    for (const key of keys) { assert.equal(idx.items[key].asset.category, 'music'); assert.equal(lib.presentFiles(idx.items[key]).length, 1); }
    assert.equal(!!idx.items['b:video:9'], why.startsWith('another'));
});
