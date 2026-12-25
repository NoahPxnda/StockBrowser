// Filters panel logic. Pure, so the panel page loads it as a plain script (window.StockFilterPills)
// and the tests require() it. Decides which filters apply to the current view and which are on.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockFilterPills = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const isSound = kind => kind === 'audio' || kind === 'music';

    // The value of each filter when it is "off" (not the same as the saved default: Hide AI is on by default).
    const OFF = {
        hideAi: false, commercialOnly: false, hideShortForm: false, orientation: '', minQuality: '', maxLength: 0,
        cc0Only: false, exclude: '', gifType: 'gifs', tag: '', project: 'current', libShow: '', fps: '',
    };
    // Order of the filters the panel counts.
    const ORDER = ['tag', 'project', 'libShow', 'maxLength', 'fps', 'orientation', 'minQuality', 'gifType', 'cc0Only', 'hideShortForm', 'commercialOnly', 'exclude', 'hideAi'];
    // Filter -> the panel group (data-for) that must be visible for it to apply. Not listed: always applies.
    const GROUP = {
        maxLength: 'timed', fps: 'fps', libShow: 'libview', project: 'project', gifType: 'gif', cc0Only: 'audio', tag: 'tagged',
        hideShortForm: 'shortform', orientation: 'visual', minQuality: 'visual',
    };

    // s: { site, kind, youtube, taggable }; kind = current type (the Collections type on Collections, may be '').
    function visibleGroups(s) {
        const coll = s.site === 'collections';
        const audio = isSound(s.kind);
        return {
            visual: !!s.kind && !audio, audio: !['library', 'folders', 'disk', 'collections'].includes(s.site), gif: s.kind === 'gif',
            timed: s.kind === 'video' || audio, search: !['library', 'folders'].includes(s.site) && !coll, // the Library keeps its own order: Sort would do nothing
            shortform: s.kind === 'video' || (audio && !!s.youtube && ['all', 'youtube', 'library'].includes(s.site)),
            tagged: !coll && !!s.taggable, project: s.site === 'library' || s.site === 'folders', libview: s.site === 'folders' && s.kind === 'video',
            fps: s.site === 'folders' && s.kind === 'video',
        };
    }

    function isOn(key, v) {
        if (key === 'maxLength') return Number(v) > 0;
        if (key === 'exclude') return !!String(v ?? '').trim();
        if (typeof OFF[key] === 'boolean') return !!v;
        return String(v ?? '') !== String(OFF[key]);
    }

    const applies = (key, show) => !GROUP[key] || !!show[GROUP[key]];

    function activeKeys(filters, show) {
        return ORDER.filter(k => applies(k, show) && isOn(k, filters[k]));
    }

    function clearAll(filters, keys) {
        const next = { ...filters };
        for (const k of keys) next[k] = OFF[k];
        return next;
    }

    return { OFF, ORDER, GROUP, visibleGroups, isOn, activeKeys, clearAll };
});
