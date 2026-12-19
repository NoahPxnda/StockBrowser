// In / out marks on a clip, like in Resolve's Media Pool, plus the player's J K L shuttle and its
// time readout. Used by the panel (app.js) and by the tests (plain Node).
//
// A mark is { in, out } in seconds of the clip; either may be missing (null). Marks sit on frames
// when the clip's frame rate is known, so the part that goes on the timeline is frame-accurate.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.Marks = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const RATES = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60];
    const MAX_SHUTTLE = 8;

    // To the nearest frame (fps unknown: as it is, to the millisecond).
    function snap(t, fps) {
        if (!Number.isFinite(t)) return 0;
        if (!fps) return Math.round(t * 1000) / 1000;
        return Math.round(t * fps) / fps;
    }

    const clamp = (t, dur) => Math.max(0, dur > 0 ? Math.min(t, dur) : t);

    // Setting an in after the out (or an out before the in) drops the other mark, as Resolve does.
    function setIn(mark, t, { dur = 0, fps = 0 } = {}) {
        const at = snap(clamp(t, dur), fps);
        const out = mark && mark.out != null && mark.out > at ? mark.out : null;
        return { in: at, out };
    }

    function setOut(mark, t, { dur = 0, fps = 0 } = {}) {
        const at = snap(clamp(t, dur), fps);
        const inn = mark && mark.in != null && mark.in < at ? mark.in : null;
        return { in: inn, out: at };
    }

    const isSet = mark => !!mark && (mark.in != null || mark.out != null);

    // Drops just one point ('in' or 'out'); the other stays.
    const clearOne = (mark, which) => ({ in: null, out: null, ...(mark || {}), [which]: null });

    // The part for the timeline: { start, end } in seconds; a missing in is the clip's start, a missing
    // out its end. undefined when nothing (or the whole clip) is marked; null when it can't make a
    // part (an in-only mark on a clip of unknown length).
    function toPart(mark, dur) {
        if (!isSet(mark)) return undefined;
        const start = mark.in != null ? mark.in : 0;
        const end = mark.out != null ? mark.out : dur > 0 ? dur : NaN;
        if (!(end > start)) return null;
        // The whole clip marked is no part at all.
        if (start <= 0 && dur > 0 && end >= dur) return undefined;
        return { start, end };
    }

    // The clip's frame rate from the smallest step between shown frames (requestVideoFrameCallback's
    // mediaTime), matched to the usual rates. 0 when it doesn't look like one of them.
    function guessFps(steps) {
        const good = (steps || []).filter(d => d > 0.004 && d < 0.2);
        if (good.length < 3) return 0;
        const step = Math.min(...good);
        const raw = 1 / step;
        let best = 0;
        for (const r of RATES) if (!best || Math.abs(r - raw) < Math.abs(best - raw)) best = r;
        return Math.abs(best - raw) / best < 0.04 ? best : 0;
    }

    // J K L: L plays forward and doubles the speed with each press, J the same backward, K stops.
    // Pressing the other direction first goes back to normal speed that way.
    function shuttle(rate, key) {
        const k = String(key).toLowerCase();
        if (k === 'k') return 0;
        if (k === 'l') return rate > 0 ? Math.min(rate * 2, MAX_SHUTTLE) : 1;
        if (k === 'j') return rate < 0 ? Math.max(rate * 2, -MAX_SHUTTLE) : -1;
        return rate;
    }

    const pad = n => String(n).padStart(2, '0');

    // Video: Resolve-style timecode (00:00:12:04, frames after the last colon). Without a frame rate
    // (sounds): minutes, seconds and hundredths (0:12.40). Hours only when the clip has them.
    function timecode(t, fps) {
        const sec = Math.max(0, Number.isFinite(t) ? t : 0);
        if (fps) {
            const nominal = Math.round(fps);
            const total = Math.round(sec * fps);
            const ff = total % nominal;
            const s = Math.floor(total / nominal);
            return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(ff)}`;
        }
        const cs = Math.round(sec * 100);
        const s = Math.floor(cs / 100);
        const h = Math.floor(s / 3600);
        const m = Math.floor(s / 60) % 60;
        const rest = `${pad(s % 60)}.${pad(cs % 100)}`;
        return h ? `${h}:${pad(m)}:${rest}` : `${m}:${rest}`;
    }

    // Left edge of a card's waveform, measured in the box that holds `mark` (its playline or mark band).
    // The canvas sits inside .audio-face, which may itself be inset in that box.
    function waveLeft(wave, mark) {
        const face = wave.offsetParent;
        return wave.offsetLeft + (face && face !== mark.parentElement ? face.offsetLeft : 0);
    }

    return { snap, setIn, setOut, isSet, clearOne, toPart, guessFps, shuttle, timecode, waveLeft, MAX_SHUTTLE };
});
