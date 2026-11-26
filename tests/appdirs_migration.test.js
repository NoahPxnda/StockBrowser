const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const appdirs = require('../plugin/core/appdirs');
const { Library } = require('../plugin/core/library');
const { tempSettings } = require('./helpers');

// A library folder the way the previous version left it: index, tags and conversions next to the media, thumbnails in .thumbs.
function legacy() {
    const settings = tempSettings();
    const root = settings.get('libraryDir');
    const put = (rel, text) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
    put('Videos/pexels/a.mp4', 'video');
    put('.thumbs/aaa.jpg', 'thumb-a');
    put('.thumbs/bbb.png', 'thumb-b');
    put('.thumbs/local/x.jpg', 'local-x');
    put('.thumbs/local/x.wave.json', '[1,2]');
    const index = { version: 1, items: {
        'pexels:video:1': { asset: { key: 'pexels:video:1', kind: 'video', title: 'A' }, thumb: path.join('.thumbs', 'aaa.jpg'), files: { '1080p': { file: path.join('Videos', 'pexels', 'a.mp4') } } },
        'pexels:video:2': { asset: { key: 'pexels:video:2', kind: 'video', title: 'B' }, thumb: path.join('.thumbs', 'bbb.png'), files: {} },
    } };
    put('library.json', JSON.stringify(index));
    put('tags.json', JSON.stringify({ version: 1, items: { 'pexels:video:1': { own: ['rain'] } } }));
    put('conversions.json', JSON.stringify({ version: 1, files: { [path.join(root, 'Converted', 'a_dnxhr.mov')]: { source: 'x', projects: {} } } }));
    const lib = new Library(settings);
    return { settings, root, lib, dataDir: appdirs.libraryDataDir(settings), cache: appdirs.cacheDir(settings) };
}
const names = dir => fs.readdirSync(dir).sort();

test('the index, tags and conversions move to the library data folder; old files are renamed, entries equal', () => {
    const { settings, root, dataDir } = legacy();
    assert.deepEqual(appdirs.migrateLibraryData(settings), ['library.json', 'tags.json', 'conversions.json']);
    assert.deepEqual(names(dataDir), ['conversions.json', 'library.json', 'tags.json']);
    assert.equal(Object.keys(JSON.parse(fs.readFileSync(path.join(dataDir, 'library.json'), 'utf8')).items).length, 2);
    for (const n of ['library.json', 'tags.json', 'conversions.json']) {
        assert.ok(!fs.existsSync(path.join(root, n)));
        assert.ok(fs.existsSync(path.join(root, `${n}.moved-to-appdata`)), 'the old file is kept');
    }
    assert.deepEqual(appdirs.migrateLibraryData(settings), [], 'a second run changes nothing');
});

test('an existing new file means the old one is left untouched; a corrupt old index is not moved', () => {
    const { settings, root, dataDir } = legacy();
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'tags.json'), JSON.stringify({ version: 1, items: {} }));
    fs.writeFileSync(path.join(root, 'library.json'), '{ not json');
    assert.deepEqual(appdirs.migrateLibraryData(settings), ['conversions.json']);
    assert.ok(fs.existsSync(path.join(root, 'tags.json')), 'old tags stay: new ones exist');
    assert.equal(fs.readFileSync(path.join(root, 'library.json'), 'utf8'), '{ not json');
    assert.ok(!fs.existsSync(path.join(dataDir, 'library.json')));
});

test('thumbnails move to the cache, the index points at them, old files and the empty folder go', () => {
    const { settings, root, lib, cache } = legacy();
    appdirs.migrateLibraryData(settings);
    const done = appdirs.migrateAll(settings, lib);
    assert.deepEqual([done.thumbs, done.local], [2, 2]);
    assert.deepEqual(names(path.join(cache, 'thumbs')), ['aaa.jpg', 'bbb.png']);
    assert.deepEqual(names(path.join(cache, 'local')), ['x.jpg', 'x.wave.json']);
    assert.ok(!fs.existsSync(path.join(root, '.thumbs')));
    const idx = lib.readIndex().items;
    assert.equal(idx['pexels:video:1'].thumb, path.join(cache, 'thumbs', 'aaa.jpg'));
    assert.equal(lib.thumbPath('pexels:video:2'), path.join(cache, 'thumbs', 'bbb.png'));
    assert.equal(idx['pexels:video:1'].files['1080p'].file, path.join('Videos', 'pexels', 'a.mp4'), 'media paths stay relative');
    assert.deepEqual(appdirs.migrateAll(settings, lib), { data: [], local: 0, thumbs: 0 });
});

test('a failing thumbnail copy leaves the old files and the index as they were', () => {
    const { settings, root, lib, dataDir } = legacy();
    appdirs.migrateLibraryData(settings);
    const before = fs.readFileSync(path.join(dataDir, 'library.json'), 'utf8');
    assert.equal(appdirs.migrateThumbs(lib, { copy: () => { throw new Error('disk full'); } }), 0);
    assert.deepEqual(names(path.join(root, '.thumbs')), ['aaa.jpg', 'bbb.png', 'local']);
    assert.equal(fs.readFileSync(path.join(dataDir, 'library.json'), 'utf8'), before);
    assert.equal(lib.thumbPath('pexels:video:1'), path.join(root, '.thumbs', 'aaa.jpg'));
});

test('a thumbnail that cannot be copied keeps its place; the others move', () => {
    const { settings, root, lib, cache } = legacy();
    appdirs.migrateLibraryData(settings);
    const copy = (from, to) => { if (from.endsWith('aaa.jpg')) throw new Error('locked'); fs.copyFileSync(from, to); };
    assert.equal(appdirs.migrateThumbs(lib, { copy }), 1);
    assert.equal(lib.thumbPath('pexels:video:1'), path.join(root, '.thumbs', 'aaa.jpg'));
    assert.equal(lib.thumbPath('pexels:video:2'), path.join(cache, 'thumbs', 'bbb.png'));
});

test('a moved library folder takes its data along; switching to another library copies nothing', () => {
    const { settings, root } = legacy();
    appdirs.migrateLibraryData(settings);
    const moved = path.join(path.dirname(root), 'moved');
    fs.cpSync(root, moved, { recursive: true });
    settings.update({ libraryDir: moved });
    assert.equal(appdirs.adoptMovedLibrary(settings, root, moved), true);
    assert.equal(Object.keys(new Library(settings).readIndex().items).length, 2);
    const other = path.join(path.dirname(root), 'other');
    fs.mkdirSync(other);
    settings.update({ libraryDir: other });
    assert.equal(appdirs.adoptMovedLibrary(settings, moved, other), false);
    assert.equal(Object.keys(new Library(settings).readIndex().items).length, 0);
});
