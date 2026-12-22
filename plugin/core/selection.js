// Which cards are picked (the basket). Pure, so the panel page loads it as a plain script
// (window.StockSelection) and the tests require() it.
//
// The basket is an ordered list of keys and outlives searches and tab switches, so clips can be
// collected from several searches. Clicks only change what's picked among the results on screen
// (visible): a plain click picks that one card instead of the other visible ones, and leaves what
// was picked in earlier searches alone. Ctrl adds or removes one card; Shift picks the range from
// the last clicked card (Ctrl+Shift adds the range to what's picked).
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockSelection = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const empty = () => ({ keys: [], anchor: null });

    // sel: { keys, anchor }; mods: { ctrl, shift }; visible: keys of the results on screen, in order.
    function click(sel, key, mods, visible) {
        const shown = new Set(visible);
        const elsewhere = sel.keys.filter(k => !shown.has(k));
        if (mods.shift && sel.anchor && shown.has(sel.anchor) && shown.has(key)) {
            const [a, b] = [visible.indexOf(sel.anchor), visible.indexOf(key)].sort((x, y) => x - y);
            const range = visible.slice(a, b + 1);
            const keep = mods.ctrl ? sel.keys.filter(k => !range.includes(k)) : elsewhere;
            return { keys: [...keep, ...range], anchor: sel.anchor };
        }
        if (mods.ctrl) {
            const keys = sel.keys.includes(key) ? sel.keys.filter(k => k !== key) : [...sel.keys, key];
            return { keys, anchor: key };
        }
        return { keys: [...elsewhere, key], anchor: key };
    }

    // What a click on a card does: null opens the player, else the mods to pick with. Ctrl / Shift
    // pick and start selection mode; while anything is picked a plain click adds or removes a card
    // (again: unpicks it) and Shift adds a range, until the basket is emptied (Esc).
    function intent(sel, mods) {
        const selecting = sel.keys.length > 0;
        if (!mods.ctrl && !mods.shift && !selecting) return null;
        return { ctrl: mods.ctrl || selecting, shift: mods.shift };
    }

    // Keyboard move from one focused card to another: plain only moves the anchor (basket kept),
    // Shift extends the range from the anchor.
    function move(sel, fromKey, toKey, mods, visible) {
        if (!mods.shift) return { keys: sel.keys, anchor: toKey };
        return click({ keys: sel.keys, anchor: sel.anchor ?? fromKey }, toKey, { shift: true }, visible);
    }

    function remove(sel, key) {
        return { keys: sel.keys.filter(k => k !== key), anchor: sel.anchor === key ? null : sel.anchor };
    }

    // Adds every key not picked yet, in one pass; the last one added is the anchor (as picking them one by one).
    function addAll(sel, keys) {
        const have = new Set(sel.keys), fresh = [];
        for (const k of keys) if (!have.has(k)) { have.add(k); fresh.push(k); }
        return fresh.length ? { keys: [...sel.keys, ...fresh], anchor: fresh[fresh.length - 1] } : sel;
    }

    // Runs task(item) for every item, at most `limit` at once; resolves when all are done.
    async function pool(items, limit, task) {
        let next = 0;
        const worker = async () => { while (next < items.length) { const i = next++; await task(items[i], i); } };
        await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
    }

    return { empty, addAll, click, intent, move, remove, pool };
});
