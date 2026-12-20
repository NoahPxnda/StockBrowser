const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { Tags } = require('../plugin/core/tags');
const { Settings } = require('../plugin/core/settings');
const { tempDir } = require('./helpers');

// Chunk 324: the tags file name is derived once per (settings file, library root), not on every lookup.
const hashes = fn => {
    const real = crypto.createHash; let n = 0;
    crypto.createHash = (...a) => { n++; return real(...a); };
    try { fn(); } finally { crypto.createHash = real; }
    return n;
};
const setup = () => {
    const dir = tempDir();
    const a = path.join(dir, 'libA'), b = path.join(dir, 'libB');
    const settings = new Settings(path.join(dir, 'settings.json'));
    settings.update({ libraryDir: a });
    return { settings, a, b, tags: new Tags(settings) };
};

test('repeated lookups hash the library path once', () => {
    const { tags } = setup();
    const n = hashes(() => { for (let i = 0; i < 500; i++) tags.shown(`k${i}`); });
    assert.ok(n <= 1, `hashed ${n} times`);
});

test('switching A -> B -> A inside a second reads and writes the right library', () => {
    const { settings, a, b, tags } = setup();
    tags.addMany(['x'], ['alpha']);
    const fileA = tags.file;
    settings.update({ libraryDir: b });
    assert.notEqual(tags.file, fileA);
    assert.deepEqual(tags.shown('x'), []);
    tags.addMany(['y'], ['beta']);
    const fileB = tags.file;
    settings.update({ libraryDir: a });
    assert.equal(tags.file, fileA);
    assert.deepEqual(tags.shown('x').map(t => t.name), ['Alpha']);
    assert.deepEqual(tags.shown('y'), []);
    assert.ok(fs.existsSync(fileA) && fs.existsSync(fileB));
    assert.ok(!JSON.parse(fs.readFileSync(fileA, 'utf8')).items.y);
    assert.ok(!JSON.parse(fs.readFileSync(fileB, 'utf8')).items.x);
});

test('a changed settings location is not served from the old name', () => {
    const one = setup(), two = setup();
    one.tags.settings = two.settings;
    assert.equal(one.tags.file, new Tags(two.settings).file);
});

test('equivalent spelling of the same root gives the same file; a relative root is never cached', () => {
    const { settings, a, tags } = setup();
    const file = tags.file;
    settings.update({ libraryDir: path.join(a, '..', path.basename(a)) });
    assert.equal(tags.file, file);
    settings.update({ libraryDir: 'rel-lib' });
    const first = tags.file;
    const cwd = process.cwd();
    try {
        process.chdir(tempDir());
        assert.notEqual(tags.file, first);
    } finally { process.chdir(cwd); }
});

test('an external update is still seen and a failed read gives an empty set', () => {
    const { tags } = setup();
    tags.addMany(['x'], ['alpha']);
    const file = tags.file;
    const other = new Tags(tags.settings);
    other.addMany(['x'], ['gamma']);
    tags.cache.checked = 0;
    assert.deepEqual(tags.shown('x').map(t => t.name).sort(), ['Alpha', 'Gamma']);
    fs.writeFileSync(file, '{broken');
    tags.cache = { file: '', mtime: -2, data: null };
    assert.deepEqual(tags.shown('x'), []);
});
