// Library presentation modes (plain list vs inline expansion). Pure, so the panel page loads it as a
// plain script (window.StockLibraryView) and the tests require() it. Presentation only: nothing here
// changes organization data.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockLibraryView = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    // Folder results expand groups inline; random picks and every other site use the plain list.
    function effective(ctx = {}) {
        return ctx.site === 'folders' && !ctx.random ? 'inline' : 'current';
    }

    // `members` placed right after the group item, each a copy tagged inlineOf; keys already shown are skipped.
    function insertMembers(items, groupKey, members) {
        const at = items.findIndex(i => i.key === groupKey);
        if (at < 0) return items.slice();
        const have = new Set(items.map(i => i.key));
        const add = (members || []).filter(m => !have.has(m.key)).map(m => Object.assign({}, m, { inlineOf: groupKey }));
        return [...items.slice(0, at + 1), ...add, ...items.slice(at + 1)];
    }

    // insertMembers for many groups at once, in one pass: `groups` maps a group key to its members.
    function insertMembersMany(items, groups) {
        const have = new Set(items.map(i => i.key)), out = [];
        for (const item of items) {
            out.push(item);
            const members = groups.get(item.key);
            if (!members) continue;
            for (const m of members) if (!have.has(m.key)) { have.add(m.key); out.push(Object.assign({}, m, { inlineOf: item.key })); }
        }
        return out;
    }

    // Removes a group's inline members and, recursively, the members of groups expanded inside it.
    function removeMembers(items, groupKey) {
        const gone = new Set([groupKey]);
        let grew = true;
        while (grew) {
            grew = false;
            for (const i of items) if (i.inlineOf && gone.has(i.inlineOf) && !gone.has(i.key)) { gone.add(i.key); grew = true; }
        }
        return items.filter(i => !(i.inlineOf && gone.has(i.inlineOf)));
    }

    // Library browse order: franchises, then loose groups, then ungrouped files (dropped when the setting is off).
    // Members of a franchise are not in `items` until it opens, so their sections are laid out by the caller.
    // A franchise is a stable umbrella group or a folder-scan franchise (its members are albums).
    const isFranchise = i => !!i && (i.group?.role === 'umbrella' || i.playlist?.folder === 'franchise');
    function bandLayout(items, { showUngroupedBelow = true } = {}) {
        const franchises = [], loose = [], ungrouped = [], byFilter = []; // byFilter: shown on request, always last
        for (const i of items) {
            if (i.inlineOf) continue;
            if (i.byFilter) byFilter.push(i);
            else if (isFranchise(i)) franchises.push(i);
            else if (i.playlist) loose.push(i);
            else ungrouped.push(i);
        }
        return { franchises, loose, ungrouped: [...(showUngroupedBelow === false ? [] : ungrouped), ...byFilter] };
    }

    // Load more: the ungrouped items to append to the last paint, or null when anything else changed (repaint everything).
    // `prev` holds key arrays from that paint; `next` is a bandLayout result.
    function bandTail(prev, next) {
        if (!prev || !prev.ungrouped?.length) return null;
        const same = (keys, items) => keys.length === items.length && keys.every((k, n) => k === items[n].key);
        if (!same(prev.franchises, next.franchises) || !same(prev.loose, next.loose)) return null;
        const n = prev.ungrouped.length;
        if (next.ungrouped.length < n || !same(prev.ungrouped, next.ungrouped.slice(0, n))) return null;
        return next.ungrouped.slice(n);
    }

    // Any media type: franchises first, then loose groups, then ungrouped files. Stable within each rank.
    const libraryRank = i => (isFranchise(i) ? 0 : i.playlist ? 1 : 2);
    const libraryOrder = items => items.map((i, n) => [libraryRank(i), n, i]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(x => x[2]);

    // A track's shown name without the number the file name starts with ("1. Day by Day", "01 - Intro", "1-03 Theme"):
    // the panel already numbers the rows. A bare "12 Title" loses its number only when it is the row's own number
    // or zero-padded, so "99 Luftballons" stays. Never returns an empty name.
    function trackName(title, no) {
        const t = String(title || '');
        const m = t.match(/^\s*(?:\d{1,2}[-.]\d{1,3}|\d{1,3})(?:\s*[.)\]:_\-–—]\s*|\s+)/);
        if (!m) return t;
        const rest = t.slice(m[0].length).trim();
        if (!rest) return t;
        const num = m[0].trim().replace(/[^\d.-]+$/, '');
        const punct = /[.)\]:_\-–—]\s*$/.test(m[0].trimEnd()) || /^\d{1,2}[-.]\d/.test(num);
        return punct || /^0\d/.test(num) || Number(num) === Number(no) ? rest : t;
    }
    // A coverless album gets one of the 10 board tints (theme.css .a1-.a10), stable per key.
    function coverTint(key) {
        let h = 0;
        for (const c of String(key || '')) h = (h * 31 + c.charCodeAt(0)) >>> 0;
        return 1 + h % 10;
    }

    // Up to n distinct items in random order (Fisher-Yates on a copy).
    function pickRandom(items, n, rnd = Math.random) {
        const list = [...new Map(items.map(i => [i.key, i])).values()];
        for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; }
        return list.slice(0, n);
    }

    // "Find in library": franchises, dividers, groups, then at most 40 files (grouped ones in tree order, then ungrouped).
    function treeMatches(tree, ungrouped, query, looseHead) {
        const q = String(query || '').trim().toLowerCase();
        if (!q || !tree) return [];
        const hit = name => String(name).toLowerCase().includes(q);
        const franchises = [], dividers = [], groups = [], items = [];
        const files = (g, franchiseKey) => { for (const x of g.files) if (hit(x.name)) items.push({ type: 'i', key: x.key, name: x.name, path: g.name, groupKey: g.key, franchiseKey }); };
        for (const f of tree.franchises) {
            if (hit(f.name)) franchises.push({ type: 'f', key: f.key, name: f.name, path: 'Franchise' });
            for (const s of f.sections) if (hit(s.name)) dividers.push({ type: 'v', key: s.id, name: s.name, path: f.name, franchiseKey: f.key, sectionId: s.id });
            for (const g of f.groups) {
                const section = f.sections.find(s => s.id === g.sectionId);
                if (hit(g.name)) groups.push({ type: 'g', key: g.key, name: g.name, path: f.name + (section ? ' › ' + section.name : ''), franchiseKey: f.key, sectionId: g.sectionId || undefined });
                files(g, f.key);
            }
        }
        for (const g of tree.loose) {
            if (hit(g.name)) groups.push({ type: 'g', key: g.key, name: g.name, path: looseHead });
            files(g);
        }
        for (const x of ungrouped) if (hit(x.title)) items.push({ type: 'i', key: x.key, name: x.title, path: 'Ungrouped' });
        return [...franchises, ...dividers, ...groups, ...items.slice(0, 40)];
    }

    // What the footer and the crumb name: the items in the top-level groups plus the loose ones.
    function countsOf(items) {
        const top = items.filter(i => !i.inlineOf && !i.group?.hidden);
        const groups = top.filter(i => i.playlist && !isFranchise(i));
        const ungrouped = top.filter(i => !i.playlist).length;
        return { n: groups.reduce((s, i) => s + (i.playlist.count || 0), 0) + ungrouped, groups: groups.length, ungrouped };
    }

    return { countsOf, treeMatches, effective, insertMembers, insertMembersMany, removeMembers, isFranchise, bandLayout, bandTail, libraryOrder, trackName, coverTint, pickRandom };
});
