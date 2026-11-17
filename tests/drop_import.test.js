const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { planDrop, runDrop } = require('../plugin/core/dropimport');

function setup() {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'drop-'));
    const mk = (...p) => { const d = path.join(base, ...p); fs.mkdirSync(d, { recursive: true }); return d; };
    const inbox = mk('inbox'), videos = mk('lib', 'videos'), music = mk('lib', 'music'), autoRoot = mk('lib', 'auto'), dl = mk('downloads');
    const write = (name, body = 'data') => { const f = path.join(inbox, name); fs.writeFileSync(f, body); return f; };
    return { base, inbox, videos, music, autoRoot, dl, write, mk };
}

test('a video is copied into the Video-typed root and the source is untouched', async () => {
    const s = setup();
    const src = s.write('clip.mp4', 'video-bytes');
    const before = fs.statSync(src).mtimeMs;
    const settings = { localFolders: [s.music, s.videos], folderTypes: { [s.music]: 'music', [s.videos]: 'video' } };
    const plan = await planDrop([src], { settings, downloadDir: s.dl });
    assert.equal(plan.copy.length, 1);
    assert.equal(plan.copy[0].dest, path.join(s.videos, 'clip.mp4'));
    await runDrop(plan);
    assert.equal(fs.readFileSync(path.join(s.videos, 'clip.mp4'), 'utf8'), 'video-bytes');
    assert.equal(fs.readFileSync(src, 'utf8'), 'video-bytes');
    assert.equal(fs.statSync(src).mtimeMs, before);
});

test('a name clash gets a _1 suffix and never overwrites', async () => {
    const s = setup();
    fs.writeFileSync(path.join(s.videos, 'clip.mp4'), 'old');
    const src = s.write('clip.mp4', 'new');
    const settings = { localFolders: [s.videos], folderTypes: { [s.videos]: 'video' } };
    const out = await runDrop(await planDrop([src], { settings, downloadDir: s.dl }));
    assert.equal(fs.readFileSync(path.join(s.videos, 'clip.mp4'), 'utf8'), 'old');
    assert.equal(fs.readFileSync(path.join(s.videos, 'clip_1.mp4'), 'utf8'), 'new');
    assert.deepEqual(out.copied.map(c => c.dest), [path.join(s.videos, 'clip_1.mp4')]);
});

test('unsupported files and folders are refused with a reason', async () => {
    const s = setup();
    const txt = s.write('notes.txt');
    const dir = s.mk('inbox', 'folder.mp4');
    const plan = await planDrop([txt, dir], { settings: { localFolders: [s.videos], folderTypes: {} }, downloadDir: s.dl });
    assert.equal(plan.copy.length + plan.file.length, 0);
    assert.deepEqual(plan.refused.map(r => r.name).sort(), ['folder.mp4', 'notes.txt']);
    assert.ok(plan.refused.every(r => r.reason));
});

test('an image dropped on a Music group is refused; a track is accepted', async () => {
    const s = setup();
    const img = s.write('cover.png'), song = s.write('song.mp3');
    const settings = { localFolders: [s.music], folderTypes: { [s.music]: 'music' } };
    const plan = await planDrop([img, song], { settings, targetDivision: 'music', downloadDir: s.dl });
    assert.deepEqual(plan.refused.map(r => r.name), ['cover.png']);
    assert.equal(plan.copy.length, 1);
    assert.equal(plan.copy[0].division, 'music');
});

test('a file already under a library root is filed, not copied', async () => {
    const s = setup();
    const inside = path.join(s.videos, 'have.mp4'); fs.writeFileSync(inside, 'x');
    const plan = await planDrop([inside], { settings: { localFolders: [s.videos], folderTypes: { [s.videos]: 'video' } }, downloadDir: s.dl });
    assert.equal(plan.copy.length, 0);
    assert.deepEqual(plan.file.map(f => f.src), [inside]);
});

test('with no typed root the first Auto root is used, else Imported/<Division>', async () => {
    const s = setup();
    const src = s.write('clip.mov');
    const auto = await planDrop([src], { settings: { localFolders: [s.music, s.autoRoot], folderTypes: { [s.music]: 'music' } }, downloadDir: s.dl });
    assert.equal(auto.copy[0].dest, path.join(s.autoRoot, 'clip.mov'));
    const none = await planDrop([src], { settings: { localFolders: [], folderTypes: {} }, downloadDir: s.dl });
    assert.equal(none.copy[0].dest, path.join(s.dl, 'Imported', 'Video', 'clip.mov'));
});

test('audio on empty space follows the active tab: Music, otherwise Sound', async () => {
    const s = setup();
    const src = s.write('a.wav');
    const settings = { localFolders: [s.music], folderTypes: { [s.music]: 'music' } };
    assert.equal((await planDrop([src], { settings, active: 'music', downloadDir: s.dl })).copy[0].division, 'music');
    assert.equal((await planDrop([src], { settings, active: 'video', downloadDir: s.dl })).copy[0].division, 'sfx');
});
