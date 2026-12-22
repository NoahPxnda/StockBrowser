// How loud a preview sounds, and how much to turn it up or down so every preview plays at
// about the same level. Used by the panel (playback.js) and by the tests (plain Node).
//
// Loudness is a gated RMS in the spirit of EBU R128 / BS.1770 (no K-weighting): the sound
// is cut into 400 ms windows, near-silent windows are ignored, then windows more than 10 dB
// below the average are ignored too, so a short hit followed by silence isn't judged quiet.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.Loudness = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const TARGET_DB = -20;      // gated RMS that previews are brought to (about -17 LUFS for typical material)
    const MAX_BOOST_DB = 24;
    const MAX_CUT_DB = 30;
    const LIMITER_DB = 6;       // how far the playback limiter may be pushed above full scale

    const toDb = e => (e > 0 ? 10 * Math.log10(e) : -Infinity);

    // channels: Float32Array per channel. Returns { loudDb, peakDb, silent }.
    function measure(channels, sampleRate) {
        const n = channels.length ? channels[0].length : 0;
        let peak = 0;
        const power = new Float32Array(n);
        for (const ch of channels) {
            for (let i = 0; i < n; i++) {
                const v = ch[i];
                power[i] += (v * v) / channels.length;
                const a = v < 0 ? -v : v;
                if (a > peak) peak = a;
            }
        }
        const win = Math.max(1, Math.round(0.4 * sampleRate));
        const hop = Math.max(1, Math.round(0.1 * sampleRate));
        const energies = [];
        if (n <= win) {
            let sum = 0;
            for (let i = 0; i < n; i++) sum += power[i];
            if (n) energies.push(sum / n);
        } else {
            // Running sum so long files stay fast.
            let sum = 0;
            for (let i = 0; i < win; i++) sum += power[i];
            for (let start = 0; start + win <= n; start += hop) {
                energies.push(sum / win);
                for (let i = start; i < start + hop && i + win < n; i++) sum += power[i + win] - power[i];
            }
        }
        return gated(energies, peak);
    }

    // measure() for one channel that arrives sample by sample: the same sums in the same order,
    // holding only the last 400 ms instead of the whole sound.
    function meter(sampleRate) {
        const win = Math.max(1, Math.round(0.4 * sampleRate));
        const hop = Math.max(1, Math.round(0.1 * sampleRate));
        const ring = new Float32Array(win);
        const energies = [];
        let n = 0, sum = 0, peak = 0;
        return {
            push(v) {
                const at = n % win, a = v < 0 ? -v : v;
                if (a > peak) peak = a;
                const p = Math.fround(v * v);
                sum += n < win ? p : p - ring[at];
                ring[at] = p;
                n++;
                if (n >= win && (n - win) % hop === 0) energies.push(sum / win);
            },
            result: () => gated(n > win ? energies : n ? [sum / n] : [], peak),
        };
    }

    function gated(energies, peak) {
        const absGate = Math.pow(10, -70 / 10);
        const audible = energies.filter(e => e > absGate);
        if (!audible.length) return { loudDb: -Infinity, peakDb: toDb(peak * peak), silent: true };
        const avg = audible.reduce((s, e) => s + e, 0) / audible.length;
        const relGate = avg * Math.pow(10, -10 / 10);
        const loud = audible.filter(e => e >= relGate);
        const loudAvg = loud.reduce((s, e) => s + e, 0) / loud.length;
        return { loudDb: toDb(loudAvg), peakDb: toDb(peak * peak), silent: false };
    }

    // Gain in dB for playback. Quiet sounds go up, loud ones down; short spiky sounds are not
    // boosted so far that the limiter would squash them by more than LIMITER_DB.
    function gainFor(m, target = TARGET_DB) {
        if (!m || m.silent || !Number.isFinite(m.loudDb)) return 0;
        let g = target - m.loudDb;
        g = Math.min(g, -1 - m.peakDb + LIMITER_DB);
        return Math.max(-MAX_CUT_DB, Math.min(MAX_BOOST_DB, g));
    }

    // "Skip silence": where the first sound starts, as a fraction of the waveform (peaks: 0-255 bars
    // across the file). A bar counts as sound from levelDb below the loudest bar (default -24 dB, about
    // 6%; at least 8/255). 0 when the sound starts right away (under 2% in) or nothing stands out; a
    // short run-up (one bar) is kept so the attack isn't cut.
    function firstSoundAt(peaks, levelDb = -24) {
        if (!peaks || !peaks.length) return 0;
        let max = 0;
        for (const p of peaks) if (p > max) max = p;
        const floor = Math.max(8, max * Math.pow(10, levelDb / 20));
        if (max < floor) return 0;
        const i = Math.max(0, peaks.findIndex(p => p >= floor) - 1);
        const at = i / peaks.length;
        return at < 0.02 ? 0 : at;
    }

    return { measure, meter, gainFor, firstSoundAt, TARGET_DB };
});
