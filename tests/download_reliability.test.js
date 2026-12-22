const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { spawn } = require('child_process');
const { Library } = require('../plugin/core/library');
const { Normalizer, killAll } = require('../plugin/core/normalize');
const { safeName } = require('../plugin/core/playlist');
const { tempSettings, fakeFetch } = require('./helpers');

const URL1 = 'https://cdn.example/a.mp4';
const asset = () => ({
    key: 'pexels:video:7', source: 'pexels', id: '7', kind: 'video', title: 'clip', tags: '', author: 'x',
    thumb: '', duration: 1, license: 'L', credit: false, pageUrl: 'https://p/7',
    variants: [{ quality: '720p', width: 1280, height: 720, url: URL1, ext: 'mp4' }],
});

test('different stems are different jobs, the same stem shares one', async () => {
    const f = fakeFetch({ [URL1]: Buffer.from('bytes') });
    const lib = new Library(tempSettings(), f);
    const dir = require('./helpers').tempDir('dr-');
    const [a, b] = await Promise.all([lib.ensure(asset(), { stem: dir + '/one' }), lib.ensure(asset(), { stem: dir + '/two' })]);
    assert.notEqual(a.path, b.path);
    assert.equal(f.count(URL1), 2);
});

test('a download that stops sending data fails with "stalled"', async () => {
    const stuck = async () => ({
        ok: true, status: 200,
        headers: { get: h => (h === 'content-type' ? 'video/mp4' : null) },
        body: { getReader: () => { let n = 0; return { read: () => (n++ ? new Promise(() => {}) : Promise.resolve({ done: false, value: new Uint8Array(3) })), cancel: async () => {} }; } },
    });
    const lib = new Library(tempSettings(), stuck);
    lib.stallMs = 50;
    await assert.rejects(lib.ensure(asset()), /stalled/);
});

test('safeName is Windows-safe', () => {
    const n = safeName('a'.repeat(119) + ' .x');
    assert.ok(!/[. ]$/.test(n));
    assert.equal(safeName('con'), 'con_');
    assert.equal(safeName('NUL.mp4'), 'NUL_.mp4');
    assert.equal(safeName('Com1 .mix.wav'), 'Com1_.mix.wav');
    assert.equal(safeName('LPT².mp3'), 'LPT²_.mp3');
    assert.equal(safeName('concert.mp3'), 'concert.mp3');
    assert.equal(safeName(''), 'untitled');
    assert.equal(safeName('Übung 東京 🎵'), 'Übung 東京 🎵');
    assert.equal(safeName('a'.repeat(99) + '🎵 x', 100), 'a'.repeat(99), 'an emoji is never cut in half');
});

test('link file extension must look like an extension', () => {
    const { fileAsset } = require('../plugin/core/links');
    const a = fileAsset(new URL('https://x.example/file.mp4:evil'), 'video', '');
    assert.equal(a.variants[0].ext, 'bin');
});

test('aborting stops ffmpeg; killAll ends running children', async () => {
    const n = new Normalizer({ get: () => '' });
    const ctl = new AbortController();
    const p = n.run(process.execPath, ['-e', 'setTimeout(()=>{},1e6)'], ctl.signal);
    setTimeout(() => ctl.abort(), 100);
    await assert.rejects(p);
    const q = n.run(process.execPath, ['-e', 'setTimeout(()=>{},1e6)']);
    setTimeout(() => killAll(), 100);
    await assert.rejects(q);
});
