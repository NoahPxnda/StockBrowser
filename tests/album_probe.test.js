const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { LocalMedia } = require('../plugin/core/localmedia');
const { tempDir } = require('./helpers');

function fixture() {
    const file = path.join(tempDir(), 'track.webm');
    fs.writeFileSync(file, 'fixture media bytes');
    const media = new LocalMedia({ get() {} }, async () => 'configured-ffmpeg');
    const children = [], calls = [];
    const spawnFn = (bin, args, opts) => {
        calls.push({ bin, args, opts });
        const child = new EventEmitter();
        child.stderr = new PassThrough(); child.stdout = new PassThrough();
        child.kill = () => { child.killed = true; queueMicrotask(() => child.emit('close', null)); };
        children.push(child);
        return child;
    };
    return { file, media, children, calls, spawnFn };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const header = 'Input #0, matroska,webm, from fixture:\n  Duration: 00:02:03.45, start: 0, bitrate: 100 kb/s\n  Stream #0:0: Audio: opus\nOutput #0, null, to pipe:\n time=00:00:00.00\n';

test('audio inspection reads the input header without writing media and caches only a stable signature', async () => {
    const f = fixture(), before = fs.readFileSync(f.file);
    const pending = f.media.inspectAudio(f.file, { spawnFn: f.spawnFn });
    await tick();
    f.children[0].stderr.write(header);
    f.children[0].emit('close', 0);
    assert.deepEqual(await pending, { state: 'measured', duration: 123.45 });
    assert.deepEqual(await f.media.inspectAudio(f.file, { spawnFn: f.spawnFn }), { state: 'measured', duration: 123.45 });
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].bin, 'configured-ffmpeg');
    assert.deepEqual(f.calls[0].args, ['-hide_banner', '-nostdin', '-i', f.file, '-map', '0:a:0', '-t', '0', '-f', 'null', '-']);
    assert.equal(f.calls[0].opts.windowsHide, true);
    assert.deepEqual(fs.readFileSync(f.file), before);
    fs.appendFileSync(f.file, 'changed');
    const changed = f.media.inspectAudio(f.file, { spawnFn: f.spawnFn });
    await tick();
    f.children[1].stderr.write(header); f.children[1].emit('close', 0);
    await changed;
    assert.equal(f.calls.length, 2);
    const date = new Date(Date.now() + 120000);
    fs.utimesSync(f.file, date, date);
    const retimed = f.media.inspectAudio(f.file, { spawnFn: f.spawnFn });
    await tick(); f.children[2].stderr.write(header); f.children[2].emit('close', 0);
    await retimed;
    assert.equal(f.calls.length, 3, 'mtime alone invalidates the cached header');
});

test('unavailable durations, failed processes and output progress do not become measured evidence', async () => {
    for (const [text, code] of [[header.replace('00:02:03.45', 'N/A'), 0], [header, 1], ['Output #0\n time=00:02:03.45\n', 0], [header.replace('00:02:03.45', '00:00:00.00'), 0]]) {
        const f = fixture(), pending = f.media.inspectAudio(f.file, { spawnFn: f.spawnFn });
        await tick(); f.children[0].stderr.write(text); f.children[0].emit('close', code);
        assert.equal((await pending).state, 'unavailable');
    }
});

test('cancelled and oversized probes kill the process and do not cache a result', async () => {
    for (const kind of ['cancel', 'oversize']) {
        const f = fixture(), controller = new AbortController();
        const pending = f.media.inspectAudio(f.file, { spawnFn: f.spawnFn, signal: controller.signal });
        await tick();
        if (kind === 'cancel') controller.abort(); else f.children[0].stderr.write(Buffer.alloc(65537));
        const result = await pending;
        assert.equal(result.state, 'unavailable');
        assert.equal(result.reason, kind === 'cancel' ? 'cancelled' : 'too-large');
        assert.equal(f.children[0].killed, true);
    }
});

test('a stalled probe stops at the fixed ten-second deadline', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture(), pending = f.media.inspectAudio(f.file, { spawnFn: f.spawnFn });
    await tick();
    t.mock.timers.tick(10000);
    assert.deepEqual(await pending, { state: 'unavailable', reason: 'timeout' });
    assert.equal(f.children[0].killed, true);
});

test('cancellation also stops waiting for tool discovery without starting a late process', async () => {
    const f = fixture(), controller = new AbortController();
    let discovered;
    f.media.ffmpegPath = () => new Promise(resolve => { discovered = resolve; });
    const pending = f.media.inspectAudio(f.file, { spawnFn: f.spawnFn, signal: controller.signal });
    await tick(); controller.abort();
    assert.deepEqual(await pending, { state: 'unavailable', reason: 'cancelled' });
    discovered('late-ffmpeg'); await tick();
    assert.equal(f.calls.length, 0);
});
