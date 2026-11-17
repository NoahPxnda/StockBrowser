const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { prepArgs, prepKey, ClipPrep, dragFile } = require('../plugin/core/clipprep');

test('prepArgs: range, video only, audio only', () => {
    assert.deepEqual(prepArgs('a.mp4', 'o.mov', { start: 2, end: 5 }, 'av'),
        ['-hide_banner', '-y', '-ss', '2', '-i', 'a.mp4', '-t', '3', '-c:a', 'pcm_s16le', '-c:v', 'libx264', '-crf', '16', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', 'o.mov']);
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'prep-'));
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
