// Justified rows for image-first tabs (chunk 216): every full row fills the width, tiles keep their
// real shape, the last row keeps the target height unless maxLast lets it grow. Pure, so the panel loads it as a plain script
// (window.StockJustify) and the tests require() it.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockJustify = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const ratioOf = r => (Number(r) > 0 && Number.isFinite(Number(r)) ? Number(r) : 1);

    // ratios = width / height of each tile -> [{ start, end, height }] (end exclusive).
    function rows(ratios, width, targetHeight, gap, maxLast = 1) {
        const out = [];
        let start = 0, sum = 0;
        for (let i = 0; i < ratios.length; i++) {
            sum += ratioOf(ratios[i]);
            const n = i - start + 1;
            if (sum * targetHeight + gap * (n - 1) >= width) {
                out.push({ start, end: i + 1, height: Math.max(1, (width - gap * (n - 1)) / sum) });
                start = i + 1; sum = 0;
            }
        }
        // The unfilled last row: stretched to the width, at most maxLast times the target height.
        if (start < ratios.length) out.push({ start, end: ratios.length, height: Math.min(targetHeight * maxLast, (width - gap * (ratios.length - start - 1)) / sum) });
        return out;
    }

    // Arrow keys: left/right step by one, up/down go to the tile in the next row whose centre is nearest.
    function neighbour(layout, ratios, index, key, gap = 0) {
        const last = ratios.length - 1;
        if (key === 'ArrowLeft') return Math.max(0, index - 1);
        if (key === 'ArrowRight') return Math.min(last, index + 1);
        const at = layout.findIndex(r => index >= r.start && index < r.end);
        const to = layout[at + (key === 'ArrowUp' ? -1 : 1)];
        if (at < 0 || !to) return index;
        const centre = (row, i) => { let x = 0; for (let k = row.start; k < i; k++) x += ratioOf(ratios[k]) * row.height + gap; return x + ratioOf(ratios[i]) * row.height / 2; };
        const from = centre(layout[at], index);
        let best = to.start;
        for (let i = to.start; i < to.end; i++) if (Math.abs(centre(to, i) - from) < Math.abs(centre(to, best) - from)) best = i;
        return best;
    }

    return { rows, neighbour };
});
