// Credits text for the clips on a timeline, ready to paste. Pure, so the panel page loads it as a
// plain script (window.StockCredits) and the tests require() it.
//
// A clip: { title, author, site, license, link, credit, usage }. `usage` is the file's own
// attribution text from the site (e.g. "Music by X from Pixabay"); when there is one it replaces
// the generated line. The end card only lists names, so it keeps using the author.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockCredits = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const STYLES = {
        youtube: 'YouTube description',
        endcard: 'End card (names only)',
        lines: 'Plain lines',
    };

    const clean = s => String(s || '').replace(/\s+/g, ' ').trim();

    // The current plain line: "Title" by Author (Site), Licence – link
    function plainLine(c) {
        if (clean(c.usage)) return clean(c.usage);
        return `"${clean(c.title)}" by ${clean(c.author) || 'unknown'} (${clean(c.site)}), ${clean(c.license)}${c.link ? ` – ${c.link}` : ''}`;
    }

    // One line of the YouTube block; the site is the group heading above it.
    function youtubeLine(c) {
        if (clean(c.usage)) return `- ${clean(c.usage)}`;
        const parts = [`"${clean(c.title)}"${clean(c.author) ? ` by ${clean(c.author)}` : ''}`];
        if (clean(c.license)) parts.push(clean(c.license));
        if (c.link) parts.push(c.link);
        return `- ${parts.join(' – ')}`;
    }

    // Clips by site, sites in alphabetical order, clips in the order given.
    function bySite(list) {
        const groups = new Map();
        for (const c of list) {
            const site = clean(c.site) || 'Other';
            if (!groups.has(site)) groups.set(site, []);
            groups.get(site).push(c);
        }
        return [...groups.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    }

    const unique = arr => [...new Set(arr)];

    function format(list, style = 'youtube') {
        list = (list || []).filter(Boolean);
        if (!list.length) return '';
        if (style === 'lines') return unique(list.map(plainLine)).join('\n');
        if (style === 'endcard') {
            return bySite(list).map(([site, clips]) => {
                const names = unique(clips.map(c => clean(c.author)).filter(Boolean));
                return names.length ? `${site}: ${names.join(', ')}` : site;
            }).join('\n');
        }
        const blocks = bySite(list).map(([site, clips]) => [site, ...unique(clips.map(youtubeLine))].join('\n'));
        return ['Credits', '', blocks.join('\n\n')].join('\n');
    }

    // Dialog sections: clips on the timeline first, each split into needs-credit and free.
    function groupCredits(list) {
        const split = items => ({ needs: items.filter(c => c.credit), free: items.filter(c => !c.credit) });
        list = (list || []).filter(Boolean);
        const on = list.filter(c => c.onTimeline);
        return { hasTimeline: on.length > 0, timeline: split(on), rest: split(list.filter(c => !c.onTimeline)) };
    }

    // The three buckets of the Credits dialog: clips that need credit, clips with no licence text (check the rights), the rest.
    function bucketCredits(list) {
        list = (list || []).filter(Boolean);
        const needs = list.filter(c => c.credit), rest = list.filter(c => !c.credit);
        return { needs, rights: rest.filter(c => !clean(c.license)), free: rest.filter(c => clean(c.license)) };
    }

    return { STYLES, format, plainLine, groupCredits, bucketCredits };
});
