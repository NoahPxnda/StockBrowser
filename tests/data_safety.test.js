const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Library } = require('../plugin/core/library');
const { Settings } = require('../plugin/core/settings');
const { readJson } = require('../plugin/core/jsonfile');
const { tempSettings, tempDir } = require('./helpers');

test('readJson throws when the file exists but cannot be read', () => {
    assert.throws(() => readJson(tempDir(), null), /Can't read/);
    assert.strictEqual(readJson(path.join(tempDir(), 'none.json'), 'fb'), 'fb');
});

test('a locked library.json is never overwritten', () => {
    const lib = new Library(tempSettings(), () => { throw new Error('no net'); });
    lib.createCollection('a'); lib.createCollection('b'); lib.createCollection('c');
    const file = lib.abs('library.json');
    const before = fs.readFileSync(file, 'utf8');
    const real = fs.readFileSync;
    fs.readFileSync = (p, ...r) => {
        if (String(p) === file) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        return real(p, ...r);
    };
    const locked = new Library(lib.settings);
    try { assert.throws(() => locked.createCollection('d')); } finally { fs.readFileSync = real; }
    assert.strictEqual(fs.readFileSync(file, 'utf8'), before);
});

test('a corrupt library.json is kept as a new .bad-* copy each time', () => {
    const lib = new Library(tempSettings(), () => { throw new Error('no net'); });
    lib.createCollection('a');
    const file = lib.abs('library.json');
    fs.writeFileSync(file, '{ not json');
    lib.createCollection('b');
    fs.writeFileSync(file, '{ bad again');
    lib.createCollection('c');
    const bad = fs.readdirSync(path.dirname(file)).filter(f => f.startsWith('library.json.bad-'));
    assert.strictEqual(bad.length, 2);
});

test('settings saved by another running copy survive a stale copy saving', () => {
    const file = path.join(tempDir(), 'settings.json');
    const a = new Settings(file), b = new Settings(file);
    a.update({ pexelsKey: 'a' });
    b.update({ uiScale: 'large' });
    const c = new Settings(file);
    assert.strictEqual(c.get('pexelsKey'), 'a');
    assert.strictEqual(c.get('uiScale'), 'large');
});
