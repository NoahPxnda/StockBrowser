// Library › Image galleries (chunk 259): the tile order, filter chips and tint rects. Pure, so the panel
// loads it as a plain script (window.StockGalleries) and the tests require() it.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockGalleries = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    // Galleries first, then the ungrouped images. An open gallery is followed by its members (only the chip's
    // section when one is set). -> [{ key, role: 'closed' | 'head' | 'member' | 'image', of? }]
    function flow(items, { open, chip, members }) {
        const out = [];
        const base = items.filter(i => !i.inlineOf && !i.byFilter);
        for (const g of base.filter(i => i.playlist)) {
            if (!open.has(g.key)) { out.push({ key: g.key, role: 'closed' }); continue; }
            out.push({ key: g.key, role: 'head', of: g.key });
            const want = chip.get(g.key);
            for (const m of members.get(g.key) || []) if (!want || m.sectionId === want) out.push({ key: m.key, role: 'member', of: g.key });
        }
        for (const i of base.filter(x => !x.playlist)) out.push({ key: i.key, role: 'image' });
        // Shown despite the filters: last, and a hidden gallery stays closed.
        for (const i of items.filter(x => x.byFilter && !x.inlineOf)) out.push({ key: i.key, role: i.playlist ? 'closed' : 'image' });
        return out;
    }

    // The heading's chips: All, then every section that has members, in section order.
    function chips(members, sections) {
        const n = new Map();
        for (const m of members) if (m.sectionId) n.set(m.sectionId, (n.get(m.sectionId) || 0) + 1);
        const list = (sections || []).filter(s => n.has(s.id)).map(s => ({ id: s.id, label: s.label, n: n.get(s.id) }));
        return list.length ? [{ id: null, label: 'All', n: members.length }, ...list] : [];
    }

    // Width of the heading tile as a ratio of the row height: wide enough for its chips (port of the prototype's headW).
    function headRatio(chipLabels, rowHeight, width) {
        const H = rowHeight;
        if (!chipLabels.length) return Math.min(width, Math.max(150, H * .95)) / H;
        const chipsW = ['All', ...chipLabels].reduce((a, l) => a + String(l).length * 6.6 + 44, 0);
        const lines = Math.max(1, Math.floor((H * .7 - 62) / 26));
        return Math.max(220, Math.min(width, (chipsW / lines + (lines > 1 ? 50 : 0) + 24) / .75)) / H;
    }

    const closedRatio = cover => Math.min(1.6, Math.max(1, cover || 1.5));

    // One rect per row for every open gallery, covering its heading and members in that row.
    // rows = StockJustify.rows output, entries = flow output, rects = placed { x, y, w, h } per entry.
    function tints(rows, entries, rects, pad = 4) {
        const out = [];
        rows.forEach((row, r) => {
            const by = new Map();
            for (let i = row.start; i < row.end; i++) {
                const of = entries[i]?.of;
                if (!of || !rects[i]) continue;
                const b = by.get(of) || { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
                b.x0 = Math.min(b.x0, rects[i].x); b.y0 = Math.min(b.y0, rects[i].y);
                b.x1 = Math.max(b.x1, rects[i].x + rects[i].w); b.y1 = Math.max(b.y1, rects[i].y + rects[i].h);
                by.set(of, b);
            }
            for (const [of, b] of by) out.push({ of, row: r, x: b.x0 - pad, y: b.y0 - pad, w: b.x1 - b.x0 + pad * 2, h: b.y1 - b.y0 + pad * 2 });
        });
        // One shape per gallery: consecutive rows meet halfway through the gap; only corners no neighbour covers are round.
        const R = 10;
        out.forEach((t, i) => {
            const prev = out[i - 1]?.of === t.of && out[i - 1].row === t.row - 1 ? out[i - 1] : null;
            const next = out[i + 1]?.of === t.of && out[i + 1].row === t.row + 1 ? out[i + 1] : null;
            if (next) { const mid = (t.y + t.h + next.y) / 2; t.h = mid - t.y; next.h += next.y - mid; next.y = mid; }
            const tl = !prev || prev.x > t.x ? R : 0, tr = !prev || prev.x + prev.w < t.x + t.w ? R : 0;
            const bl = !next || next.x > t.x ? R : 0, br = !next || next.x + next.w < t.x + t.w ? R : 0;
            t.radius = `${tl}px ${tr}px ${br}px ${bl}px`;
        });
        return out;
    }

    return { flow, chips, headRatio, closedRatio, tints };
});
