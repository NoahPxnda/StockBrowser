// "Find similar": the search words for an item, from its AI tags, else its title.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.Similar = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const STOP = new Set(['the', 'and', 'with', 'for', 'from', 'sound', 'effect', 'video', 'stock']);

    function similarQuery(item) {
        const tags = (item.aiTags || []).map(t => t && t.name).filter(Boolean).slice(0, 2);
        if (tags.length) return tags.join(' ');
        return String(item.title || '').toLowerCase().split(/[^a-z0-9]+/)
            .filter(w => w.length >= 3 && !/^\d+$/.test(w) && !STOP.has(w)).slice(0, 3).join(' ');
    }
    return { similarQuery };
});
