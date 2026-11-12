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
    return { splitByAll };
});
