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
    assert.equal(a.path, path.join(lib, 'Converted', 'clip_dnxhr.mov'));
    assert.ok(fs.statSync(a.path).size > 0);
    assert.ok(fs.readFileSync(src).equals(before), 'original unchanged');
    assert.equal((await c.convert(src, 'dnxhr')).reused, true);
});
