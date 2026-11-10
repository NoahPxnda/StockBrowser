const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Converter, chooseProfile } = require('../plugin/core/convert');
const { Normalizer } = require('../plugin/core/normalize');
const { tempSettings, tempDir } = require('./helpers');

function haveFfmpeg() {
    try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

test('chooseProfile: explicit choice, Settings default, wrong kind, none', () => {
    const s = { convertVideo: 'dnxhr', convertAudio: '' };
    assert.equal(chooseProfile('video', undefined, s), 'dnxhr');
    assert.equal(chooseProfile('video', 'none', s), '');
    assert.equal(chooseProfile('video', 'mp4', s), 'mp4');
    assert.equal(chooseProfile('audio', 'dnxhr', s), '');
    assert.equal(chooseProfile('audio', undefined, s), '');
    assert.equal(chooseProfile('image', 'mp4', s), '');
});

test('convert: WebM -> DNxHR copy in Converted, original untouched, second run reuses', { skip: !haveFfmpeg() && 'ffmpeg not installed' }, async () => {
    const lib = tempDir();
    const dir = tempDir();
    const src = path.join(dir, 'clip.webm');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-t', '1', '-c:v', 'libvpx', src]);
    const before = fs.readFileSync(src);
    const c = new Converter(new Normalizer(tempSettings()), () => lib);
    const a = await c.convert(src, 'dnxhr');
    assert.match(a.path, /Converted[\\/]clip_dnxhr_[0-9a-f]{8}\.mov$/);
    assert.ok(fs.statSync(a.path).size > 0);
    assert.ok(fs.readFileSync(src).equals(before), 'original unchanged');
    assert.equal((await c.convert(src, 'dnxhr')).reused, true);
});

const stub = () => {
    const calls = [];
    const normalizer = { ffmpeg: async () => 'ffmpeg', run: async (_b, args) => { calls.push(args); fs.writeFileSync(args[args.length - 1], 'x'); } };
    return { calls, normalizer };
};
const vf = args => args[args.indexOf('-vf') + 1];

test('convert args: each setting reaches ffmpeg; defaults keep the old profile arguments', async () => {
    const lib = tempDir(), dir = tempDir();
    const src = path.join(dir, 'a.mp4');
    fs.writeFileSync(src, 'v');
    const { calls, normalizer } = stub();
    const c = new Converter(normalizer, () => lib);
    await c.convert(src, 'mp4');
    assert.equal(vf(calls[0]), 'scale=trunc(iw/2)*2:trunc(ih/2)*2');
    assert.equal(calls[0][calls[0].indexOf('-crf') + 1], '18');
    await c.convert(src, 'mp4', { res: '720', fps: 30, crf: 23 });
    const a = calls[1];
    assert.equal(a[a.indexOf('-crf') + 1], '23');
    assert.match(vf(a), /720.*,fps=30$/);
    await c.convert(src, 'dnxhr');
    assert.equal(vf(calls[2]), 'scale=trunc(iw/2)*2:trunc(ih/2)*2');
    await c.convert(src, 'wav', { rate: 96000, bits: 16 });
    const w = calls[3];
    assert.equal(w[w.indexOf('-ar') + 1], '96000');
    assert.equal(w[w.indexOf('-c:a') + 1], 'pcm_s16le');
    await assert.rejects(() => c.convert(src, 'mp4', { crf: 1 }), /crf/);
});

test('convert identity: settings, source folders and concurrent jobs never share an output', async () => {
    const lib = tempDir(), d1 = tempDir(), d2 = tempDir();
    const s1 = path.join(d1, 'same.mp4'), s2 = path.join(d2, 'same.mp4');
    fs.writeFileSync(s1, 'v'); fs.writeFileSync(s2, 'v');
    const { calls, normalizer } = stub();
    const c = new Converter(normalizer, () => lib);
    const [a, b, a2, other] = await Promise.all([c.convert(s1, 'mp4'), c.convert(s2, 'mp4'), c.convert(s1, 'mp4'), c.convert(s1, 'mp4', { crf: 23 })]);
    assert.equal(a.path, a2.path);
    assert.equal(new Set([a.path, b.path, other.path]).size, 3);
    assert.equal(calls.length, 3, 'the duplicate shared one job');
    assert.equal((await c.convert(s1, 'mp4', { crf: 23 })).reused, true);
});

test('convert failure: the original and an earlier output stay, no part file is left', async () => {
    const lib = tempDir(), dir = tempDir();
    const src = path.join(dir, 'a.mp4');
    fs.writeFileSync(src, 'v');
    const ok = new Converter(stub().normalizer, () => lib);
    const good = await ok.convert(src, 'mp4');
    fs.utimesSync(src, new Date(), new Date(Date.now() + 5000)); // newer original: the copy is stale
    const bad = new Converter({ ffmpeg: async () => 'ffmpeg', run: async (_b, args) => { fs.writeFileSync(args[args.length - 1], 'half'); throw new Error('boom'); } }, () => lib);
    await assert.rejects(() => bad.convert(src, 'mp4'), /boom/);
    assert.equal(fs.readFileSync(src, 'utf8'), 'v');
    assert.equal(fs.readFileSync(good.path, 'utf8'), 'x');
    assert.deepEqual(fs.readdirSync(path.dirname(good.path)).filter(f => f.includes('.part')), []);
});
