const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { scanHealth, findMovedMany } = require('../plugin/core/libraryhealth');
const { Library } = require('../plugin/core/library');
const { ResolveBridge } = require('../plugin/core/resolve');
const { fakeResolve } = require('./fake_resolve');
const { tempDir, tempSettings } = require('./helpers');

const item = file => ({ files: { '720p': { file, bytes: 3 } } });

test('scanHealth reports a missing file and an offline root, nothing for a present file', () => {
    const dir = tempDir();
    const gone = path.join(dir, 'gone-drive');
    fs.writeFileSync(path.join(dir, 'here.mp4'), 'abc');
    const items = {
        a: { ...item('here.mp4'), asset: { title: 'Here' } },
        b: { ...item('lost.mp4'), asset: { title: 'Lost' } },
        c: { ...item(path.join(gone, 'x', 'c.mp4')), asset: { title: 'C' } },
    };
    const exists = f => fs.existsSync(path.isAbsolute(f) ? f : path.join(dir, f)) && fs.statSync(path.isAbsolute(f) ? f : path.join(dir, f)).size > 0;
    const r = scanHealth({ items, roots: [gone, dir], exists, poolPaths: [] });
    assert.deepStrictEqual(r.missing.map(m => m.key), ['b']);
    assert.deepStrictEqual(r.offline, [{ root: gone, keys: ['c'], entries: [{ key: 'c', title: 'C', file: items.c.files['720p'].file }] }]);
});

test('findMovedMany finds a moved file by name and size', () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a', 'b', 'clip.mp4'), 'abc');
    fs.writeFileSync(path.join(dir, 'a', 'clip.mp4'), 'abcdef'); // same name, other size
    assert.strictEqual(findMovedMany(dir, [{ name: 'clip.mp4', size: 3 }]).get('clip.mp4|3'), path.join(dir, 'a', 'b', 'clip.mp4'));
    assert.strictEqual(findMovedMany(dir, [{ name: 'nope.mp4', size: 3 }]).get('nope.mp4|3'), undefined);
});

test('removeEntry drops the entry and keeps the file', () => {
    const lib = new Library(tempSettings());
    lib.mutate(idx => { idx.items.k = item('sentinel.mp4'); });
    fs.writeFileSync(lib.abs('sentinel.mp4'), 'abc');
    lib.removeEntry('k');
    assert.strictEqual(lib.readIndex().items.k, undefined);
    assert.ok(fs.existsSync(lib.abs('sentinel.mp4')));
});

test('scanHealth lists Media Pool clips whose file is gone', async () => {
    const dir = tempDir();
    const real = path.join(dir, 'real.mp4');
    fs.writeFileSync(real, 'abc');
    const fake = fakeResolve({ clips: [real, path.join(dir, 'moved.mp4')] });
    const bridge = new ResolveBridge(fake.wi, 'id');
    const pool = await bridge.poolFiles();
    const r = scanHealth({ items: {}, roots: [], exists: () => true, poolPaths: pool.map(p => p.path) });
    assert.deepStrictEqual(r.poolBroken.map(p => p.name), ['moved.mp4']);
});

const countMutates = lib => { const o = lib.mutate.bind(lib); lib.calls = 0; lib.mutate = fn => { lib.calls++; return o(fn); }; };

test('removeEntries drops many entries with one index write', () => {
    const lib = new Library(tempSettings());
    lib.mutate(idx => { idx.items.a = item('a.mp4'); idx.items.b = item('b.mp4'); idx.items.c = item('c.mp4'); });
    countMutates(lib);
    lib.removeEntries(['a', 'b']);
    assert.strictEqual(lib.calls, 1);
    assert.deepStrictEqual(Object.keys(lib.readIndex().items), ['c']);
});

test('relinkEntries points each entry at its new file with one index write', () => {
    const lib = new Library(tempSettings());
    lib.mutate(idx => { idx.items.a = item('a.mp4'); idx.items.b = item('b.mp4'); });
    const fa = lib.abs('moved-a.mp4'), fb = lib.abs('moved-b.mp4');
    countMutates(lib);
    lib.relinkEntries({ a: { 'a.mp4': fa }, b: { 'b.mp4': fb } });
    assert.strictEqual(lib.calls, 1);
    const items = lib.readIndex().items;
    assert.strictEqual(lib.abs(items.a.files['720p'].file), fa);
    assert.strictEqual(lib.abs(items.b.files['720p'].file), fb);
});

test('findMovedMany finds several files in one walk', () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'x'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'y'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'x', 'one.mp4'), 'abc');
    fs.writeFileSync(path.join(dir, 'y', 'two.mp4'), 'abcd');
    fs.writeFileSync(path.join(dir, 'y', 'one.mp4'), 'abcdef'); // decoy
    const real = fs.readdirSync; let walks = 0;
    fs.readdirSync = (...a) => { walks++; return real(...a); };
    let found;
    try { found = findMovedMany(dir, [{ name: 'one.mp4', size: 3 }, { name: 'two.mp4', size: 4 }, { name: 'none.mp4', size: 1 }]); }
    finally { fs.readdirSync = real; }
    assert.strictEqual(found.get('one.mp4|3'), path.join(dir, 'x', 'one.mp4'));
    assert.strictEqual(found.get('two.mp4|4'), path.join(dir, 'y', 'two.mp4'));
    assert.strictEqual(found.has('none.mp4|1'), false);
    assert.strictEqual(walks, 3); // root, x, y
});

test('316: unavailable project and incomplete Pool traversal differ from an empty Pool', async () => {
    const bridge = new ResolveBridge(fakeResolve({ clips: [] }).wi, 'id');
    assert.deepEqual(await bridge.poolFiles(), []);
    bridge.project = async () => null;
    await assert.rejects(bridge.poolFiles(), /project/i);
    const root = { GetClipList: async () => null, GetSubFolderList: async () => [] };
    await assert.rejects(bridge.poolFiles({ GetMediaPool: () => ({ GetRootFolder: () => root }) }));
});

test('316: health removal rechecks the preview, root state and recovered files', async () => {
    const settings = tempSettings(), library = new Library(settings);
    const root = path.join(tempDir(), 'offline');
    settings.update({ linkedPaths: [root] });
    const file = path.join(root, 'clip.mp4');
    library.mutate(idx => { idx.items.a = item(file); idx.items.b = item('gone.mp4'); });
    const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    const start = main.indexOf("ipcMain.handle('stock:healthFix'");
    let fix;
    require('node:vm').runInNewContext(main.slice(start, main.indexOf('\n    }));', start) + 9), {
        settings, library, scanHealth, fs, ipcMain: { handle: (_, fn) => { fix = fn; } }, wrap: fn => fn,
    });
    const choice = { action: 'remove', keys: ['a'], preview: [{ key: 'a', file }] };
    await assert.rejects(fix(choice), /changed/);
    await assert.rejects(fix({ ...choice, offlineRoot: root, preview: [] }), /changed/);
    fs.mkdirSync(root);
    await assert.rejects(fix({ ...choice, offlineRoot: root }), /changed/);
    assert.equal(library.exists(file), false); // prime the negative presence cache
    fs.writeFileSync(file, 'abc');
    await assert.rejects(fix(choice), /changed/);
    assert.ok(library.readIndex().items.a);
    await fix({ action: 'remove', keys: ['b'], preview: [{ key: 'b', file: 'gone.mp4' }] });
    assert.equal(library.readIndex().items.b, undefined);
    assert.equal(fs.readFileSync(file, 'utf8'), 'abc');
    const other = path.join(tempDir(), 'offline');
    settings.update({ linkedPaths: [other] });
    const lost = path.join(other, 'lost.mp4');
    library.mutate(idx => { idx.items.c = item(lost); });
    await fix({ action: 'remove', keys: ['c'], offlineRoot: other, preview: [{ key: 'c', file: lost }] });
    assert.deepEqual(Object.keys(library.readIndex().items), ['a']);
});

test('relinkEntries gives each quality its own found file and leaves the others alone', () => {
    const lib = new Library(tempSettings());
    lib.mutate(idx => { idx.items.a = { files: { '720p': { file: 'a-720.mp4', bytes: 3 }, '1080p': { file: 'a-1080.mp4', bytes: 9 }, '4k': { file: 'a-4k.mp4', bytes: 20 } } }; });
    lib.relinkEntries({ a: { 'a-720.mp4': lib.abs('new/a-720.mp4'), 'a-1080.mp4': lib.abs('new/a-1080.mp4') } });
    const { files } = lib.readIndex().items.a;
    assert.deepStrictEqual(Object.values(files).map(f => lib.abs(f.file)), ['new/a-720.mp4', 'new/a-1080.mp4', 'a-4k.mp4'].map(f => lib.abs(f)));
});
