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
