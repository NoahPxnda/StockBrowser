// Arrow-key stepping for menus and tab rows. Pure, so the panel page loads it as a plain script
// (window.StockMenuNav) and the tests require() it.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockMenuNav = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    // Returns the new index, or -1 when the key isn't handled. axis: 'v' (menus) or 'h' (tab rows).
    function step(count, index, key, axis = 'v') {
        if (count <= 0) return -1;
        const next = axis === 'h' ? 'ArrowRight' : 'ArrowDown';
        const prev = axis === 'h' ? 'ArrowLeft' : 'ArrowUp';
        if (key === next) return index < 0 ? 0 : (index + 1) % count;
        if (key === prev) return index <= 0 ? count - 1 : index - 1;
        if (key === 'Home') return 0;
        if (key === 'End') return count - 1;
        return -1;
    }
    return { step };
});
