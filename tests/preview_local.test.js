const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { LocalMedia, WAVE_BARS } = require('../plugin/core/localmedia');
const { tempDir } = require('./helpers');

// Chunk 86: a Library card whose file is already on disk reads that file's waveform; it never
// fetches the site preview (the 60 s timeout). A genuine site result still fetches its preview.
function haveFfmpeg() {
    try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

const settingsFor = dir => ({ file: path.join(dir, 'settings.json'), get: key => (key === 'libraryDir' ? dir : undefined) });

test('a local item reads its own waveform and never fetches the preview', { skip: !haveFfmpeg() && 'ffmpeg not installed' }, async () => {
    const dir = tempDir();
    const file = path.join(dir, 'hit.wav');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=1', file]);
    const lm = new LocalMedia(settingsFor(dir), async () => 'ffmpeg', null);
    let fetches = 0;
    const w = await lm.cardWave('folders:audio:1', file, async () => { fetches += 1; return null; });
    assert.equal(w.peaks.length, WAVE_BARS, 'the local file gives a waveform');
    assert.equal(fetches, 0, 'no network preview for a downloaded file');
});

test('without ffmpeg a local item still never fetches the preview', async () => {
    const dir = tempDir();
    const file = path.join(dir, 'x.wav');
    fs.writeFileSync(file, 'not audio');
    const lm = new LocalMedia(settingsFor(dir), async () => { throw new Error('ffmpeg not found'); }, null);
    let fetches = 0;
    assert.equal(await lm.cardWave('folders:audio:2', file, async () => { fetches += 1; return Buffer.from('x'); }), null);
    assert.equal(fetches, 0);
});

test('a genuine site result still fetches its preview', { skip: !haveFfmpeg() && 'ffmpeg not installed' }, async () => {
    const dir = tempDir();
    const mp3 = path.join(dir, 'p.mp3');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', mp3]);
    const lm = new LocalMedia(settingsFor(dir), async () => 'ffmpeg', null);
    let fetches = 0;
    const w = await lm.cardWave('freesound:audio:3', null, async () => { fetches += 1; return fs.readFileSync(mp3); });
    assert.equal(w.peaks.length, WAVE_BARS);
    assert.equal(fetches, 1, 'a site result fetches its preview once');
});

// Chunk 87: the same sound downloaded earlier already has a preview measurement. Opening the
// Library must reuse it instead of decoding the full local file again (one ffmpeg run per card).
test('a cached preview measurement is reused instead of decoding the local file', { skip: !haveFfmpeg() && 'ffmpeg not installed' }, async () => {
    const dir = tempDir();
    const mp3 = path.join(dir, 'p.mp3');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', mp3]);
    const lm = new LocalMedia(settingsFor(dir), async () => 'ffmpeg', null);
    const key = 'folders:audio:cached';
    const bytes = fs.readFileSync(mp3);
    const first = await lm.previewWave(key, async () => bytes);
    assert.equal(first.peaks.length, WAVE_BARS, 'the site measurement exists');
    let localDecodes = 0;
    const wave = lm.wave.bind(lm);
    lm.wave = (...args) => { localDecodes += 1; return wave(...args); };
    const w = await lm.cardWave(key, mp3, async () => { throw new Error('network fetch must not happen'); });
    assert.deepEqual(w, first, 'the cached preview measurement is returned');
    assert.equal(localDecodes, 0, 'no local decode when the preview measurement already exists');
});
