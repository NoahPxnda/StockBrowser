// How fast a box scrolls while something is dragged near its top or bottom edge (window.StockEdgeScroll).
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockEdgeScroll = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const BAND = 36, WAIT = 300, RAMP = 600, MAX = 24;
    // Pixels per frame, negative upwards. heldMs: how long the pointer has been in the edge band.
    function edgeSpeed(rect, x, y, heldMs) {
        if (x < rect.left || x > rect.right) return 0;
        const into = y < rect.top + BAND ? y - (rect.top + BAND) : y > rect.bottom - BAND ? y - (rect.bottom - BAND) : 0;
        if (!into || heldMs <= WAIT) return 0;
        return Math.max(-MAX, Math.min(MAX, into / 1.5)) * Math.min(1, (heldMs - WAIT) / RAMP);
    }
    return { edgeSpeed };
});
