const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Library } = require('../plugin/core/library');
const { Settings } = require('../plugin/core/settings');
const { readJson } = require('../plugin/core/jsonfile');
const { tempSettings, tempDir } = require('./helpers');
const { OrganizationStore } = require('../plugin/core/organizationstore');
const { OrganizationJobs } = require('../plugin/core/organizationjobs');
const { Tags } = require('../plugin/core/tags');
const { FixLog } = require('../plugin/core/organizationfixes');

for (const writer of ['organization', 'jobs', 'settings', 'tags', 'corrections']) {
    for (const code of ['EPERM', 'EACCES', 'EBUSY']) test(`${writer} survives one transient ${code} replacing its saved file`, t => {
        const dir = tempDir(), settings = tempSettings();
        let file, write;
        if (writer === 'organization') {
            const store = new OrganizationStore(path.join(dir, 'organization.json'));
            file = store.file; write = () => store.write({ fixture: true });
        } else if (writer === 'jobs') {
            const jobs = new OrganizationJobs(path.join(dir, 'jobs.json'));
            file = jobs.file; write = () => jobs.save();
        } else if (writer === 'settings') {
            file = settings.file; write = () => settings.update({ aiProvider: 'fixture' });
        } else if (writer === 'tags') {
            const tags = new Tags(settings);
            file = tags.file; write = () => tags.setAi('fixture', ['City'], 'fixture', '1');
        } else {
            const log = new FixLog(path.join(dir, 'fixes.json'));
            file = log.file; write = () => log.save([]);
        }
        write();
        const rename = fs.renameSync; let failures = 0, successes = 0;
        t.mock.method(fs, 'renameSync', (from, to) => {
            if (to === file && failures++ === 0) throw Object.assign(new Error('temporarily locked'), { code });
            const result = rename(from, to);
            if (to === file) successes++;
            return result;
        });
        write();
        assert.strictEqual(successes, 1);
        assert.doesNotThrow(() => JSON.parse(fs.readFileSync(file, 'utf8')));
    });
}

test('persistent replacement failures keep the previous organization file and remove the temporary file', t => {
    const dir = tempDir(), store = new OrganizationStore(path.join(dir, 'organization.json'));
    store.write({ fixture: 'original' });
    const bytes = fs.readFileSync(store.file), rename = fs.renameSync; let attempts = 0;
    t.mock.method(fs, 'renameSync', (from, to) => {
        if (to === store.file) { attempts++; throw Object.assign(new Error('still locked'), { code: 'EPERM' }); }
        return rename(from, to);
    });
    assert.throws(() => store.write({ fixture: 'replacement' }), /still locked/);
    assert.ok(attempts <= 5, 'retries must be bounded');
    assert.deepStrictEqual(fs.readFileSync(store.file), bytes);
    assert.deepStrictEqual(fs.readdirSync(dir), ['organization.json']);
});

test('failed tag saves do not expose unsaved changes through the read cache', t => {
    const tags = new Tags(tempSettings());
    tags.add('fixture', 'Original');
    const bytes = fs.readFileSync(tags.file), rename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => {
        if (to === tags.file) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
        return rename(from, to);
    });
    assert.throws(() => tags.add('fixture', 'Unsaved'), /disk full/);
    assert.deepStrictEqual(fs.readFileSync(tags.file), bytes);
    assert.deepStrictEqual(tags.shown('fixture').map(tag => tag.name), ['Original']);
});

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
