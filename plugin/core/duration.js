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
    return { roughDuration };
});
