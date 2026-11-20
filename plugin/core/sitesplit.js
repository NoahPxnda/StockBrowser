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
    // Weighted shuffle for All searches (chunk 216): the next result comes from the site owed the most, with a
    // probability proportional to its weight among sites with items left; each site keeps its own order.
    // Same seed, same order (the app seeds it with the day, the type and the query).
    function mixLists(lists, weights, seed) {
        let h = 1779033703 ^ String(seed).length;
        for (const c of String(seed)) { h = Math.imul(h ^ c.charCodeAt(0), 3432918353); h = (h << 13) | (h >>> 19); }
        let a = h >>> 0;
        const rand = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
        const w = lists.map((l, i) => (Number(weights && weights[i]) > 0 ? Number(weights[i]) : Math.max(1, l.length)));
        const next = lists.map(() => 0), credit = lists.map(() => 0);
        const out = [];
        for (;;) {
            const live = lists.map((l, i) => i).filter(i => next[i] < lists[i].length);
            if (!live.length) return out;
            // Smooth weighted round robin with seeded jitter: close to the weights at every prefix, never the same run twice.
            const total = live.reduce((s, i) => s + w[i], 0);
            for (const i of live) credit[i] += w[i] / total;
            let chosen = live[0], best = -Infinity;
            for (const i of live) { const score = credit[i] + rand() * 0.6; if (score > best) { best = score; chosen = i; } }
            credit[chosen] -= 1;
            out.push(lists[chosen][next[chosen]++]);
        }
    }
    return { splitByAll, interleaveLists, mixLists };
});
