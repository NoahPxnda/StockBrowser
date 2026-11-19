const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Converter, chooseProfile } = require('../plugin/core/convert');
const { Conversions } = require('../plugin/core/conversions');
const { Normalizer } = require('../plugin/core/normalize');
const { tempSettings, tempDir } = require('./helpers');

// A converter with its own conversions store (what main.js builds).
const converter = (normalizer, lib, extra = {}) => {
    const data = tempDir();
    return new Converter(normalizer, () => lib, { conversions: new Conversions(() => data), ...extra });
};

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
    const c = converter(new Normalizer(tempSettings()), lib);
    const a = await c.convert(src, 'dnxhr');
    assert.match(a.path, /Converted[\\/]clip_converted\.mov$/);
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
    const c = converter(normalizer, lib);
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
    const c = converter(normalizer, lib);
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
    const data = tempDir();
    const conversions = new Conversions(() => data);
    const ok = converter(stub().normalizer, lib, { conversions });
    const good = await ok.convert(src, 'mp4');
    fs.utimesSync(src, new Date(), new Date(Date.now() + 5000)); // newer original: the copy is stale
    const bad = converter({ ffmpeg: async () => 'ffmpeg', run: async (_b, args) => { fs.writeFileSync(args[args.length - 1], 'half'); throw new Error('boom'); } }, lib, { conversions });
    await assert.rejects(() => bad.convert(src, 'mp4'), /boom/);
    assert.equal(fs.readFileSync(src, 'utf8'), 'v');
    assert.equal(fs.readFileSync(good.path, 'utf8'), 'x');
    assert.deepEqual(fs.readdirSync(path.dirname(good.path)).filter(f => f.includes('.part')), []);
});

const names = list => list.map(r => path.basename(r.path));

test('names: <original>_converted, then the profile, then a number; a repeat is reused', async () => {
    const lib = tempDir(), d1 = tempDir(), d2 = tempDir(), d3 = tempDir();
    const a = path.join(d1, 'rain.mp3'), b = path.join(d2, 'rain.mp3'), c3 = path.join(d3, 'rain.mp3');
    for (const f of [a, b, c3]) fs.writeFileSync(f, 'a');
    const { calls, normalizer } = stub();
    const c = converter(normalizer, lib);
    const out = [await c.convert(a, 'wav'), await c.convert(b, 'wav'), await c.convert(c3, 'wav')];
    assert.deepEqual(names(out), ['rain_converted.wav', 'rain_converted_wav.wav', 'rain_converted_wav_2.wav']);
    assert.ok(out.every(r => path.dirname(r.path) === path.join(lib, 'Converted')));
    const again = await c.convert(b, 'wav');
    assert.deepEqual([path.basename(again.path), again.reused], ['rain_converted_wav.wav', true]);
    assert.equal(calls.length, 3);
});

test('names: a file already there that this app did not make is never overwritten', async () => {
    const lib = tempDir(), dir = tempDir();
    const src = path.join(dir, 'rain.mp3');
    fs.writeFileSync(src, 'a');
    fs.mkdirSync(path.join(lib, 'Converted'));
    const mine = path.join(lib, 'Converted', 'rain_converted.wav');
    fs.writeFileSync(mine, 'not made by the converter');
    const r = await converter(stub().normalizer, lib).convert(src, 'wav');
    assert.equal(path.basename(r.path), 'rain_converted_wav.wav');
    assert.equal(fs.readFileSync(mine, 'utf8'), 'not made by the converter');
});

test('names: an earlier copy (hash name from before) is found again, not remade', async () => {
    const lib = tempDir(), dir = tempDir(), data = tempDir();
    const src = path.join(dir, 'rain.mp3');
    fs.writeFileSync(src, 'a');
    const old = path.join(lib, 'Converted', 'rain_wav_8a3f21bc.wav');
    fs.mkdirSync(path.dirname(old));
    fs.writeFileSync(old, 'old');
    fs.utimesSync(old, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    const conversions = new Conversions(() => data);
    conversions.record(old, { source: src, key: 'k', profile: 'wav' }, { id: 'P1' });
    const { calls, normalizer } = stub();
    const r = await converter(normalizer, lib, { conversions }).convert(src, 'wav');
    assert.deepEqual([r.path, r.reused, calls.length], [old, true, 0]);
});

test('beside: the copy is made next to the original and recorded as beside', async () => {
    const lib = tempDir(), dir = tempDir(), data = tempDir();
    const src = path.join(dir, 'rain.mp3');
    fs.writeFileSync(src, 'a');
    const conversions = new Conversions(() => data);
    const r = await converter(stub().normalizer, lib, { conversions, saveTo: () => 'beside' }).convert(src, 'wav');
    assert.deepEqual([r.path, r.beside, !!r.fellBack], [path.join(dir, 'rain_converted.wav'), true, false]);
    assert.equal(conversions.read().files[r.path].beside, true);
    assert.ok(!fs.existsSync(path.join(lib, 'Converted')), 'nothing in the library');
});

test('beside: an original in a folder that cannot be written falls back to <library>/Converted', async () => {
    const lib = tempDir();
    const src = path.join(tempDir(), 'gone', 'rain.mp3'); // its folder does not exist (drive gone)
    const r = await converter(stub().normalizer, lib, { saveTo: () => 'beside' }).convert(src, 'wav');
    assert.equal(r.path, path.join(lib, 'Converted', 'rain_converted.wav'));
    assert.deepEqual([r.beside, r.fellBack], [false, path.dirname(src)]);
});
