// Splits site ids into those searched under "All" and the rest, keeping order. Pure, so the panel
// page loads it as a plain script (window.StockSiteSplit) and the tests require() it.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockSiteSplit = factory();
})(typeof self !== 'undefined' ? self : this, function () {
    function splitByAll(names, notInAll) {
        const off = new Set(notInAll || []);
        return { inAll: names.filter(n => !off.has(n)), others: names.filter(n => off.has(n)) };
    }
    // Round-robin over per-site pages (a1 b1 a2 b2 ...), each site keeping its own order.
    function interleaveLists(lists) {
        const out = [];
        const max = Math.max(0, ...lists.map(l => l.length));
        for (let i = 0; i < max; i++) for (const l of lists) if (i < l.length) out.push(l[i]);
        return out;
    }
    // 0..1 quality guess for ordering mixed results: bigger known size and a preview score higher.
    function quality(a) {
        if (!a) return 0;
        const side = x => (x && x.width > 0 && x.height > 0 ? Math.min(x.width, x.height) : 0);
        if (a.kind === 'audio' || a.type === 'audio') return Math.min(1, 0.5 + (a.duration > 0 ? 0.1 : 0) + (a.preview ? 0.1 : 0));
        const s = Math.max(side(a), ...(Array.isArray(a.variants) ? a.variants.map(side) : []));
        const base = s >= 2160 ? 1 : s >= 1080 ? 0.8 : s >= 720 ? 0.6 : s > 0 ? 0.4 : 0.3;
        return Math.min(1, base + (a.preview ? 0.1 : 0));
    }
    // Balanced shuffle for All searches: no site gets more than about `share` of the page (the rest is returned as
    // `carry`, in order, for the next page); the next result comes from the site owed the most, nudged by quality
    // and seeded jitter. Each site keeps its own order. Same seed, same order.
    function mixLists(lists, seed, { share = 0.25 } = {}) {
        let h = 1779033703 ^ String(seed).length;
        for (const c of String(seed)) { h = Math.imul(h ^ c.charCodeAt(0), 3432918353); h = (h << 13) | (h >>> 19); }
        let a = h >>> 0;
        const rand = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
        const k = lists.filter(l => l.length).length;
        const carry = lists.map(() => []);
        if (!k) return { items: [], carry };
        // A single list is never capped; otherwise the largest per-list limit c with c <= ceil(s * sum(min(len, c))).
        const s = Math.max(share, 1 / k);
        const maxLen = Math.max(...lists.map(l => l.length));
        let c = 1;
        for (let t = 1; t <= maxLen; t++) {
            if (t <= Math.ceil(s * lists.reduce((n, l) => n + Math.min(l.length, t), 0))) c = t;
        }
        const taken = lists.map((l, i) => { carry[i] = l.slice(c); return l.slice(0, c); });
        const next = lists.map(() => 0), credit = lists.map(() => 0);
        const items = [];
        for (;;) {
            const live = taken.map((l, i) => i).filter(i => next[i] < taken[i].length);
            if (!live.length) return { items, carry };
            // Smooth round robin with equal weights; quality and seeded jitter break ties, never the same run twice.
            for (const i of live) credit[i] += 1 / live.length;
            let chosen = live[0], best = -Infinity;
            for (const i of live) {
                const score = credit[i] + 0.5 * quality(taken[i][next[i]]) + 0.3 * rand();
                if (score > best) { best = score; chosen = i; }
            }
            credit[chosen] -= 1;
            items.push(taken[chosen][next[chosen]++]);
        }
    }
    return { splitByAll, interleaveLists, mixLists, quality };
});
