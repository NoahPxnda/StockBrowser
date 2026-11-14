// Sparse search preferences shared by Settings, the renderer and Node searches.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockSearchDefaults = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const KINDS = ['video', 'image', 'audio', 'music', 'texture', 'gif'];
    const DEFAULT_FILTERS = { hideAi: true, commercialOnly: false, hideShortForm: false, orientation: '',
        minQuality: '', maxLength: 0, sort: 'popular', cc0Only: false, exclude: '', gifType: 'gifs' };
    const kindId = kind => kind === 'illustration' ? 'image' : kind;
    const recognized = value => Object.fromEntries(Object.keys(DEFAULT_FILTERS).filter(k => Object.hasOwn(value || {}, k)).map(k => [k, value[k]]));
    const clone = value => JSON.parse(JSON.stringify(value));
    const empty = () => ({ version: 1, common: {}, media: {}, sites: {}, siteMedia: {} });
    const seed = filters => ({ ...empty(), common: { ...DEFAULT_FILTERS, ...recognized(filters) } });
    function resolve(defaults, kind, source = 'all', explicit = {}) {
        kind = kindId(kind);
        return { ...DEFAULT_FILTERS, ...recognized(defaults?.common), ...recognized(defaults?.media?.[kind]),
            ...recognized(defaults?.sites?.[source]), ...recognized(defaults?.siteMedia?.[source]?.[kind]), ...recognized(explicit) };
    }
    function scope(defaults, { kind, source } = {}) {
        kind = kindId(kind);
        const media = KINDS.includes(kind), site = source && source !== 'all';
        return (site ? (media ? defaults?.siteMedia?.[source]?.[kind] : defaults?.sites?.[source])
            : media ? defaults?.media?.[kind] : defaults?.common) || {};
    }
    function edit(defaults, filters, target, patch) {
        const next = defaults ? clone(defaults) : seed(filters);
        const kind = kindId(target?.kind), source = target?.source;
        const media = KINDS.includes(kind), site = source && source !== 'all';
        let parent, key;
        if (site && media) { parent = (next.siteMedia ||= {})[source] ||= {}; key = kind; }
        else if (site) { parent = next.sites ||= {}; key = source; }
        else if (media) { parent = next.media ||= {}; key = kind; }
        else { parent = next; key = 'common'; }
        parent[key] = { ...(parent[key] || {}) };
        for (const [field, value] of Object.entries(patch)) {
            if (!Object.hasOwn(DEFAULT_FILTERS, field)) throw new Error('Unknown search default field.');
            if (value === undefined) delete parent[key][field]; else parent[key][field] = value;
        }
        return next;
    }
    function reset(defaults, target = {}) {
        const next = defaults ? clone(defaults) : empty();
        const kind = kindId(target.kind), source = target.source;
        if (source && source !== 'all') {
            if (KINDS.includes(kind)) { if (next.siteMedia?.[source]) delete next.siteMedia[source][kind]; }
            else if (next.sites) delete next.sites[source];
        } else if (KINDS.includes(kind)) { if (next.media) delete next.media[kind]; }
        else next.common = { ...DEFAULT_FILTERS };
        return next;
    }
    const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    function validate(value, catalog, previous = null) {
        if (value === null) return null;
        const fail = () => { throw new Error('Invalid search defaults.'); };
        if (!object(value) || value.version !== 1 || JSON.stringify(value).length > 65536) fail();
        const sites = new Set((catalog || []).map(s => typeof s === 'string' ? s : s.name).filter(s => s !== 'folders'));
        const enums = { sort: ['popular', 'latest'], minQuality: ['', '720p', '1080p', '4k'],
            orientation: ['', 'landscape', 'portrait', 'square'], gifType: ['gifs', 'stickers'] };
        function fields(map, old) {
            if (!object(map) || Object.keys(map).length > 32) fail();
            for (const [key, v] of Object.entries(map)) {
                if (!Object.hasOwn(DEFAULT_FILTERS, key)) { if (!Object.hasOwn(old || {}, key) || !same(v, old[key])) fail(); continue; }
                if (enums[key]) { if (!enums[key].includes(v)) fail(); }
                else if (key === 'maxLength') { if (!Number.isFinite(v) || v < 0 || v > Number.MAX_SAFE_INTEGER) fail(); }
                else if (key === 'exclude') { if (typeof v !== 'string' || v.length > 2000) fail(); }
                else if (typeof v !== 'boolean') fail();
            }
        }
        for (const key of Object.keys(value)) if (!['version', 'common', 'media', 'sites', 'siteMedia'].includes(key)
            && (!Object.hasOwn(previous || {}, key) || !same(value[key], previous[key]))) fail();
        fields(value.common, previous?.common);
        for (const mapName of ['media', 'sites', 'siteMedia']) {
            const map = value[mapName];
            if (!object(map) || Object.keys(map).length > 100) fail();
            for (const [id, entry] of Object.entries(map)) {
                const old = previous?.[mapName]?.[id];
                if (!(mapName === 'media' ? KINDS.includes(id) : sites.has(id))) { if (old === undefined || !same(entry, old)) fail(); continue; }
                if (mapName !== 'siteMedia') fields(entry, old);
                else {
                    if (!object(entry) || Object.keys(entry).length > 32) fail();
                    for (const [kind, own] of Object.entries(entry)) {
                        if (!KINDS.includes(kind)) { if (old?.[kind] === undefined || !same(own, old[kind])) fail(); }
                        else fields(own, old?.[kind]);
                    }
                }
            }
        }
        return clone(value);
    }
    const SORT = new Set(['coverr', 'ambientcg', 'archive', 'ccmixter', 'flickr', 'freesound', 'jamendo', 'magnific', 'polyhaven', 'pixabay', 'shutterstock', 'unsplash', 'youtube']);
    const CC0 = new Set(['archive', 'flickr', 'freesound', 'openverse']);
    const COMMERCIAL = new Set([...CC0, 'jamendo', 'youtube']);
    function capabilities(source, kind) {
        const audio = kind === 'audio' || kind === 'music';
        return { sort: SORT.has(source), hideAi: 'metadata', commercialOnly: COMMERCIAL.has(source) ? 'native' : 'metadata',
            cc0Only: audio && CC0.has(source), maxLength: kind === 'video' || audio ? 'metadata' : false,
            minQuality: !audio && kind !== 'texture' ? 'metadata' : false,
            notes: { hideAi: 'Uses available tags and descriptions; unmarked AI may remain.',
                commercialOnly: 'Checks available license metadata; this is not a legal guarantee.',
                cc0Only: 'Uses this site’s no-credit license filter; it does not guarantee every result is CC0.',
                sort: 'This site keeps its existing result order.', minQuality: 'Checks known dimensions only; texture package size is set in Downloads.' } };
    }
    // Request values and post-filters must come from the same effective snapshot.
    function request(filters, kind) {
        const audio = kind === 'audio' || kind === 'music';
        return { orientation: audio ? undefined : filters.orientation || undefined,
            minQuality: audio || kind === 'texture' ? undefined : filters.minQuality || undefined,
            sort: filters.sort, maxDuration: audio && filters.maxLength ? filters.maxLength : undefined,
            cc0Only: audio && filters.cc0Only, commercialOnly: filters.commercialOnly,
            gifType: kind === 'gif' ? filters.gifType || 'gifs' : undefined,
            filters: { ...filters, minQuality: audio || kind === 'texture' ? '' : filters.minQuality,
                maxLength: kind === 'video' || audio ? filters.maxLength : 0 } };
    }
    return { KINDS, DEFAULT_FILTERS, seed, resolve, scope, edit, reset, validate, capabilities, request };
});
