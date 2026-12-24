// One notice at a time under the top bar. Pure, so the panel loads it as a plain script (window.StockNoticeQueue)
// and the tests require() it. Higher in ORDER shows first; a dismissed notice stays hidden until it is cleared
// or its title changes.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockNoticeQueue = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const ORDER = ['settings', 'bot', 'error', 'resolve', 'update', 'key'];
    function createNoticeQueue(onChange = () => {}) {
        const live = new Map(), hidden = new Map(); // id -> notice / title it was dismissed with
        const current = () => {
            for (const id of ORDER) if (live.has(id) && hidden.get(id) !== live.get(id).title) return { id, ...live.get(id) };
            return null;
        };
        return {
            current,
            set(id, notice) {
                if (notice) live.set(id, notice); else { live.delete(id); hidden.delete(id); }
                onChange();
            },
            dismiss(id) { if (live.has(id)) { hidden.set(id, live.get(id).title); onChange(); } },
        };
    }
    return { createNoticeQueue, ORDER };
});
