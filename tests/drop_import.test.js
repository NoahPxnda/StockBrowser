const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { planDrop } = require('../plugin/core/dropimport');
const { tempDir } = require('./helpers');

function setup() {
    const base = tempDir('drop-');
    const mk = (...p) => { const d = path.join(base, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
    const inbox = mk('inbox'), own = mk('own'), lib = mk('lib');
    const write = (name, body = 'data', dir = inbox) => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
    const listed = file => ({ path: file, rel: path.basename(file), root: path.dirname(file), top: path.dirname(file), name: path.basename(file), kind: 'video', mtime: 0 });
    const plan = (paths, opts = {}) => planDrop(paths, { settings: { libraryDir: lib, scanExclude: [] }, ...opts });
    const files = () => fs.readdirSync(base, { recursive: true }).sort();
    return { base, inbox, own, lib, mk, write, listed, plan, files };
}

test('a dropped file is linked where it is: nothing is written anywhere', async () => {
    const s = setup();
    const src = s.write('clip.mp4');
    const before = s.files();
    const plan = await s.plan([src]);
    assert.deepEqual(plan.link.map(l => [l.path, l.type]), [[src, 'video']]);
    assert.deepEqual(s.files(), before);
});

test('a dropped folder is accepted: media counts, other files are refused', async () => {
    const s = setup();
    const a = s.write('pack/a.mp4'), b = s.write('pack/sub/b.mp4');
    s.write('pack/notes.txt'); s.write('pack/youtube/old.mp4'); s.write('pack/.hidden.mp4');
    const plan = await s.plan([path.join(s.inbox, 'pack') + path.sep]);
    assert.equal(plan.link.length, 1);
    assert.equal(plan.link[0].path, path.join(s.inbox, 'pack'));
    assert.deepEqual(plan.link[0].files.sort(), [a, b].sort());
    assert.deepEqual(plan.refused.map(r => r.name), ['notes.txt']);
});

test('same name and size as a listed file elsewhere is a duplicate; another size is linked', async () => {
    const s = setup();
    const have = s.write('clip.mp4', 'same', s.own);
    const dup = s.write('d/clip.mp4', 'same'), other = s.write('o/clip.mp4', 'different');
    const plan = await s.plan([dup, other], { listed: [s.listed(have)] });
    assert.deepEqual(plan.duplicate, ['clip.mp4']);
    assert.deepEqual(plan.link.map(l => l.path), [other]);
});

test('a file already listed is filed, not linked and not a duplicate', async () => {
    const s = setup();
    const have = s.write('have.mp4', 'x', s.own);
    const plan = await s.plan([have], { listed: [s.listed(have)] });
    assert.equal(plan.link.length + plan.duplicate.length, 0);
    assert.deepEqual(plan.file.map(f => f.path), [have]);
});

test('audio takes the type of the tab it is dropped on; a mixed folder is auto', async () => {
    const s = setup();
    const song = s.write('song.mp3');
    assert.equal((await s.plan([song], { active: 'music' })).link[0].type, 'music');
    assert.equal((await s.plan([song], { active: 'sfx' })).link[0].type, 'sound');
    s.write('mix/a.mp4'); s.write('mix/b.wav');
    assert.equal((await s.plan([path.join(s.inbox, 'mix')], { active: 'video' })).link[0].type, 'auto');
});

test('a cover picture does not stop an album folder from being music', async () => {
    const s = setup();
    const track = s.write('album/01.mp3'); s.write('album/cover.jpg');
    const plan = await s.plan([path.join(s.inbox, 'album')], { active: 'music' });
    assert.equal(plan.link[0].type, 'music');
    assert.deepEqual(plan.link[0].files, [track]);
    assert.equal(plan.refused.length, 0);
});

test('a file in the Library folder is filed by its Item, never linked', async () => {
    const s = setup();
    const known = s.write('Video/known.mp4', 'x', s.lib), stray = s.write('Video/stray.mp4', 'x', s.lib);
    const plan = await s.plan([known, stray], { libraryEntries: [{ key: 'pexels:video:1', localFile: known }] });
    assert.equal(plan.link.length, 0);
    assert.deepEqual(plan.file, [{ path: known, key: 'pexels:video:1' }]);
    assert.deepEqual(plan.already, ['stray.mp4']);
});

test('an image dropped on a Music group is refused; a track is accepted', async () => {
    const s = setup();
    const img = s.write('still.png'), song = s.write('song.mp3');
    const plan = await s.plan([img, song], { targetDivision: 'music' });
    assert.deepEqual(plan.refused.map(r => r.name), ['still.png']);
    assert.deepEqual(plan.link.map(l => [l.path, l.type]), [[song, 'music']]);
});

test('a drive root, a missing path and a hidden file are refused', async () => {
    const s = setup();
    const plan = await s.plan([path.parse(s.base).root, path.join(s.inbox, 'gone.mp4'), s.write('.secret.mp4')]);
    assert.equal(plan.link.length, 0);
    assert.equal(plan.refused.length, 3);
    assert.match(plan.refused[0].reason, /whole drive/);
});
