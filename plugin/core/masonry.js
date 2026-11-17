// Masonry placement for image-first tabs (chunk 192). Pure, so the panel loads it as a plain
// script (window.StockMasonry) and the tests require() it.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockMasonry = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    function columnCount(width, min, gap) {
        return Math.max(1, Math.floor((width + gap) / (min + gap)) || 1);
    }

    // ratio = w/h. Each item goes to the shortest column (ties left). from/prev keep 0..from-1.
    function place(ratios, columns, colWidth, gap, from = 0, prev) {
        const pos = [];
        const next = new Array(columns).fill(0);
        const start = prev && prev.pos ? Math.min(from, prev.pos.length) : 0;
        for (let i = 0; i < start; i++) {
            const p = prev.pos[i];
            pos.push(p);
            if (p.col < columns) next[p.col] = Math.max(next[p.col], p.top + p.height + gap);
        }
        for (let i = start; i < ratios.length; i++) {
            const r = Number(ratios[i]);
            const height = Math.round(colWidth / (r > 0 ? r : 1));
            let col = 0;
            for (let c = 1; c < columns; c++) if (next[c] < next[col]) col = c;
            pos.push({ col, top: next[col], height });
            next[col] += height + gap;
        }
        return { pos, heights: next.map(n => Math.max(0, n - gap)) };
    }

    function neighbour(pos, index, key) {
        const me = pos[index];
        if (!me) return index;
        if (key === 'ArrowUp' || key === 'ArrowDown') {
            const down = key === 'ArrowDown';
            let best = index;
            pos.forEach((p, i) => {
                if (p.col !== me.col || i === index) return;
                if (down ? p.top <= me.top : p.top >= me.top) return;
                if (best === index || (down ? p.top < pos[best].top : p.top > pos[best].top)) best = i;
            });
            return best;
        }
        if (key !== 'ArrowLeft' && key !== 'ArrowRight') return index;
        const centre = me.top + me.height / 2;
        const step = key === 'ArrowRight' ? 1 : -1;
        const cols = pos.reduce((m, p) => Math.max(m, p.col), 0);
        for (let col = me.col + step; col >= 0 && col <= cols; col += step) {
            let best = -1;
            pos.forEach((p, i) => {
                if (p.col !== col) return;
                const d = Math.abs(p.top + p.height / 2 - centre);
                if (best < 0 || d < Math.abs(pos[best].top + pos[best].height / 2 - centre)) best = i;
            });
            if (best >= 0) return best;
        }
        return index;
    }

    return { columnCount, place, neighbour };
});
