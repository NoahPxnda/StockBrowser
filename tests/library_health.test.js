const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { scanHealth, findMoved } = require('../plugin/core/libraryhealth');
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
    assert.deepStrictEqual(r.offline, [{ root: gone, keys: ['c'] }]);
});

test('findMoved finds a moved file by name and size', () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'a', 'b', 'clip.mp4'), 'abc');
    fs.writeFileSync(path.join(dir, 'a', 'clip.mp4'), 'abcdef'); // same name, other size
    assert.strictEqual(findMoved(dir, 'clip.mp4', 3), path.join(dir, 'a', 'b', 'clip.mp4'));
    assert.strictEqual(findMoved(dir, 'nope.mp4', 3), null);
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
