// Saved and recent searches. Pure, so the panel loads it as a plain script (window.StockSavedSearches)
// and the settings and tests require() it.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockSavedSearches = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const MAX_SAVED = 200, MAX_RECENT = 5, MAX_NAME = 120, MAX_QUERY = 500;
    const PLACE = { online: 'Online', folders: 'Library', library: 'Library', disk: 'Folders' };
    const KIND = { video: 'Video', image: 'Image', texture: 'Texture', illustration: 'Illustrations', gif: 'GIF', audio: 'Sound', music: 'Music' };
    const QUALITY = { '720p': 'HD', '1080p': 'Full HD', '4k': '4K' };
    const SHAPE = { landscape: 'Landscape', portrait: 'Vertical', square: 'Square' };
    const SHOW = { shows: 'All groups', franchise: 'Franchises only', group: 'Groups only', single: 'Single videos only' };

    const onlySet = (filters, defaults) => Object.fromEntries(Object.entries(filters).filter(([k, v]) => k !== 'project' && String(v) !== String(defaults[k])));
    const sorted = filters => JSON.stringify(Object.entries(filters).sort());
    const same = (a, b) => ['q', 'site', 'kind', 'path'].every(k => a[k] === b[k]) && sorted(a.filters) === sorted(b.filters);

    const filterWords = f => [
        QUALITY[f.minQuality], f.fps ? `${String(f.fps).replace('60', '60+').split(',').join(', ')} fps` : '', SHAPE[f.orientation], f.maxLength ? `up to ${f.maxLength} s` : '', f.tag,
        f.commercialOnly ? 'Commercial use' : '', f.cc0Only ? 'No credit' : '', f.exclude ? `not ${f.exclude}` : '',
        SHOW[f.libShow], f.gifType === 'stickers' ? 'Stickers' : '', f.hideShortForm ? 'Hide short-form' : '',
        f.hideAi === false ? 'With AI-generated' : '', f.sort === 'latest' ? 'Newest' : '',
    ].filter(Boolean);

    const autoName = s => s.q || [KIND[s.kind] || 'All files', ...filterWords(s.filters)].join(' · ');

    // The grey text beside a saved row. Filters are left out when the name already lists them.
    const whereText = (s, { scope, siteLabel } = {}) => [PLACE[scope] || 'Online', scope === 'online' && s.site !== 'all' ? siteLabel : '', KIND[s.kind],
        ...(!s.q && s.name === autoName(s) ? [] : filterWords(s.filters))].filter(Boolean).join(' · ');

    // Entries where every typed word is in the name or the query.
    function narrow(saved, recent, text) {
        const words = String(text || '').toLowerCase().split(/\s+/).filter(Boolean);
        const hit = (...fields) => words.every(w => fields.some(t => t.toLowerCase().includes(w)));
        return { saved: saved.filter(s => hit(s.name, s.q)), recent: recent.filter(r => hit(r)) };
    }

    // ids: the new order of the rows on screen. Entries a narrowed list left out keep their slots.
    function reorder(saved, ids) {
        const moved = ids.map(id => saved.find(s => s.id === id)).filter(Boolean);
        const shown = new Set(moved);
        let i = 0;
        return saved.map(s => (shown.has(s) ? moved[i++] : s));
    }

    const remember = (recent, q) => [q, ...recent.filter(r => r.toLowerCase() !== q.toLowerCase())].slice(0, MAX_RECENT);

    const plain = v => ['string', 'number', 'boolean'].includes(typeof v);
    function clean(list) {
        if (!Array.isArray(list)) return [];
        return list.filter(s => s && ['id', 'site', 'kind', 'q'].every(k => typeof s[k] === 'string')).slice(0, MAX_SAVED).map(s => {
            const filters = Object.fromEntries(Object.entries(s.filters && typeof s.filters === 'object' ? s.filters : {})
                .filter(([k, v]) => k !== 'project' && plain(v)).map(([k, v]) => [k, typeof v === 'string' ? v.slice(0, MAX_QUERY) : v]));
            const out = { id: s.id, name: '', q: s.q.slice(0, MAX_QUERY), site: s.site, kind: s.kind, path: typeof s.path === 'string' ? s.path : '', filters };
            out.name = ((typeof s.name === 'string' && s.name.trim()) || autoName(out)).slice(0, MAX_NAME);
            return out;
        });
    }
    function cleanRecent(list) {
        if (!Array.isArray(list)) return [];
        return list.filter(q => typeof q === 'string' && q.trim()).reduceRight((out, q) => remember(out, q.slice(0, MAX_QUERY)), []);
    }

    return { MAX_SAVED, onlySet, same, filterWords, autoName, whereText, narrow, reorder, remember, clean, cleanRecent };
});
