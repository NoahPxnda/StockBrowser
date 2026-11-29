// What a drop target says while files are dragged over it. Pure and browser-safe (window.StockDropTarget).
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./dropplan'));
    else root.StockDropTarget = factory(root.StockDropPlan);
})(typeof self !== 'undefined' ? self : this, ({ FITS }) => {
    const TAB_NAME = { music: 'Music', sfx: 'Sound', texture: 'Texture', illustration: 'Illustrations', gif: 'GIF' };
    const TAKES = { video: 'video', music: 'music', sfx: 'sound', gif: 'video', image: 'images', texture: 'images', illustration: 'images' };

    // types: one MIME type per dragged item. A folder has none, so '' may hold anything.
    function judge(target, types = [], { shut = false } = {}) {
        const yes = text => ({ ok: true, text }), no = text => ({ ok: false, text });
        const kinds = types.map(t => (t ? t.split('/')[0] : ''));
        if (kinds.length && kinds.every(k => k && !FITS[k])) return no('No video, audio or image files here');
        const fits = division => !kinds.length || kinds.some(k => !k || FITS[k]?.includes(division));
        const items = `Add ${types.length || 1} item${types.length > 1 ? 's' : ''}`;
        const { type, division, label, section } = target;
        if (type === 'tab') {
            if (division === 'music' || division === 'sfx') return yes(`${items}, audio as ${TAB_NAME[division]}`);
            return fits(division) ? yes(`${items} to ${TAB_NAME[division]}`) : no(`${TAB_NAME[division]} takes ${TAKES[division]}`);
        }
        if (type === 'franchise') return yes(`Add to ${label}${shut ? ' · hold to open' : ''}`);
        if (type === 'section') return fits(division) ? yes(`Add to ${label} · ${section}`) : no(`${section} takes ${TAKES[division]}`);
        if (type === 'group') return fits(division) ? yes(`Add to ${label}`) : no(`Nothing here fits ${label}`);
        return yes(type === 'newFranchise' ? 'Add as a new franchise' : items);
    }

    // The franchise divisions the dock lists. Dragged types decide; a folder has none, so the open tab does.
    function dockDivisions(types = [], tab = 'all') {
        const both = ['video', 'music'];
        const kinds = types.map(t => (t === 'image/gif' ? 'video' : t.split('/')[0]));
        if (!kinds.length || kinds.includes('')) return both.includes(tab) ? [tab] : both;
        return both.filter(d => kinds.includes(d === 'music' ? 'audio' : 'video'));
    }

    return { judge, dockDivisions };
});
