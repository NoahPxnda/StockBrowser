const test = require('node:test');
const assert = require('node:assert');
const { waveMeter, WAVE_BARS } = require('../plugin/core/localmedia');
const Loudness = require('../plugin/js/loudness');

// The old way: the whole sound in memory.
function peaksOf(s) {
    const step = Math.max(1, Math.floor(s.length / WAVE_BARS));
    const out = Array.from({ length: WAVE_BARS }, (_, b) => s.subarray(b * step, (b + 1) * step).reduce((m, v) => Math.max(m, Math.abs(v)), 0));
    const max = Math.max(...out);
    return out.map(v => (max ? Math.round((v / max) * 255) : 0));
}

test('wave meter: same peaks and loudness as the whole sound, however the bytes are split', () => {
    let seed = 1;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    // empty, shorter than the bars, around the 400 ms window, longer with quiet and silent parts
    for (const n of [0, 1, 159, 3199, 3200, 3201, 4000, 123457]) {
        for (const level of [0, 0.8]) {
            const s = Float32Array.from({ length: n }, (_, i) => (random() - 0.5) * level * (i % 20000 < 9000 ? 1 : 0.02));
            const bytes = Buffer.from(s.buffer);
            const meter = waveMeter();
            for (let at = 0; at < bytes.length;) {
                const len = 1 + Math.floor(random() * 4099); // splits samples across chunks
                meter.push(bytes.subarray(at, at += len));
            }
            assert.deepEqual(meter.result(), { count: n, peaks: peaksOf(s), gainDb: Loudness.gainFor(Loudness.measure([s], 8000)) }, `${n} samples, level ${level}`);
        }
    }
});

test('wave meter: a sound too long to keep sample by sample stays within one step of 255', () => {
    const s = Float32Array.from({ length: 5_000_000 }, (_, i) => Math.sin(i / 7) * (0.2 + 0.7 * Math.abs(Math.sin(i / 400_000))));
    const meter = waveMeter();
    meter.push(Buffer.from(s.buffer));
    const got = meter.result();
    assert.equal(got.gainDb, Loudness.gainFor(Loudness.measure([s], 8000)));
    peaksOf(s).forEach((v, i) => assert.ok(Math.abs(got.peaks[i] - v) <= 1, `bar ${i}: ${got.peaks[i]} instead of ${v}`));
});
