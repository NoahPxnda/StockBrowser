const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { Library } = require('../plugin/core/library');
const { tempSettings } = require('./helpers');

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
