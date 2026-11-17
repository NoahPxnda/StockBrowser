// Library presentation modes (Current / Group rail / Inline). Pure, so the panel page loads it as a
// plain script (window.StockLibraryView) and the tests require() it. Presentation only: nothing here
// changes organization data.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockLibraryView = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const VIEWS = ['current', 'rail', 'inline'];

    function normalize(v) { return VIEWS.includes(v) ? v : 'current'; }

    // The mode actually shown: random picks and every other site use Current; edit mode lets groups expand in place.
    function effective(view, ctx = {}) {
        if (ctx.site !== 'folders' || ctx.random) return 'current';
        return ctx.organizeMode ? 'inline' : normalize(view);
    }

    // Rail rows: the group cards in result order, then one "Ungrouped files" row when loose files exist.
    function railRows(items) {
        const rows = (items || []).filter(i => i.playlist);
        const loose = (items || []).filter(i => !i.playlist && !i.inlineOf).length;
        return loose ? [...rows, { ungrouped: true, count: loose }] : rows;
    }

    // `members` placed right after the group item, each a copy tagged inlineOf; keys already shown are skipped.
    function insertMembers(items, groupKey, members) {
        const at = items.findIndex(i => i.key === groupKey);
        if (at < 0) return items.slice();
        const have = new Set(items.map(i => i.key));
        const add = (members || []).filter(m => !have.has(m.key)).map(m => Object.assign({}, m, { inlineOf: groupKey }));
        return [...items.slice(0, at + 1), ...add, ...items.slice(at + 1)];
    }

    // Removes a group's inline members and, recursively, the members of groups expanded inside it.
    function removeMembers(items, groupKey) {
        const gone = new Set([groupKey]);
        let grew = true;
        while (grew) {
            grew = false;
            for (const i of items) if (i.inlineOf && gone.has(i.inlineOf) && !gone.has(i.key)) { gone.add(i.key); grew = true; }
        }
        return items.filter(i => !(i.inlineOf && gone.has(i.inlineOf)));
    }

    return { VIEWS, normalize, effective, railRows, insertMembers, removeMembers };
});
