// Slash filters in the search box ("rain /4k /landscape"): parsed per search, never saved. Pure, so the panel page
// loads it as a plain script (window.StockSlashFilters) and the tests require() it.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./filterpills'));
    else root.StockSlashFilters = factory(root.StockFilterPills);
})(typeof self !== 'undefined' ? self : this, FP => {
    const C = (token, label, key, value, alias = []) => ({ token, label, key, value, alias });
    const COMMANDS = [
        C('/landscape', 'Landscape', 'orientation', 'landscape'), C('/portrait', 'Vertical', 'orientation', 'portrait', ['/vertical']), C('/square', 'Square', 'orientation', 'square'),
        C('/hd', 'HD (720p and up)', 'minQuality', '720p'), C('/fullhd', 'Full HD (1080p and up)', 'minQuality', '1080p'), C('/4k', '4K', 'minQuality', '4k'),
        C('/3s', 'Up to 3 s', 'maxLength', 3), C('/10s', 'Up to 10 s', 'maxLength', 10), C('/30s', 'Up to 30 s', 'maxLength', 30), C('/1m', 'Up to 1 min', 'maxLength', 60), C('/2m', 'Up to 2 min', 'maxLength', 120),
        C('/nocredit', 'No credit needed (CC0)', 'cc0Only', true), C('/commercial', 'Commercial use', 'commercialOnly', true),
        C('/noai', 'Hide AI', 'hideAi', true), C('/ai', 'Include AI', 'hideAi', false), C('/noshorts', 'Hide short-form', 'hideShortForm', true),
        C('/stickers', 'Stickers', 'gifType', 'stickers'), C('/latest', 'Newest first', 'sort', 'latest'), C('/popular', 'Most popular', 'sort', 'popular'),
        C('/needs-look', 'Only groups that need a look', 'needsLook', true),
    ];
    const NOT = '/not:';
    const isLink = t => /^https?:\/\/\S+$/i.test(String(t || '').trim());
    const lookup = t => COMMANDS.find(c => c.token === t || c.alias.includes(t));

    // Does this filter apply to the view? sort and exclude follow the search group; needsLook only exists in the folders view.
    function applies(key, ctx) {
        if (key === 'needsLook') return ctx.site === 'folders';
        const show = FP.visibleGroups(ctx);
        if (key === 'sort' || key === 'exclude') return !!show.search;
        return FP.GROUP[key] ? !!show[FP.GROUP[key]] : true;
    }

    // -> { query, filters, bad }: tokens are whitespace-separated words starting with "/". Any bad token applies nothing.
    function parse(raw, ctx) {
        const text = String(raw || '').trim();
        if (isLink(text)) return { query: text, filters: {}, bad: [] };
        const words = [], filters = {}, bad = [];
        for (const w of text.split(/\s+/).filter(Boolean)) {
            const lw = w.toLowerCase();
            if (lw.startsWith(NOT) && lw.length > NOT.length) {
                if (applies('exclude', ctx)) filters.exclude = w.slice(NOT.length).split(',').map(s => s.trim()).filter(Boolean).join(', '); else bad.push(w);
                continue;
            }
            // A word like "a/b" or "/" alone is plain text; only a leading slash plus letters is a filter.
            if (!/^\/[a-z0-9-]+$/i.test(w)) { words.push(w); continue; }
            const c = lookup(lw);
            if (c && applies(c.key, ctx)) filters[c.key] = c.value; else bad.push(w);
        }
        return { query: words.join(' '), filters: bad.length ? {} : filters, bad };
    }

    // The commands matching the word being typed (the last one), applicable ones only, in the Filters panel's order.
    function suggest(raw, ctx) {
        const m = /(?:^|\s)(\/\S*)$/.exec(String(raw || ''));
        if (!m || isLink(raw)) return [];
        const part = m[1].toLowerCase();
        const rank = c => { const i = FP.ORDER.indexOf(c.key); return i < 0 ? 99 : i; };
        const list = [...COMMANDS, C(NOT, 'Leave out words, e.g. /not:cartoon,3d', 'exclude', '')].map((c, i) => ({ c, i }))
            .filter(({ c }) => applies(c.key, ctx) && [c.token, ...c.alias].some(t => t.startsWith(part)))
            .sort((a, b) => rank(a.c) - rank(b.c) || a.i - b.i).map(x => x.c);
        return list.map(c => ({ token: c.token, label: c.label, key: c.key }));
    }

    // Replaces the word at the end with a finished token plus a space (none after "/not:", which wants words).
    const complete = (raw, token) => String(raw || '').replace(/(^|\s)\/\S*$/, `$1${token}${token.endsWith(':') ? '' : ' '}`);

    return { COMMANDS, parse, suggest, complete };
});
