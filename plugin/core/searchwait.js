// The "Still searching: ..." note for "All" searches. Pure, so the panel page loads it as a plain
// script (window.StockSearchWait) and the tests require() it. Slow sites are named, never dropped.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockSearchWait = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const SOFT_BUDGET_MS = 3000;
    const MAX_NAMES = 3;

    // { site, pending: [site ids], elapsedMs, labels: { id: label } }
    function pendingNote({ site, pending, elapsedMs, labels }) {
        if (site !== 'all' || elapsedMs < SOFT_BUDGET_MS || !pending.length) return '';
        const names = pending.slice(0, MAX_NAMES).map(n => labels[n] || n).join(', ');
        const more = pending.length - MAX_NAMES;
        return `Still searching: ${names}${more > 0 ? ` and ${more} more` : ''}`;
    }

    return { pendingNote, SOFT_BUDGET_MS };
});
