// The Custom Randomizer's clip picker: random lengths from random videos, never the same footage twice. Pure and browser-safe (window.StockRandomPicker).
(function (exports) {
    const MAX_CLIPS = 10000;
    // "90", "1:30" or "1:02:03" as seconds; NaN when it is none of these.
    function secs(text) {
        const p = String(text).trim().split(':').map(x => (x.trim() === '' ? NaN : Number(x)));
        if (p.length > 3 || p.some(x => !(x >= 0 && x < Infinity)) || p.slice(1).some(x => x >= 60)) return NaN;
        return p.reduce((a, x) => a * 60 + x, 0);
    }
    const whole = (a, b, random) => a + Math.floor(random() * (b - a + 1));
    function freeGaps(used, total, min) {
        const gaps = [];
        let at = 0;
        for (const [a, b] of [...used].sort((x, y) => x[0] - y[0])) {
            if (a - at >= min) gaps.push([at, a]);
            at = Math.max(at, b);
        }
        if (total - at >= min) gaps.push([at, total]);
        return gaps;
    }
    // A random start for `len` frames in a video of `total` frames, clear of the used [start, end) ranges; null when none is left.
    function freeSpot(used, total, len, random) {
        const gaps = freeGaps(used, total, len);
        let pick = random() * gaps.reduce((sum, [a, b]) => sum + b - a - len + 1, 0);
        for (const [a, b] of gaps) {
            pick -= b - a - len + 1;
            if (pick < 0) return whole(a, b - len, random);
        }
        return null;
    }
    // files: [{ key, frames }]. used: Map file -> its used ranges.
    function pick(files, used, len, random) {
        const left = [...files];
        while (left.length) {
            const n = whole(0, left.length - 1, random), file = left[n];
            const start = freeSpot(used.get(file) || [], file.frames, len, random);
            if (start !== null) return { file, start, len };
            left[n] = left[left.length - 1];
            left.pop();
        }
        return null;
    }
    const take = (used, s) => { if (used.has(s.file)) used.get(s.file).push([s.start, s.start + s.len]); else used.set(s.file, [[s.start, s.start + s.len]]); };
    function clipLength(left, min, max, available, random) {
        const upper = Math.min(left, max, available);
        const target = Math.min(left, upper + (Math.floor(left / min) - 1) * max);
        const len = target <= upper ? target : whole(min, upper, random);
        const tail = target - len;
        if (Math.ceil(tail / max) <= Math.floor(tail / min)) return len;
        // Fit the remainder into whole clips even when the requested total is unattainable.
        const count = Math.ceil((target - upper) / max);
        return Math.max(target - count * max, Math.min(len, target - count * min));
    }
    // Clips of min to max frames until `total` frames are filled or no footage is left.
    function makeMix(files, { min, max, total }, random = Math.random) {
        const list = [], used = new Map();
        let at = 0;
        while (total - at >= min && list.length < MAX_CLIPS) {
            const left = total - at;
            const len = clipLength(left, min, max, max, random);
            let s = pick(files, used, len, random);
            if (!s) {
                let available = 0;
                for (const file of files) {
                    for (const [a, b] of freeGaps(used.get(file) || [], file.frames, min)) available = Math.max(available, b - a);
                }
                if (available < min) break;
                s = pick(files, used, clipLength(left, min, max, available, random), random);
            }
            if (!s) break;
            take(used, s);
            list.push(s);
            at += s.len;
        }
        return { list, len: at };
    }
    // Another clip of the same length for place i, away from everything in the mix (its own footage too); null when nothing is left.
    function swap(files, list, i, random = Math.random) {
        const used = new Map();
        for (const s of list) take(used, s);
        return pick(files, used, list[i].len, random);
    }
    Object.assign(exports, { secs, makeMix, swap });
})(typeof module === 'object' ? module.exports : (window.StockRandomPicker = {}));
