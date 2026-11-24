// Library presentation modes (plain list vs inline expansion). Pure, so the panel page loads it as a
// plain script (window.StockLibraryView) and the tests require() it. Presentation only: nothing here
// changes organization data.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockLibraryView = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    // Folder results expand groups inline; random picks and every other site use the plain list.
    function effective(ctx = {}) {
        return ctx.site === 'folders' && !ctx.random ? 'inline' : 'current';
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

    // Library browse order: franchises, then loose groups, then ungrouped files (dropped when the setting is off).
    // Members of a franchise are not in `items` until it opens, so their sections are laid out by the caller.
    function bandLayout(items, { showUngroupedBelow = true } = {}) {
        const franchises = [], loose = [], ungrouped = [];
        for (const i of items) {
            if (i.inlineOf) continue;
            if (i.group?.role === 'umbrella') franchises.push(i);
            else if (i.playlist) loose.push(i);
            else ungrouped.push(i);
        }
        return { franchises, loose, ungrouped: showUngroupedBelow === false ? [] : ungrouped };
    }

    return { effective, insertMembers, removeMembers, bandLayout };
});
