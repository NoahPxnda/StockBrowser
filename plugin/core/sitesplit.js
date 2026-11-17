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
    return { splitByAll, interleaveLists };
});
