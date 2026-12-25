const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { applyFilters, looksAiGenerated } = require('../plugin/core/filters');
const { Normalizer } = require('../plugin/core/normalize');
const { Library } = require('../plugin/core/library');
const { tempSettings, tempDir, fakeFetch } = require('./helpers');

const vid = (o = {}) => ({ kind: 'video', title: 'sunset beach', tags: 'sunset, beach', author: 'x', width: 1920, height: 1080, duration: 12, variants: [], ...o });

test('AI detection by tags and text', () => {
    assert.equal(looksAiGenerated(vid({ tags: 'ai generated, woman, female' })), true); // the Pixabay case from the screenshot
    assert.equal(looksAiGenerated(vid({ tags: 'woman, ai, sea' })), true);
    assert.equal(looksAiGenerated(vid({ title: 'Castle made with AI' })), true);
    assert.equal(looksAiGenerated(vid({ tags: 'midjourney, fantasy' })), true);
    assert.equal(looksAiGenerated(vid({ tags: 'airport, runway, firefly, rain' })), false);
    assert.equal(looksAiGenerated(vid({ title: 'Mountain trail', tags: 'trail, aim, mountain' })), false);
});

test('applyFilters', () => {
    const items = [
        vid({ key: 'a' }),
        vid({ key: 'ai', tags: 'ai generated' }),
        vid({ key: 'hd', width: 1280, height: 720, variants: [{ width: 1280, height: 720 }] }),
        vid({ key: 'vert4k', width: 2160, height: 3840 }),
        vid({ key: 'long', duration: 90 }),
        vid({ key: 'cartoon', title: 'cartoon sunset' }),
    ];
    const keys = f => applyFilters(items, f).map(i => i.key);
    assert.deepEqual(keys({ hideAi: true }), ['a', 'hd', 'vert4k', 'long', 'cartoon']);
    assert.deepEqual(keys({ minQuality: '1080p' }), ['a', 'ai', 'vert4k', 'long', 'cartoon']);
    assert.deepEqual(keys({ minQuality: '4k' }), ['vert4k']);
    assert.deepEqual(keys({ maxLength: 30 }), ['a', 'ai', 'hd', 'vert4k', 'cartoon']);
    assert.deepEqual(keys({ exclude: 'Cartoon, 3d' }), ['a', 'ai', 'hd', 'vert4k', 'long']);
    assert.equal(applyFilters(items, {}).length, items.length);
    const paid = [vid({ key: 'free', credit: false }), vid({ key: 'credit', credit: true })];
    assert.deepEqual(applyFilters(paid, { cc0Only: true }).map(i => i.key), ['free']);
    assert.equal(applyFilters(paid, {}).length, 2);
});

function haveFfmpeg() {
    try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

// Peak level in dB (volumedetect prints to stderr).
function measure(file) {
    const r = require('child_process').spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'], { encoding: 'utf8' });
    return Number(/max_volume:\s*(-?[\d.]+) dB/.exec(r.stderr)[1]);
}

test('normalize with real ffmpeg: quiet sound -> peak at -1 dB, then reused', { skip: !haveFfmpeg() && 'ffmpeg not installed' }, async () => {
    const settings = tempSettings({ normalizeSounds: 'peak' });
    const dir = tempDir();
    const quiet = path.join(dir, 'quiet.mp3');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-af', 'volume=-20dB', quiet]);
    assert.ok(measure(quiet) < -15);

    const fetchFn = fakeFetch({ 'https://fs.example/q.mp3': fs.readFileSync(quiet) });
    const lib = new Library(settings, fetchFn);
    const asset = { key: 'freesound:audio:5', source: 'freesound', id: '5', kind: 'audio', title: 'beep', duration: 1, variants: [{ quality: 'hq-mp3', url: 'https://fs.example/q.mp3', ext: 'mp3' }] };
    const base = await lib.ensure(asset);

    const norm = new Normalizer(settings);
    let calls = 0;
    const make = (i, o) => { calls++; return norm.normalize(i, o, 'peak'); };
    const r = await lib.ensureDerived(asset.key, base, 'peak', make);
    assert.match(r.path, /_norm-peak\.wav$/);
    assert.ok(Math.abs(measure(r.path) - -1) < 0.6, `peak ${measure(r.path)}`);
    assert.equal(lib.status([asset.key])[asset.key].usePath, base.path, 'the original goes into Resolve: Resolve normalizes it');

    const again = await lib.ensureDerived(asset.key, base, 'peak', make);
    assert.equal(again.reused, true);
    assert.equal(calls, 1);
    assert.equal(fetchFn.calls.length, 1, 'no second download for the normalized copy');
});

test('loudness mode on a longer sound, falls back to peak on a tiny one', { skip: !haveFfmpeg() && 'ffmpeg not installed' }, async () => {
    const settings = tempSettings();
    const dir = tempDir();
    const long = path.join(dir, 'long.wav');
    const tiny = path.join(dir, 'tiny.wav');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=d=6:a=0.05', long]);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=1000:duration=0.05', '-af', 'volume=-12dB', tiny]);
    const norm = new Normalizer(settings);
    const a = await norm.normalize(long, path.join(dir, 'long_n.wav'), 'loudness');
    assert.ok(a.gainDb > 0, 'quiet noise was turned up');
    const r = require('child_process').spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', path.join(dir, 'long_n.wav'), '-af', 'ebur128', '-f', 'null', '-'], { encoding: 'utf8' });
    const i = Number(/I:\s+(-?[\d.]+) LUFS/.exec(r.stderr.slice(r.stderr.lastIndexOf('Summary')))[1]);
    assert.ok(Math.abs(i - -16) < 1.5, `integrated ${i}`);

    await norm.normalize(tiny, path.join(dir, 'tiny_n.wav'), 'loudness');
    assert.ok(fs.existsSync(path.join(dir, 'tiny_n.wav')));
});

test('missing ffmpeg gives a clear message', async () => {
    const settings = tempSettings({ ffmpegPath: 'C:\\nope\\ffmpeg.exe' });
    const norm = new Normalizer(settings, async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); });
    await assert.rejects(norm.ffmpeg(), /needs ffmpeg/);
});

test('ffmpeg install uses the matching WinGet package and verifies it can run', async () => {
    let installed = false;
    const norm = new Normalizer(tempSettings(), async () => {
        if (!installed) throw new Error('ffmpeg not found');
    });
    let calls = 0;
    const install = async (exe, args) => {
        calls++;
        assert.equal(exe, 'winget.exe');
        assert.deepEqual(args.slice(0, 4), ['install', '--id', 'Gyan.FFmpeg', '--exact']);
        assert.ok(args.includes('--no-upgrade'));
        installed = true;
    };
    await norm.installFfmpeg(install);
    assert.equal((await norm.status()).ok, true);
    await norm.installFfmpeg(install);
    assert.equal(calls, 1);

    installed = false;
    norm.bin = null;
    await assert.rejects(norm.installFfmpeg(async () => {}), /could not find ffmpeg/i);
    await assert.rejects(norm.installFfmpeg(async () => { throw Object.assign(new Error(), { code: 'ENOENT' }); }), /WinGet is unavailable/);
});

test('shape filter uses the known size, for any site', () => {
    const items = [
        vid({ key: 'wide' }),
        vid({ key: 'tall', width: 1080, height: 1920 }),
        vid({ key: 'sq', width: 1000, height: 1030 }),
        vid({ key: 'fromVariant', width: 0, height: 0, variants: [{ width: 600, height: 900 }] }),
        vid({ key: 'unknown', width: 0, height: 0 }),
        { kind: 'audio', key: 'snd' },
    ];
    const keys = orientation => applyFilters(items, { orientation }).map(i => i.key);
    assert.deepEqual(keys('landscape'), ['wide', 'unknown', 'snd']);
    assert.deepEqual(keys('portrait'), ['tall', 'fromVariant', 'unknown', 'snd']);
    assert.deepEqual(keys('square'), ['sq', 'unknown', 'snd']);
});

test('results that look AI-generated are marked so the details can show an AI tag', () => {
    const { applyFilters } = require('../plugin/core/filters');
    const [ai, plain] = applyFilters([{ title: 'Castle, midjourney', tags: '' }, { title: 'Castle', tags: 'stone, tower' }], { hideAi: false });
    assert.equal(ai.aiGenerated, true);
    assert.equal(plain.aiGenerated, undefined);
});

test('normalized sound replaces the download: one file on disk, no second download', async () => {
    const lib = new Library(tempSettings({ normalizeSounds: 'peak' }), fakeFetch({ 'https://fs.example/q.mp3': Buffer.from('mp3') }));
    const asset = { key: 'freesound:audio:6', source: 'freesound', id: '6', kind: 'audio', title: 'beep', duration: 1, variants: [{ quality: 'hq-mp3', url: 'https://fs.example/q.mp3', ext: 'mp3' }] };
    const base = await lib.ensure(asset);
    const made = await lib.ensureDerived(asset.key, base, 'peak', (i, o) => { fs.writeFileSync(o, 'wav'); });
    const kept = lib.replaceWithDerived(asset.key, base, 'peak');
    assert.equal(kept, made.path);
    assert.equal(fs.existsSync(base.path), false);
    assert.equal(lib.status([asset.key], { normalize: 'peak' })[asset.key].usePath, made.path);
    assert.equal(lib.status([asset.key])[asset.key].path, made.path);
    const again = await lib.ensure(asset);
    assert.equal(again.reused, true);
    assert.equal(again.path, made.path);
});

test('a sound already used in a project keeps its file when a normalized copy is made', async () => {
    const lib = new Library(tempSettings({ normalizeSounds: 'peak' }), fakeFetch({ 'https://fs.example/u.mp3': Buffer.from('mp3') }));
    const asset = { key: 'freesound:audio:7', source: 'freesound', id: '7', kind: 'audio', title: 'boop', duration: 1, variants: [{ quality: 'hq-mp3', url: 'https://fs.example/u.mp3', ext: 'mp3' }] };
    const base = await lib.ensure(asset);
    lib.markUsed(asset.key, { id: 'p1', name: 'Film' });
    const made = await lib.ensureDerived(asset.key, base, 'peak', (i, o) => { fs.writeFileSync(o, 'wav'); });
    assert.equal(lib.replaceWithDerived(asset.key, base, 'peak'), null);
    assert.equal(fs.existsSync(base.path), true, 'the project still points at the download');
    assert.equal(fs.existsSync(made.path), true);
    assert.equal(lib.status([asset.key])[asset.key].path, base.path);
});

test('the frame-rate filter keeps the ticked rates, and drops videos of unknown rate', () => {
    const { applyFilters } = require('../plugin/core/filters');
    const items = [23.976, 24, 25, 29.97, 59.94, 60, 120, 0, undefined].map(fps => ({ kind: 'video', fps }));
    const rates = f => applyFilters(items, { fps: f }).map(a => a.fps);
    assert.deepStrictEqual(rates('24'), [23.976, 24]);
    assert.deepStrictEqual(rates('30'), [29.97]);
    assert.deepStrictEqual(rates('60'), [59.94, 60, 120]);
    assert.deepStrictEqual(rates('24,60'), [23.976, 24, 59.94, 60, 120]);
    assert.strictEqual(rates('').length, items.length);
});
