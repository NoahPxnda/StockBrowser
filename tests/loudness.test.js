const test = require('node:test');
const assert = require('node:assert');
const { measure, gainFor, TARGET_DB } = require('../plugin/js/loudness');

const SR = 48000;

function sine(seconds, amp, freq = 440) {
    const a = new Float32Array(Math.round(seconds * SR));
    for (let i = 0; i < a.length; i++) a[i] = amp * Math.sin((2 * Math.PI * freq * i) / SR);
    return a;
}

function concat(...parts) {
    const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
}

const db = x => 20 * Math.log10(x);

test('a sine is measured at its RMS level', () => {
    const m = measure([sine(2, 0.5)], SR);
    assert.ok(Math.abs(m.loudDb - db(0.5 / Math.SQRT2)) < 0.1, `got ${m.loudDb}`);
    assert.ok(Math.abs(m.peakDb - db(0.5)) < 0.1);
});

test('quiet and loud previews end up at the same level', () => {
    const quiet = measure([sine(2, 0.01)], SR);
    const loud = measure([sine(2, 0.9)], SR);
    const qAfter = quiet.loudDb + gainFor(quiet);
    const lAfter = loud.loudDb + gainFor(loud);
    assert.ok(gainFor(quiet) > 15, 'quiet one turned up');
    assert.ok(gainFor(loud) < -3, 'loud one turned down');
    assert.ok(Math.abs(qAfter - TARGET_DB) < 0.5 && Math.abs(lAfter - TARGET_DB) < 0.5, `${qAfter} / ${lAfter}`);
});

test('silence after a short hit does not make it count as quiet', () => {
    const hit = concat(sine(0.5, 0.5), new Float32Array(SR * 4));
    const alone = measure([sine(0.5, 0.5)], SR);
    const padded = measure([hit], SR);
    // Windows that only partly cover the hit read a bit lower; within 2 dB is inaudible as a level jump.
    assert.ok(Math.abs(padded.loudDb - alone.loudDb) < 2, `${padded.loudDb} vs ${alone.loudDb}`);
});

test('spiky sounds are not boosted into heavy limiting', () => {
    // A click: full-scale peak, tiny RMS.
    const click = new Float32Array(SR);
    click[100] = 1; click[101] = -1;
    const m = measure([click], SR);
    const g = gainFor(m);
    assert.ok(m.peakDb + g <= 5 + 1e-9, `peak would land at ${m.peakDb + g} dB`);
});

test('silence and stereo', () => {
    assert.equal(gainFor(measure([new Float32Array(SR)], SR)), 0);
    const st = measure([sine(1, 0.5), sine(1, 0.5)], SR);
    assert.ok(Math.abs(st.loudDb - measure([sine(1, 0.5)], SR).loudDb) < 0.01, 'same level in both channels = same as mono');
    assert.ok(gainFor(measure([sine(2, 0.00001)], SR)) <= 24, 'boost is capped');
});

test('skip silence: start of the first sound from the waveform', () => {
    const { firstSoundAt } = require('../plugin/js/loudness');
    const bars = n => new Array(n).fill(0);
    // 25 silent bars of 100, then sound: starts one bar early (24 %).
    const late = [...bars(25), ...new Array(75).fill(200)];
    assert.equal(firstSoundAt(late), 0.24);
    // Starts right away, or a tiny run-up: no skip.
    assert.equal(firstSoundAt(new Array(100).fill(120)), 0);
    assert.equal(firstSoundAt([...bars(1), ...new Array(99).fill(120)]), 0);
    // Faint hiss (under 6 % of the loudest bar) counts as silence.
    assert.equal(firstSoundAt([...new Array(40).fill(5), ...new Array(60).fill(250)]), 0.39);
    // All silent / no waveform: play from the start.
    assert.equal(firstSoundAt(bars(100)), 0);
    assert.equal(firstSoundAt(null), 0);
});
