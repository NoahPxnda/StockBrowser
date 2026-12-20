const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { LocalMedia } = require('../plugin/core/localmedia');
const { tempSettings, tempDir } = require('./helpers');

// Chunk 324: repeated video duration probes of an unchanged file launch ffmpeg once.
const HEADER = secs => `Input #0, mov,mp4, from 'x.mp4':\n  Duration: 00:00:${String(secs).padStart(2, '0')}.00, start: 0.000000, bitrate: 1 kb/s\n`;
function fixture(reply = HEADER(3)) {
    const file = path.join(tempDir(), 'clip.mp4');
    fs.writeFileSync(file, 'fixture media bytes');
    const media = new LocalMedia(tempSettings(), async () => 'ffmpeg', null);
    const f = { file, media, launches: 0, reply, code: 0, hang: false };
    f.spawnFn = (bin, args) => {
        f.launches++;
        const child = new EventEmitter();
        child.stdout = new PassThrough(); child.stderr = new PassThrough();
        child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
        if (!f.hang) setImmediate(() => { child.stderr.write(f.reply); child.emit('close', f.code); });
        return child;
    };
    return f;
}
const video = f => f.media.inspectAudio(f.file, { spawnFn: f.spawnFn, anyStream: true });
const audio = f => f.media.inspectAudio(f.file, { spawnFn: f.spawnFn });

test('an unchanged video file is probed once', async () => {
    const f = fixture();
    assert.equal((await video(f)).duration, 3);
    assert.equal((await video(f)).duration, 3);
    assert.equal(f.launches, 1);
});

test('a video hit never answers an audio check', async () => {
    const f = fixture();
    await video(f);
    await audio(f);
    assert.equal(f.launches, 2);
});

test('a changed file (same name and size) is probed again', async () => {
    const f = fixture();
    await video(f);
    const t = new Date(Date.now() + 5000);
    fs.utimesSync(f.file, t, t);
    f.reply = HEADER(7);
    assert.equal((await video(f)).duration, 7);
    assert.equal(f.launches, 2);
});

test('failures, silent-header results and deleted files are not cached', async () => {
    const f = fixture('garbage');
    assert.equal((await video(f)).state, 'unavailable');
    assert.equal((await video(f)).state, 'unavailable');
    assert.equal(f.launches, 2);
    f.reply = HEADER(4); await video(f);
    fs.rmSync(f.file);
    assert.equal((await video(f)).state, 'unavailable');
    assert.equal(f.launches, 3);
});

test('a probe whose file changes while running is not cached', async () => {
    const f = fixture();
    const spawn = f.spawnFn;
    f.spawnFn = (...a) => { const c = spawn(...a); const t = new Date(Date.now() + 9000); fs.utimesSync(f.file, t, t); return c; };
    assert.equal((await video(f)).reason, 'changed');
    f.spawnFn = spawn;
    await video(f); await video(f);
    assert.equal(f.launches, 2);
});

test('a cancelled probe is not cached and the cache stays bounded', async () => {
    const f = fixture();
    const ac = new AbortController(); ac.abort();
    assert.equal((await f.media.inspectAudio(f.file, { spawnFn: f.spawnFn, anyStream: true, signal: ac.signal })).reason, 'cancelled');
    assert.equal(f.launches, 0);
    await video(f); await video(f);
    assert.equal(f.launches, 1);
    assert.ok(f.media.videoDurations.size <= 5000);
});

test('a network path is never cached', async () => {
    const f = fixture();
    const unc = '\\\\server\\share\\clip.mp4';
    const real = fs.statSync;
    fs.statSync = p => (p === unc ? real(f.file) : real(p));
    try {
        await f.media.inspectAudio(unc, { spawnFn: f.spawnFn, anyStream: true });
        await f.media.inspectAudio(unc, { spawnFn: f.spawnFn, anyStream: true });
    } finally { fs.statSync = real; }
    assert.equal(f.launches, 2);
});
