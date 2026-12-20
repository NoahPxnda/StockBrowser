const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const folders = require('../plugin/core/sources/folders');
const { tempDir } = require('./helpers');

test('Up from an added folder opens the real parent folder, read from disk, not the Stock Library', async () => {
    const base = tempDir('sb-outside-');
    const lib = path.join(base, 'lib'), proj = path.join(base, 'proj'), loose = path.join(base, 'loose');
    for (const d of [lib, proj, loose]) fs.mkdirSync(d);
    fs.writeFileSync(path.join(base, 'top.mp4'), '');
    fs.writeFileSync(path.join(base, 'notes.txt'), '');
    fs.writeFileSync(path.join(proj, 'a.mp4'), '');
    const settings = { get: k => ({ libraryDir: lib, localFolders: [proj], scanExclude: [] })[k] };
    const v = await folders.diskView(settings, path.dirname(proj));
    assert.equal(v.path, base);
    assert.deepEqual(v.files.map(f => f.title), ['top']);
    assert.deepEqual(v.subs.map(s => [s.name, s.files]), [['lib', 0], ['loose', null], ['proj', 1]]);
    assert.equal(v.crumb[v.crumb.length - 1].path, base);
    assert.equal((await folders.diskView(settings, path.join(base, 'gone'))).path, lib, 'an unreadable folder opens the first root');
    assert.equal((await folders.diskView({ get: () => undefined }, '')).total, 0, 'no folders: counts are numbers');
});

test('Folders returns file sizes in bytes both inside and above an indexed folder', async () => {
    const base = tempDir('sb-disk-size-');
    const root = path.join(base, 'media');
    fs.mkdirSync(root);
    fs.writeFileSync(path.join(base, 'above.wav'), Buffer.alloc(1234));
    fs.writeFileSync(path.join(root, 'clip.mp4'), Buffer.alloc(5678));
    fs.writeFileSync(path.join(root, 'empty.png'), '');
    const settings = { get: key => key === 'localFolders' ? [root] : undefined };

    const inside = await folders.diskView(settings, root);
    assert.deepEqual(inside.files.map(file => [file.title, file.bytes]), [['clip', 5678], ['empty', 0]]);
    const above = await folders.diskView(settings, base);
    assert.deepEqual(above.files.map(file => [file.title, file.bytes]), [['above', 1234]]);
});
