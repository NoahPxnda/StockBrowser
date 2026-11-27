const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { prepArgs, prepKey, ClipPrep, dragFile, dragSection } = require('../plugin/core/clipprep');
const { tempDir } = require('./helpers');

test('prepArgs: range, video only, audio only', () => {
    assert.deepEqual(prepArgs('a.mp4', 'o.mov', { start: 2, end: 5 }, 'av'),
        ['-hide_banner', '-y', '-ss', '2', '-i', 'a.mp4', '-t', '3', '-c:a', 'pcm_s16le', '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-crf', '16', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', 'o.mov']);
    assert.ok(prepArgs('a.mp4', 'o.mov', { start: 2, end: 5 }, 'video').includes('-an'));
    assert.deepEqual(prepArgs('a.mp4', 'o.mp4', null, 'video'), ['-hide_banner', '-y', '-i', 'a.mp4', '-an', '-c:v', 'copy', 'o.mp4']);
    assert.deepEqual(prepArgs('a.mp4', 'o.wav', { start: 2, end: 5 }, 'audio'), ['-hide_banner', '-y', '-ss', '2', '-i', 'a.mp4', '-t', '3', '-vn', '-c:a', 'pcm_s16le', 'o.wav']);
    assert.equal(prepArgs('a.mp4', 'o', null, 'av'), null, 'whole file, both tracks: nothing to prepare');
});

test('prepKey changes with marks and media', () => {
    const k = prepKey('a', 1, { start: 1, end: 2 }, 'av');
    assert.notEqual(k, prepKey('a', 1, { start: 1, end: 3 }, 'av'));
    assert.notEqual(k, prepKey('a', 1, { start: 1, end: 2 }, 'audio'));
    assert.equal(k, prepKey('a', 1, { start: 1, end: 2 }, 'av'));
});

test('dragFile: prepared file is used, otherwise pending and never the whole file', async () => {
    const dir = tempDir('prep-');
    const src = path.join(dir, 'a.mp4'); fs.writeFileSync(src, 'x');
    const calls = [];
    const prep = new ClipPrep(() => path.join(dir, 'Converted'), async () => 'ff', async (bin, args) => { calls.push(args); fs.writeFileSync(args[args.length - 1], 'y'); });
    const opts = { part: { start: 1, end: 2 }, media: 'av' };
    assert.deepEqual(dragFile(prep, src, {}), { file: src }, 'unmarked drag unchanged');
    assert.deepEqual(dragFile(prep, src, opts), { pending: true });
    await prep.prepare(src, opts.part, 'av');
    assert.equal(calls.length, 1, 'one job, deduped');
    const r = dragFile(prep, src, opts);
    assert.ok(r.file && r.file !== src && fs.existsSync(r.file));
    fs.rmSync(dir, { recursive: true, force: true });
});

function prepIn(dir) {
    const calls = [];
    const prep = new ClipPrep(() => path.join(dir, 'Converted'), async () => 'ff', async (bin, args) => { calls.push(args); fs.writeFileSync(args[args.length - 1], 'y'); },
        () => path.join(dir, 'data', 'clips.json'));
    return { prep, calls };
}

test('clip names: readable, a taken name gets _2, a repeat finds its file through clips.json', async () => {
    const dir = tempDir('prep-');
    const src = path.join(dir, 'rain.mp4'); fs.writeFileSync(src, 'x');
    const other = path.join(dir, 'other'); fs.mkdirSync(other);
    const src2 = path.join(other, 'rain.mp4'); fs.writeFileSync(src2, 'x');
    const { prep, calls } = prepIn(dir);
    const range = { start: 1, end: 2.5 };
    const names = [];
    for (const [f, part, media] of [[src, range, 'av'], [src2, range, 'av'], [src, range, 'audio'], [src, null, 'audio'], [src, null, 'video']]) names.push(path.basename(await prep.prepare(f, part, media)));
    assert.deepEqual(names, ['rain_clip_1-2.5.mov', 'rain_clip_1-2.5_2.mov', 'rain_clip_1-2.5_audio.wav', 'rain_audio.wav', 'rain_video.mp4']);
    const again = prepIn(dir); // a new run: the names come from clips.json
    assert.equal(path.basename(again.prep.ready(src2, range, 'av')), 'rain_clip_1-2.5_2.mov');
    assert.equal(await again.prep.prepare(src, range, 'av'), path.join(dir, 'Converted', 'rain_clip_1-2.5.mov'));
    assert.equal(again.calls.length, 0, 'nothing made twice');
    assert.equal(calls.length, 5);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('clip names: an older drag_<key> file is used as it is and never renamed', async () => {
    const dir = tempDir('prep-');
    const src = path.join(dir, 'rain.mp4'); fs.writeFileSync(src, 'x');
    const range = { start: 1, end: 2 };
    const old = path.join(dir, 'Converted', 'drag_' + prepKey(src, fs.statSync(src).mtimeMs, range, 'av') + '.mov');
    fs.mkdirSync(path.dirname(old)); fs.writeFileSync(old, 'old');
    const { prep, calls } = prepIn(dir);
    assert.equal(prep.ready(src, range, 'av'), old);
    assert.equal(await prep.prepare(src, range, 'av'), old);
    assert.equal(calls.length, 0);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'Converted')), [path.basename(old)]);
    fs.rmSync(dir, { recursive: true, force: true });
});

test('prepArgs: odd picture sizes are padded to even (libx264 refuses them)', () => {
    const a = prepArgs('a.mp4', 'o.mov', { start: 1, end: 2 }, 'av');
    assert.equal(a[a.indexOf('-vf') + 1], 'pad=ceil(iw/2)*2:ceil(ih/2)*2');
});

test('dragSection: a file that is only a downloaded part is dragged as it is for its own marks, never re-cut', () => {
    const q = 'av-1080p@10-20';
    assert.equal(dragSection('av-1080p', { start: 1, end: 2 }), null, 'a whole file: cut as usual');
    assert.equal(dragSection(q, { start: 10, end: 20 }), 'same');
    assert.equal(dragSection(q, null), 'same');
    assert.equal(dragSection(q, { start: 12, end: 14 }), 'other');
});

test('a downloaded part is dragged only for its own marks and the tracks it holds', () => {
    const { dragPrefers } = require('../plugin/core/clipprep');
    const part = { start: 10, end: 20 };
    assert.ok(dragPrefers('av-1080p@10-20', part, 'video'));
    assert.ok(dragPrefers('audio-mp3@10-20', part, 'audio'));
    assert.ok(!dragPrefers('audio-mp3@10-20', part));
    assert.ok(!dragPrefers('video-1080p@10-20', part, 'audio'));
    assert.ok(!dragPrefers('av-1080p@10-20', { start: 1, end: 2 }));
    assert.ok(!dragPrefers('av-1080p@10-20', null));
});
