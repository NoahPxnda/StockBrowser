// Filter pill bar logic. Pure, so the panel page loads it as a plain script (window.StockFilterPills)
// and the tests require() it. Decides which filters apply to the current view, which are on, how
// each is labelled, and how many pills fit on the one-row bar.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockFilterPills = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const isSound = kind => kind === 'audio' || kind === 'music';

    // The value of each filter when it is "off" (not the same as the saved default: Hide AI is on by default).
    const OFF = {
        hideAi: false, commercialOnly: false, hideShortForm: false, orientation: '', minQuality: '', maxLength: 0,
        cc0Only: false, exclude: '', gifType: 'gifs', tag: '', project: 'current', libShow: '', needsLook: false,
    };
    // Order of the active pills; the end drops into "+N" first.
    const ORDER = ['tag', 'project', 'libShow', 'needsLook', 'maxLength', 'orientation', 'minQuality', 'gifType', 'cc0Only', 'hideShortForm', 'commercialOnly', 'exclude', 'hideAi'];
    // Filter -> the panel group (data-for) that must be visible for it to apply. Not listed: always applies.
    const GROUP = {
        maxLength: 'timed', libShow: 'libview', project: 'project', gifType: 'gif', cc0Only: 'audio', tag: 'tagged',
        hideShortForm: 'shortform', orientation: 'visual', minQuality: 'visual', needsLook: 'needslook',
    };
    const QUICK_ORDER = ['project', 'libShow', 'tag', 'maxLength', 'orientation', 'minQuality', 'gifType', 'cc0Only'];
    const QUICK_LABEL = {
        project: 'Project', libShow: 'Show', tag: 'Tag', maxLength: 'Length', orientation: 'Shape', minQuality: 'Quality',
        gifType: 'Type', cc0Only: 'No credit needed',
    };
    const TOGGLE = new Set(['cc0Only']);
    const FIXED_LABEL = {
        needsLook: 'Needs a look', hideAi: 'Hide AI', commercialOnly: 'Commercial use', hideShortForm: 'No short-form', cc0Only: 'No credit needed',
    };
    const QUALITY_LABEL = { '720p': 'HD+', '1080p': 'Full HD+', '4k': '4K' };

    // s: { site, kind, youtube, taggable }; kind = current type (the Collections type on Collections, may be '').
    function visibleGroups(s) {
        const coll = s.site === 'collections';
        const audio = isSound(s.kind);
        return {
            visual: !!s.kind && !audio, audio: audio && s.site !== 'library', gif: s.kind === 'gif',
            timed: s.kind === 'video' || audio, search: s.site !== 'library' && !coll,
            shortform: s.kind === 'video' || (audio && !!s.youtube && ['all', 'youtube', 'library'].includes(s.site)),
            tagged: !coll && !!s.taggable, project: s.site === 'library' || s.site === 'folders', needslook: s.site === 'folders', libview: s.site === 'folders' && s.kind === 'video',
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

    function quickKeys(show) {
        // GIFs get only their Type pill; Shape and Quality stay in "All filters".
        return QUICK_ORDER.filter(k => applies(k, show) && !(show.gif && (k === 'orientation' || k === 'minQuality')));
    }

    // optText: the selected <option>'s text, or ''.
    function label(key, v, optText) {
        const t = optText || '';
        if (key === 'tag') return `Tag: ${v}`;
        if (key === 'exclude') {
            const s = String(v).trim();
            return `Not: ${s.length > 24 ? s.slice(0, 23) + '…' : s}`;
        }
        if (key === 'minQuality') return QUALITY_LABEL[v] || t || String(v);
        if (key === 'gifType' && v === 'stickers') return 'Stickers';
        if (key === 'project') return v === 'all' ? 'All projects' : (t.replace(/\s*\(\d+\)$/, '') || 'Other project');
        if (FIXED_LABEL[key]) return FIXED_LABEL[key];
        return t || String(v);
    }

    // Widths in px. Drops quick pills from the end first, then active pills; "fixed" pills always stay.
    function fit(w, avail) {
        const sum = a => a.reduce((x, y) => x + y, 0);
        const width = (na, nq) => {
            const arrow = na < w.active.length;
            const items = na + nq + w.fixed.length + (arrow ? 1 : 0);
            return sum(w.active.slice(0, na)) + sum(w.quick.slice(0, nq)) + sum(w.fixed) + (arrow ? w.arrow : 0) + w.gap * items;
        };
        let na = w.active.length, nq = w.quick.length;
        while (nq > 0 && width(na, nq) > avail) nq--;
        while (na > 0 && width(na, nq) > avail) na--;
        return { active: na, quick: nq };
    }

    function clearAll(filters, keys) {
        const next = { ...filters };
        for (const k of keys) next[k] = OFF[k];
        return next;
    }

    return { OFF, ORDER, GROUP, QUICK_LABEL, TOGGLE, visibleGroups, isOn, activeKeys, quickKeys, label, fit, clearAll };
});
