const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const crypto = require('crypto');
const path = require('path');
const { Library } = require('../plugin/core/library');
const { Settings } = require('../plugin/core/settings');
const { readJson } = require('../plugin/core/jsonfile');
const { tempSettings, tempDir, fakeFetch } = require('./helpers');
const { occupiedStem, safeExt } = require('../plugin/core/library');
const { folderToOpen } = require('../plugin/core/folderopen');
const { OrganizationStore } = require('../plugin/core/organizationstore');
const { Tags } = require('../plugin/core/tags');

for (const writer of ['organization', 'settings', 'tags']) {
    for (const code of ['EPERM', 'EACCES', 'EBUSY']) test(`${writer} survives one transient ${code} replacing its saved file`, t => {
        const dir = tempDir(), settings = tempSettings();
        let file, write;
        if (writer === 'organization') {
            const store = new OrganizationStore(path.join(dir, 'organization.json'));
            file = store.file; write = () => store.write({ fixture: true });
        } else if (writer === 'settings') {
            file = settings.file; write = () => settings.update({ copySiteTags: true });
        } else {
            const tags = new Tags(settings);
            file = tags.file; write = () => tags.setSite('fixture', ['City']);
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
    const file = lib.indexFile;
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

test('a corrupt library.json is kept as a .bad-* copy and later saves are refused, not replaced', () => {
    const lib = new Library(tempSettings(), () => { throw new Error('no net'); });
    lib.createCollection('a');
    const file = lib.indexFile;
    fs.writeFileSync(file, '{ not json');
    assert.throws(() => lib.createCollection('b'), /Library index could not be read/);
    assert.throws(() => lib.createCollection('c'), /Library index could not be read/);
    const bad = fs.readdirSync(path.dirname(file)).filter(f => f.startsWith('library.json.bad-'));
    assert.strictEqual(bad.length, 1);
    assert.ok(!fs.existsSync(file));
});

test('a failed index write does not leave the unsaved change visible to readers', t => {
    const lib = new Library(tempSettings(), () => { throw new Error('no net'); });
    lib.mutate(idx => { idx.items.k = { asset: { key: 'k' }, files: {} }; });
    const rename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (from, to) => {
        if (to === lib.indexFile) throw Object.assign(new Error('locked'), { code: 'EPERM' });
        return rename(from, to);
    });
    assert.throws(() => lib.markUsed('k'), /locked/);
    assert.strictEqual(lib.readIndex().items.k.used, undefined);
});

test('a corrupt library index blocks saves, even from a new copy, until a valid index is back', () => {
    const lib = new Library(tempSettings(), () => { throw new Error('no net'); });
    lib.mutate(idx => { idx.items.k = { asset: { key: 'k' }, files: {} }; });
    fs.writeFileSync(lib.indexFile, '{"items":');
    assert.throws(() => lib.mutate(idx => { idx.items.n = { asset: {}, files: {} }; }), /Library index could not be read\. Nothing was changed\./);
    assert.throws(() => new Library(lib.settings).mutate(() => {}), /could not be read/);
    assert.ok(!fs.existsSync(lib.indexFile));
    fs.writeFileSync(lib.indexFile, JSON.stringify({ version: 1, items: { k: { asset: { key: 'k' }, files: {} } } }));
    assert.doesNotThrow(() => lib.mutate(() => {}));
    assert.ok(lib.readIndex().items.k);
});

test('re-adding a clip that is already marked used does not rewrite the index', t => {
    const lib = new Library(tempSettings(), () => { throw new Error('no net'); });
    lib.mutate(idx => { idx.items.k = { asset: { key: 'k' }, files: {} }; });
    lib.markUsed('k', { id: 'p1', name: 'Film' });
    const rename = fs.renameSync; let writes = 0;
    t.mock.method(fs, 'renameSync', (from, to) => { if (to === lib.indexFile) writes++; return rename(from, to); });
    lib.markUsed('k', { id: 'p1', name: 'Film' });
    assert.strictEqual(writes, 0);
});

test('a file name from an API cannot leave the save folder', () => {
    assert.strictEqual(safeExt('../x'), 'bin');
    assert.strictEqual(safeExt('mp4'), 'mp4');
    assert.strictEqual(safeExt(undefined), 'bin');
});

test('an unfinished .part download does not take the save name', () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'clip_x_hd.mp4.1234-abcd.part'), 'partial');
    assert.strictEqual(occupiedStem(path.join(dir, 'clip_x_hd')), false);
    fs.writeFileSync(path.join(dir, 'clip_x_hd.mp4'), 'done');
    assert.strictEqual(occupiedStem(path.join(dir, 'clip_x_hd')), true);
});

test('stale .part leftovers are removed at startup; fresh ones stay', async () => {
    const lib = new Library(tempSettings(), () => { throw new Error('no net'); });
    const dir = path.join(lib.root, 'Videos', 'coverr');
    fs.mkdirSync(dir, { recursive: true });
    const old = path.join(dir, `a.mp4.${crypto.randomUUID()}.part`), fresh = path.join(dir, `b.mp4.${crypto.randomUUID()}.part`);
    const foreign = path.join(dir, 'movie.mkv.part'); // another program's partial download
    fs.writeFileSync(old, 'x'); fs.writeFileSync(fresh, 'y'); fs.writeFileSync(foreign, 'z');
    const twoDays = new Date(Date.now() - 2 * 86400e3);
    fs.utimesSync(old, twoDays, twoDays); fs.utimesSync(foreign, twoDays, twoDays);
    await lib.cleanStaleParts();
    assert.ok(!fs.existsSync(old));
    assert.ok(fs.existsSync(fresh));
    assert.ok(fs.existsSync(foreign));
});

test('a finished download is linked to its name, not copied', async t => {
    const url = 'https://cdn.example/a.mp4';
    const lib = new Library(tempSettings(), fakeFetch({ [url]: Buffer.from('abc') }));
    const dest = path.join(tempDir(), 'clip.mp4');
    t.mock.method(fs, 'copyFileSync', () => { throw new Error('copy used'); });
    await lib.download(url, dest, {});
    assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'abc');
    assert.deepStrictEqual(fs.readdirSync(path.dirname(dest)), ['clip.mp4']);
});

for (const code of ['EPERM', 'EISDIR']) test(`a download still saves when the drive refuses hard links (${code})`, async t => {
    const url = 'https://cdn.example/a.mp4';
    const lib = new Library(tempSettings(), fakeFetch({ [url]: Buffer.from('abc') }));
    const dest = path.join(tempDir(), 'clip.mp4');
    t.mock.method(fs, 'linkSync', () => { throw Object.assign(new Error('no links'), { code }); });
    await lib.download(url, dest, {});
    assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'abc');
    assert.deepStrictEqual(fs.readdirSync(path.dirname(dest)), ['clip.mp4']);
});

test('only a real folder is handed to the OS opener', async () => {
    const dir = tempDir(), file = path.join(dir, 'run.bat');
    fs.writeFileSync(file, 'x');
    assert.strictEqual(await folderToOpen(dir), dir);
    await assert.rejects(folderToOpen(file), /not a folder/);
    await assert.rejects(folderToOpen(path.join(dir, 'missing')), /not a folder/);
});

test('main.js: markUsed failures are logged, never thrown into a placement; openers check for folders', () => {
    const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    assert.strictEqual(main.match(/library\.markUsed\(/g).length, 1, 'only the safe wrapper calls markUsed');
    assert.ok(main.includes("devlog.warn('library', 'markUsed failed'"));
    assert.strictEqual(main.match(/markUsedSafely\(/g).length, 5); // download-and-add, swap, randomizer, pool import, drag
    assert.strictEqual(main.match(/shell\.openPath\(await folderToOpen\(/g).length, 2);
    assert.ok(main.includes("require('./core/folderopen')"));
});

test('settings saved by another running copy survive a stale copy saving', () => {
    const file = path.join(tempDir(), 'settings.json');
    const a = new Settings(file), b = new Settings(file);
    a.update({ coverrKey: 'a' });
    b.update({ uiScale: 'large' });
    const c = new Settings(file);
    assert.strictEqual(c.get('coverrKey'), 'a');
    assert.strictEqual(c.get('uiScale'), 'large');
});

test('renderer can shorten linked paths and their skip list, never add to them', () => {
    const path = require('node:path');
    const { safeFolderPatch } = require('../plugin/core/folderpatch');
    const a = path.resolve('/links/a'), b = path.resolve('/links/b');
    const skip = [a, b].map(d => path.join(d, 'dup.mp4').toLowerCase());
    const saved = { linkedPaths: [a, b], linkSkip: skip };
    const out = safeFolderPatch({ linkedPaths: [b, path.resolve('/evil')], linkSkip: [...skip, 'c:/evil'] }, saved);
    assert.deepStrictEqual(out, { linkedPaths: [b], linkSkip: [skip[1]] });
    assert.deepStrictEqual(safeFolderPatch({ linkedPaths: [a] }, saved), { linkedPaths: [a], linkSkip: [skip[0]] });
});

test('renderer settings patch can remove folders but never add them or move the library', () => {
    const saved = { localFolders: ['/a', '/b'], youtubeFolders: ['/y'] };
    const { safeFolderPatch } = require('../plugin/core/folderpatch');
    const out = safeFolderPatch({ localFolders: ['/a', '/evil'], youtubeFolders: [], libraryDir: '/x', hoverVolume: 1 }, saved);
    assert.deepStrictEqual(out, { localFolders: ['/a'], youtubeFolders: [], hoverVolume: 1 });
});

test('removing many entries writes the index once; a file that cannot be trashed keeps only its own entry', async t => {
    const lib = new Library(tempSettings(), () => { throw new Error('no net'); });
    const dir = tempDir(), file = n => { const f = path.join(dir, `${n}.mp4`); fs.writeFileSync(f, 'x'); return f; };
    lib.mutate(idx => { for (const k of ['a', 'b', 'c']) idx.items[k] = { asset: {}, files: { original: { file: file(k) } } }; });
    const writes = t.mock.method(lib, 'mutate');
    const trashItem = async f => { if (f.endsWith('b.mp4')) throw new Error('locked'); fs.unlinkSync(f); };
    const r = await lib.discard(['a', 'b', 'c', 'a'], { trash: true, trashItem });
    assert.equal(writes.mock.callCount(), 1);
    assert.equal(r.removed, 2);
    assert.deepStrictEqual(r.failed, [{ key: 'b', error: 'locked' }]);
    assert.deepStrictEqual(Object.keys(lib.readIndex().items), ['b']);
});
