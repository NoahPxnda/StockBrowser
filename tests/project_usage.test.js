const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Library } = require('../plugin/core/library');
const { ResolveBridge } = require('../plugin/core/resolve');
const { fakeResolve } = require('./fake_resolve');
const { tempSettings, tempDir } = require('./helpers');

test('project usage: markUsed remembers the project, projects() counts per project', () => {
    const lib = new Library(tempSettings());
    lib.mutate(idx => { idx.items.a = { asset: { title: 'A' }, files: {} }; idx.items.b = { asset: { title: 'B' }, files: {} }; });
    lib.markUsed('a', { id: 'p1', name: 'Film' });
    lib.markUsed('b', { id: 'p1', name: 'Film' });
    lib.markUsed('b', { id: 'p2', name: 'Trailer' });
    assert.deepStrictEqual(lib.projects().map(p => [p.id, p.name, p.count]), [['p1', 'Film', 2], ['p2', 'Trailer', 1]]);
});

test('project scan: markProject recognizes library media on the timeline/pool, ignores other paths', () => {
    const settings = tempSettings();
    const lib = new Library(settings);
    // One library-originated clip whose file is on disk; a second library clip left on a different file.
    const dir = path.join(tempDir(), 'media');
    fs.mkdirSync(dir, { recursive: true });
    const libFile = path.join(dir, 'sky.mp4');
    const otherFile = path.join(dir, 'noise.wav');
    fs.writeFileSync(libFile, 'video');
    fs.writeFileSync(otherFile, 'audio');
    lib.mutate(idx => {
        idx.items['pexels:video:42'] = { asset: { title: 'Sky' }, files: { '1080p': { file: libFile } } };
        idx.items['freesound:audio:7'] = { asset: { title: 'Noise' }, files: { mp3: { file: otherFile } } };
    });

    // The project/timeline holds the library clip plus a local file the library does not know.
    const localFile = path.join(dir, 'local-not-in-library.mp4');
    fs.writeFileSync(localFile, 'x');
    const marked = lib.markProject({ id: 'p1', name: 'Film' }, [libFile, localFile]);

    assert.equal(marked, 1, 'only the library-originated clip is newly marked');
    assert.deepStrictEqual(lib.projects().map(p => [p.id, p.name, p.count]), [['p1', 'Film', 1]]);
    assert.deepStrictEqual(lib.list({ project: 'p1' }).map(a => a.title), ['Sky']);
    assert.equal(lib.readIndex().items['pexels:video:42'].used, true);
    // Idempotent: nothing new to mark on a second pass, and the index is not rewritten.
    assert.equal(lib.markProject({ id: 'p1', name: 'Film' }, [libFile, localFile]), 0);
});

test('project scan: poolMap paths feed markProject, covering timeline and pool media alike', async () => {
    const settings = tempSettings();
    const lib = new Library(settings);
    const dir = path.join(tempDir(), 'pool-media');
    fs.mkdirSync(dir, { recursive: true });
    const libFile = path.join(dir, 'clip.mp4');
    const localFile = path.join(dir, 'foreign.mp4');
    fs.writeFileSync(libFile, 'video');
    fs.writeFileSync(localFile, 'x');
    lib.mutate(idx => { idx.items['pexels:video:9'] = { asset: { title: 'Clip' }, files: { '1080p': { file: libFile } } }; });

    const f = fakeResolve({ clips: [libFile, localFile] });
    const b = new ResolveBridge(f.wi, 'id');
    assert.equal(await b.poolMap(), null, 'first look never waits for the walk'); // starts the walk
    await b.walking; // wait for the Media Pool walk
    const map = await b.poolMap();
    assert.ok(map, 'pool map ready after the walk');

    const marked = lib.markProject({ id: 'p1', name: 'Film' }, [...map.keys()]);
    assert.equal(marked, 1);
    assert.deepStrictEqual(lib.list({ project: 'p1' }).map(a => a.title), ['Clip']);
});
