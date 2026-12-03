// Rough clip length for tags and badges. Pure, so the panel page loads it as a plain script
// (window.StockDuration) and the tests require() it. Exact lengths stay in the player and the Length filter.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockDuration = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    function roughDuration(s) {
        if (!(s > 0)) return '';
        if (s < 30) return 'Less than 30 seconds';
        if (s < 90) return 'About a minute';
        if (s < 600) return 'A few minutes';
        return 'Long';
    }
    // m:ss, rounding the whole seconds first so 59.6 s reads 1:00, never 0:60.
    function clock(s) {
        s = Math.round(s > 0 ? s : 0);
        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    }
    return { roughDuration, clock };
});
