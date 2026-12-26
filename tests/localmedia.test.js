const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { LocalMedia, WAVE_BARS } = require('../plugin/core/localmedia');
const { Normalizer } = require('../plugin/core/normalize');
const { tempSettings, tempDir } = require('./helpers');

function haveFfmpeg() {
    try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

test('files on disk: waveform, loudness and thumbnail made in the background, then cached', { skip: !haveFfmpeg() && 'ffmpeg not installed' }, async () => {
    const settings = tempSettings();
    const dir = tempDir();
    const quiet = path.join(dir, 'quiet hit [dQw4w9WgXcQ].wav');
    const clip = path.join(dir, 'clip.mp4');
    // A hit that fades out: loud start, quiet end.
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=2', '-af', 'volume=-20dB,afade=t=out:st=0.2:d=1.8', quiet]);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=25', '-t', '2', clip]);
    const n = new Normalizer(settings);
    let runs = 0;
    const lm = new LocalMedia(settings, () => { runs++; return n.ffmpeg(); }, null);

    const w = await lm.wave(quiet);
    assert.equal(w.peaks.length, WAVE_BARS);
    assert.ok(w.peaks[0] > w.peaks[WAVE_BARS - 1], 'the fade shows in the picture');
    assert.ok(w.gainDb > 5, `quiet file is turned up (${w.gainDb})`);
    const again = await new LocalMedia(settings, () => { runs++; return n.ffmpeg(); }, null).wave(quiet);
    assert.deepEqual(again, w, 'read back from the cache on disk');
    assert.equal(runs, 1, 'ffmpeg ran once');

    const t = await lm.thumb(clip, 'video');
    assert.ok(t && fs.statSync(t).size < 60000, 'a small JPEG');
    assert.equal(await lm.thumb(clip, 'video'), t);
});

test('site previews: decoded from the fetched bytes, fetched once', { skip: !haveFfmpeg() && 'ffmpeg not installed' }, async () => {
    const settings = tempSettings();
    const mp3 = path.join(tempDir(), 'p.mp3');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', mp3]);
    const n = new Normalizer(settings);
    let fetches = 0;
    const get = async () => { fetches++; return fs.readFileSync(mp3); };
    const lm = new LocalMedia(settings, () => n.ffmpeg(), null);
    const w = await lm.previewWave('freesound:audio:1', get);
    assert.equal(w.peaks.length, WAVE_BARS);
    assert.ok(Number.isFinite(w.gainDb));
    assert.deepEqual(await new LocalMedia(settings, () => n.ffmpeg(), null).previewWave('freesound:audio:1', get), w);
    assert.equal(fetches, 1);
    assert.equal(await lm.previewWave('freesound:audio:2', async () => null), null, 'no preview, no waveform');
});

test('no ffmpeg: no waveform, no crash', async () => {
    const lm = new LocalMedia(tempSettings(), async () => { throw new Error('ffmpeg not found'); }, null);
    const f = path.join(tempDir(), 'x.wav');
    fs.writeFileSync(f, 'not audio');
    assert.equal(await lm.wave(f), null);
});

test('tags read earlier come back from one file after a restart', () => {
    const settings = tempSettings();
    const dir = tempDir();
    const files = Array.from({ length: 50 }, (_, i) => { const f = path.join(dir, `s${i}.wav`); fs.writeFileSync(f, `x${i}`); return f; });
    const never = async () => { throw new Error('no ffmpeg'); };
    const first = new LocalMedia(settings, never, null);
    // Legacy cache: one <sig>.tags.json per sound (also covers migration).
    const cache = first.cacheDir();
    const crypto = require('crypto');
    for (const f of files) {
        const st = fs.statSync(f);
        const sig = crypto.createHash('sha1').update(`${f.toLowerCase()}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 20);
        fs.writeFileSync(path.join(cache, `${sig}.tags.json`), JSON.stringify({ title: path.basename(f) }));
    }
    const reads = (lm) => {
        const orig = fs.readFileSync; let n = 0;
        fs.readFileSync = function (...a) { n++; return orig.apply(this, a); };
        try { return { out: files.map(f => lm.cachedTags(f)), n: () => n }; } finally { fs.readFileSync = orig; }
    };
    const a = reads(first);
    a.out.forEach((t, i) => assert.equal(t.title, `s${i}.wav`));
    first.flushTags();
    for (const n of fs.readdirSync(cache)) if (n.endsWith('.tags.json')) fs.unlinkSync(path.join(cache, n));
    const second = new LocalMedia(settings, never, null);
    const b = reads(second);
    assert.deepEqual(b.out, a.out);
    assert.ok(b.n() <= 1, `read ${b.n()} files`);
});

test('cachedTags stats a file once however often it is asked', () => {
    const lm = new LocalMedia(tempSettings(), async () => { throw new Error('no ffmpeg'); }, null);
    const dir = tempDir(); const f = path.join(dir, 'a.wav'); fs.writeFileSync(f, 'x');
    const orig = fs.statSync; let n = 0;
    fs.statSync = function (p, ...a) { if (p === f) n++; return orig.call(this, p, ...a); };
    try { lm.cachedTags(f); lm.cachedTags(f); lm.cachedTags(f); } finally { fs.statSync = orig; }
    assert.equal(n, 1);
});

test('thumbnails never wait behind busy sound decoding', async () => {
    const lm = new LocalMedia(tempSettings());
    const stuck = [];
    for (let i = 0; i < 3; i++) lm.once(`w${i}`, () => new Promise(res => stuck.push(res)));
    const thumb = await Promise.race([lm.once('t1', async () => 'thumb', 'thumb'), new Promise(r => setTimeout(() => r('waited'), 200))]);
    assert.equal(thumb, 'thumb');
    for (const res of stuck) res();
});

test('a second pass over more than 5,000 unchanged audio files reads no file data again', () => {
    const dir = tempDir();
    const lm = new LocalMedia(tempSettings(), async () => { throw new Error('no ffmpeg'); }, null);
    const files = Array.from({ length: 5100 }, (_, i) => path.join(dir, `${i}.mp3`));
    for (const f of files) fs.writeFileSync(f, '');
    const pass = () => files.forEach(f => lm.cachedTags(f));
    pass();
    const real = { statSync: fs.statSync, readFileSync: fs.readFileSync };
    let reads = 0;
    for (const name of Object.keys(real)) fs[name] = (...args) => { reads++; return real[name](...args); };
    try { pass(); } finally { Object.assign(fs, real); }
    assert.equal(reads, 0);
});

test('parseFps reads the video stream and restores the exact NTSC rate', () => {
    const { parseFps } = require('../plugin/core/localmedia');
    const video = rate => `Input #0, mov\n  Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1920x1080, 8000 kb/s, ${rate} fps, ${rate} tbr, 30k tbn (default)\n`;
    assert.equal(parseFps(video('23.98')), 24000 / 1001);
    assert.equal(parseFps(video('25')), 25);
    assert.equal(parseFps(video('59.94')), 60000 / 1001);
    assert.equal(parseFps('  Stream #0:1: Video: mjpeg, yuvj420p, 600x600, 90k tbr (attached pic)\n' + video('30')), 30);
    assert.equal(parseFps('  Stream #0:0: Video: png, 600x600, 90k tbr, 90k tbn (attached pic)'), 0);
    assert.equal(parseFps('Input #0, mp3\n  Stream #0:0: Audio: mp3'), 0);
});

test('read frame rates are stored and survive a restart; an unfinished read is not stored', async () => {
    const { EventEmitter } = require('node:events');
    const { LocalMedia } = require('../plugin/core/localmedia');
    const dir = tempDir();
    const settings = { file: path.join(dir, 'settings.json'), get: () => '' };
    const file = path.join(dir, 'a.mp4'), other = path.join(dir, 'b.mp4');
    fs.writeFileSync(file, 'x'); fs.writeFileSync(other, 'y');
    const ffmpeg = text => () => {
        const p = new EventEmitter();
        p.stderr = new EventEmitter(); p.kill = () => {};
        setImmediate(() => { p.stderr.emit('data', Buffer.from(text)); p.emit('close', 1); });
        return p;
    };
    const media = new LocalMedia(settings, async () => 'ffmpeg');
    assert.equal(media.cachedFps(file), null);
    assert.equal(await media.readFps(file, { spawnFn: ffmpeg('Input #0\n  Stream #0:0: Video: h264, 25 fps') }), 25);
    assert.equal(await media.readFps(other, { spawnFn: ffmpeg('b.mp4: Permission denied') }), null);
    media.flushFps();
    const again = new LocalMedia(settings, async () => 'ffmpeg');
    assert.deepEqual([again.cachedFps(file), again.cachedFps(other)], [25, null]);
    fs.writeFileSync(file, 'a replacement at the same path');
    assert.equal(media.cachedFps(file), null);
    assert.equal(again.cachedFps(file), null);
    assert.equal(await media.readFps(file, { spawnFn: ffmpeg('Input #0\n  Stream #0:0: Video: h264, 60 fps') }), 60);
    assert.equal(media.cachedFps(file), 60);
    fs.unlinkSync(file);
    assert.equal(media.cachedFps(file), null);
    media.flushFps();
});

test('a long reading pass saves the frame-rate index while it runs', async t => {
    const { EventEmitter } = require('node:events');
    const { LocalMedia } = require('../plugin/core/localmedia');
    const dir = tempDir();
    const settings = { file: path.join(dir, 'settings.json'), get: () => '' };
    const media = new LocalMedia(settings, async () => 'ffmpeg');
    const ffmpeg = () => {
        const p = new EventEmitter();
        p.stderr = new EventEmitter(); p.kill = () => {};
        setImmediate(() => { p.stderr.emit('data', Buffer.from('Input #0\n  Stream #0:0: Video: h264, 25 fps')); p.emit('close', 1); });
        return p;
    };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    for (const name of ['a.mp4', 'b.mp4', 'c.mp4']) {
        fs.writeFileSync(path.join(dir, name), name);
        await media.readFps(path.join(dir, name), { spawnFn: ffmpeg });
        t.mock.timers.tick(1500);
    }
    assert.equal(fs.existsSync(path.join(media.cacheDir(), 'fps-index.json')), true);
});
