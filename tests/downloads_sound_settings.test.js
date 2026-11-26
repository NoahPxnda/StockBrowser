const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');
const { Library, looksLikeHtml } = require('../plugin/core/library');
const { Normalizer, soundSettings, modeKey, SOUND_DEFAULTS } = require('../plugin/core/normalize');
const { firstSoundAt } = require('../plugin/js/loudness');
const { asset: jamendoAsset } = require('../plugin/core/sources/jamendo');
const { tempSettings, tempDir } = require('./helpers');

const MP3 = Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x00', 'latin1'), Buffer.alloc(2000, 7)]);
const PAGE = Buffer.from('<!DOCTYPE html><html><head><title>Jamendo</title></head><body>Please wait</body></html>');

// fetch() stand-in where every reply is labelled text/html, like Jamendo's file server.
function htmlLabelledFetch(routes) {
    const calls = [];
    const fn = async url => {
        calls.push(url);
        const list = routes[url];
        const buf = Array.isArray(list) ? list.shift() : list;
        if (!buf) return { ok: false, status: 404, headers: { get: () => null } };
        return {
            ok: true, status: 200,
            headers: { get: h => ({ 'content-type': 'text/html; charset=utf-8', 'content-length': String(buf.length) })[h.toLowerCase()] ?? null },
            body: { getReader() { let sent = false; return { read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: new Uint8Array(buf) })), cancel: async () => {} }; } },
        };
    };
    fn.calls = calls;
    return fn;
}

const track = over => ({
    id: 123, name: 'Inspiring Cinematic', artist_name: 'X', duration: 60, license_ccurl: 'http://creativecommons.org/licenses/by/3.0/',
    audio: 'https://prod-1.storage.jamendo.com/?trackid=123&format=mp31', audiodownload: 'https://prod-1.storage.jamendo.com/download/track/123/mp32/', ...over,
});

test('an MP3 labelled text/html (Jamendo) is saved, not refused', async () => {
    assert.equal(looksLikeHtml(MP3), false);
    assert.equal(looksLikeHtml(PAGE), true);
    assert.equal(looksLikeHtml(Buffer.from('\n  <html><body>x')), true);
    const a = jamendoAsset(track());
    const fetchFn = htmlLabelledFetch({ [a.variants[0].url]: MP3 });
    const r = await new Library(tempSettings(), fetchFn).ensure(a);
    assert.equal(fs.readFileSync(r.path).subarray(0, 3).toString(), 'ID3');
});

test('a real web page: tries again, then the stream URL, then a clear message', async () => {
    const a = jamendoAsset(track({ id: 124 }));
    assert.equal(a.variants[0].fallbackUrl, track().audio, 'Jamendo gives the stream URL as fallback');
    const { url, fallbackUrl } = a.variants[0];

    const once = htmlLabelledFetch({ [url]: [PAGE, MP3] });
    const r1 = await new Library(tempSettings(), once).ensure(a);
    assert.deepEqual(once.calls, [url, url], 'second try of the same link worked');
    assert.ok(fs.existsSync(r1.path));

    const toStream = htmlLabelledFetch({ [url]: [PAGE, PAGE], [fallbackUrl]: MP3 });
    await new Library(tempSettings(), toStream).ensure(a);
    assert.deepEqual(toStream.calls, [url, url, fallbackUrl]);

    const settings = tempSettings();
    const never = htmlLabelledFetch({ [url]: [PAGE, PAGE], [fallbackUrl]: PAGE });
    await assert.rejects(new Library(settings, never).ensure(a), /Jamendo sent a web page instead of the file.*Try again later/);
    const left = fs.readdirSync(settings.get('libraryDir'), { recursive: true }).filter(f => /\.(mp3|part)$/.test(f));
    assert.deepEqual(left, [], 'no half file left behind');
});

test('Advanced sound numbers: kept in range, defaults keep the old normalized copies', () => {
    assert.deepEqual(soundSettings(undefined), SOUND_DEFAULTS);
    assert.deepEqual(soundSettings({ lufs: -99, truePeak: 3, lra: '', peak: 'x', silenceDb: -30, silenceMin: 0.25 }),
        { lufs: -40, truePeak: 0, lra: 11, peak: -1, silenceDb: -30, silenceMin: 0.3 });
    assert.equal(modeKey('loudness', SOUND_DEFAULTS), 'loudness');
    assert.equal(modeKey('peak', { silenceDb: -40 }), 'peak', 'skip-silence numbers never change the file');
    assert.equal(modeKey('loudness', { lufs: -23 }), 'loudness_i-23_tp-1.5_lra11');
    assert.equal(modeKey('peak', { peak: -3 }), 'peak_-3');
    assert.equal(modeKey('off', { lufs: -23 }), 'off');
});

test('Skip silence level: a lower level finds quieter sound', () => {
    const peaks = [...new Array(30).fill(0), ...new Array(20).fill(12), ...new Array(50).fill(250)];
    assert.equal(firstSoundAt(peaks), 0.49, 'default -24 dB: the soft part counts as silence');
    assert.equal(firstSoundAt(peaks, -30), 0.29, '-30 dB: the soft part is sound');
});

function haveFfmpeg() {
    try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

test('loudness at -23 LUFS with real ffmpeg measures -23 and gets its own copy', { skip: !haveFfmpeg() && 'ffmpeg not installed' }, async () => {
    const settings = tempSettings({ normalizeSounds: 'loudness', soundAdvanced: { ...SOUND_DEFAULTS, lufs: -23 } });
    const dir = tempDir();
    const src = path.join(dir, 'pink.wav');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'anoisesrc=d=8:c=pink:a=0.3', src]);
    const lib = new Library(settings, htmlLabelledFetch({ 'https://x.example/p.wav': fs.readFileSync(src) }));
    const asset = { key: 'x:audio:1', source: 'x', id: '1', kind: 'audio', title: 'pink', duration: 8, variants: [{ quality: 'hq', url: 'https://x.example/p.wav', ext: 'wav' }] };
    const base = await lib.ensure(asset);
    const norm = new Normalizer(settings);
    const key = modeKey('loudness', settings.get('soundAdvanced'));
    const r = await lib.ensureDerived(asset.key, base, key, (i, o) => norm.normalize(i, o, 'loudness'));
    assert.match(r.path, /_norm-loudness_i-23_tp-1\.5_lra11\.wav$/);
    const out = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', r.path, '-af', 'ebur128', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
    const i = Number(/I:\s+(-?[\d.]+) LUFS/.exec(out.slice(out.lastIndexOf('Summary')))[1]);
    assert.ok(Math.abs(i - -23) <= 0.5, `integrated ${i}`);
    assert.equal(lib.status([asset.key], { normalize: key })[asset.key].usePath, r.path);
    assert.equal(lib.status([asset.key], { normalize: 'loudness' })[asset.key].usePath, null, 'the -16 copy is a different one');
});
