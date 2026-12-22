// What moves and when (chunk 296). Pure, so the panel page loads it as a plain script
// (window.StockMotionPlan) and the tests require() it. The DOM part is js/pagemotion.js.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockMotionPlan = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const SHARED_CHIPS = ['online', 'folders']; // Scope button values of Online and Library
    // row: 'scope' | 'site' | 'kind'; order: that row's visible values; scope: the Scope button now lit ('disk' = Folders).
    // The footer is in no part list: it stays still and only its words change.
    function pageMove({ on, row, from, to, order, scope, editMode, playerOpen }) {
        if (!on || from === to || editMode || playerOpen) return null;
        const dir = order.indexOf(to) > order.indexOf(from) ? 1 : -1;
        if (row !== 'scope') return scope === 'disk' ? null : { mode: 'nudge', dir, parts: ['#mainRow'] };
        const chips = SHARED_CHIPS.includes(from) && SHARED_CHIPS.includes(to) ? [] : ['#kindChips'];
        return { mode: 'push', dir, parts: [...chips, '#resultsBar', '#mainRow'] };
    }
    // The Media type row sits right of the Scope buttons, so it comes out from them whichever way the page slides.
    const partDir = (part, dir) => (part === '#kindChips' ? -1 : dir);
    // Views: what a Library number was counted for ('' = not an exact count yet); Online numbers have none.
    function shouldRoll({ before, after, viewBefore, viewAfter, sliding, sinceMs }) {
        return !!before && !!after && before !== after && !sliding && sinceMs >= 120 && viewBefore === viewAfter && viewBefore !== '';
    }
    return { pageMove, partDir, shouldRoll };
});
