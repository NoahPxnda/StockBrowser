// What Edit library offers and what each action is called. Pure and browser-safe (window.StockEditActions).
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockEditActions = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    // Loose groups of these types are ordered by name; franchises and their groups are ordered by hand.
    const NAME_ORDERED = ['video', 'music', 'sfx', 'image', 'texture', 'illustration', 'gif'];
    const looseByName = ({ division, role, type, parentId }) => NAME_ORDERED.includes(division) && !parentId && role !== 'umbrella' && type !== 'franchise';

    // Sort key before the name: Infinity leaves a group to its name.
    const orderRank = g => (looseByName(g) ? Infinity : g.order ?? Infinity);

    const VIDEO = { item: ['video', 'videos'], group: ['season', 'seasons'], looseGroup: ['series', 'series'], looseHead: 'Series', fr: true };
    const MUSIC = { item: ['track', 'tracks'], group: ['album', 'albums'], looseGroup: ['album', 'albums'], looseHead: 'Albums', fr: true };
    const SOUND = { item: ['sound', 'sounds'], group: ['pack', 'packs'], looseGroup: ['pack', 'packs'], looseHead: 'Packs', fr: false };
    const IMAGE = { item: ['image', 'images'], group: ['gallery', 'galleries'], looseGroup: ['gallery', 'galleries'], looseHead: 'Galleries', fr: false };
    const words = division => (division === 'video' ? VIDEO : division === 'music' ? MUSIC : division === 'sfx' || division === 'audio' ? SOUND : IMAGE);
    const nf = new Intl.NumberFormat('en-US');
    const plural = (n, pair) => `${nf.format(n)} ${n === 1 ? pair[0] : pair[1]}`;
    const itemsWord = (division, n) => plural(n, words(division).item);
    // One group is its bare word, several are counted; a group's word depends on whether it sits in a franchise.
    const groupsWord = (division, n, inFranchise) => { const pair = words(division)[inFranchise ? 'group' : 'looseGroup']; return n === 1 ? pair[0] : plural(n, pair); };
    const placeName = (franchise, divider) => (divider ? `${franchise} › ${divider}` : franchise);
    const quote = s => `“${s.length > 44 ? s.slice(0, 18).trimEnd() + '…' + s.slice(-24).trimStart() : s}”`;

    // Index = the stored colour tag.
    const COLOURS = [['None', 'var(--line-2)'], ['Red', 'var(--danger)'], ['Orange', 'var(--accent)'], ['Yellow', '#e9c25a'], ['Green', 'var(--ok)'], ['Indigo', '#7c78e8'], ['Purple', '#c9a4f5']]
        .map(([name, css], value) => ({ value, name, css }));

    const row = (id, label, extra = {}) => ({ id, label, ...extra });
    const SEP = { sep: true };
    const danger = (id, label, sub, key = 'Del') => row(id, label, { sub, key, danger: true });
    const hideRow = hidden => row('hide', hidden ? 'Show while browsing' : 'Hide while browsing', { key: 'H' });

    function menuRows(c) {
        const w = words(c.division), n = c.count || 1, one = n === 1;
        let rows;
        if (c.kind === 'g') {
            rows = [
                one && row('open', c.open ? 'Close' : 'Open', { key: 'Enter' }),
                one && row('rename', 'Rename', { key: 'F2' }),
                one && row('details', 'Details…', { key: 'I' }),
                one && row('cover', 'Change cover…'),
                one && SEP,
                !one && row('combine', `Combine ${n} into one ${groupsWord(c.division, 1, c.inFranchise)}…`, { key: 'M' }),
                w.fr && row('newFranchise', 'Put in a new franchise', { key: 'G' }),
                w.fr && row('move', 'Move to…'),
                !looseByName({ division: c.division, parentId: c.inFranchise }) && row('top', 'Move to top', { key: 'P' }),
                hideRow(c.hidden),
                SEP,
                danger('ungroup', one ? 'Ungroup' : `Ungroup ${n}`, `${itemsWord(c.division, c.items || 0)} back to Ungrouped`),
            ];
        } else if (c.kind === 'f') {
            rows = [
                one && row('rename', 'Rename', { key: 'F2' }),
                one && row('details', 'Details…', { key: 'I' }),
                one && row('tag', c.tag ? `Tag: ${c.tag}…` : 'Tag…'),
                { id: 'colour', swatches: true, value: one ? c.color || 0 : -1 },
                SEP,
                one && row('addDivider', 'Add divider', { key: 'D' }),
                one && row('toggle', c.shut ? 'Expand' : 'Collapse', { key: 'Enter' }),
                !one && row('mergeFranchises', `Merge into ${quote(c.first)}`),
                row('top', 'Move to top', { key: 'P' }),
                hideRow(c.hidden),
                SEP,
                danger('dissolve', one ? 'Dissolve' : `Dissolve ${n}`, one ? `${plural(c.groups || 0, w.group)} go to ${w.looseHead}` : `Their ${w.group[1]} go to ${w.looseHead}`),
            ];
        } else if (c.kind === 'v') {
            rows = [
                one && row('rename', 'Rename', { key: 'F2' }),
                one && row('addAfter', 'Add divider after', { key: 'D' }),
                one && row('left', 'Move left', { key: 'Alt+←', disabled: !!c.atStart }),
                one && row('right', 'Move right', { key: 'Alt+→', disabled: !!c.atEnd }),
                row('toFranchise', one ? 'Make it a franchise' : `Make ${n} franchises`),
                SEP,
                danger('removeDivider', one ? 'Remove divider' : `Remove ${n} dividers`, `Its ${w.group[1]} stay in ${quote(c.franchise)}`),
            ];
        } else if (c.kind === 'idiv') {
            rows = [row('rename', 'Rename', { key: 'F2' }), SEP, row('removeDivider', 'Remove divider', { key: 'Del', danger: true })];
        } else if (c.kind === 'i') {
            const audio = c.division === 'music' || c.division === 'sfx';
            rows = [
                one && row('preview', 'Quick preview', { key: 'Space' }),
                one && row('rename', 'Rename', { key: 'F2' }),
                one && row('details', 'Details…', { key: 'I' }),
                one && c.panel && audio && row('thisIs', 'This is…'),
                one && c.panel && row('explorer', 'Open in Explorer'),
                one && SEP,
                row('newGroup', `New ${w.looseGroup[0]} from ${one ? 'this ' + w.item[0] : itemsWord(c.division, n)}`, { key: 'N' }),
                row('addTo', 'Add to…'),
                one && c.inGroup && row('divider', c.hasDivider ? 'Remove divider' : 'Start a divider here', { key: 'D' }),
                one && c.inGroup && !audio && row('useCover', 'Use as cover'),
                c.inGroup && SEP,
                c.inGroup && danger('toUngrouped', 'Back to Ungrouped'),
            ];
        } else {
            rows = [
                w.fr && row('newFranchise', 'New franchise'),
                row('selectAll', w.group[0] === w.looseGroup[0] ? `Select all ${w.group[1]}` : `Select all ${w.group[1]} and ${w.looseGroup[1]}`, { key: 'Ctrl+A', disabled: !c.hasGroups }),
                c.hasFranchises && SEP,
                c.hasFranchises && row('foldAll', c.anyOpen ? 'Collapse all franchises' : 'Expand all franchises'),
            ];
        }
        return rows.filter(Boolean);
    }

    const capList = (rows, max = 200) => (rows.length > max ? [...rows.slice(0, max), { label: `and ${nf.format(rows.length - max)} more · type to narrow`, disabled: true }] : rows);
    const placeKey = p => (p.franchise ? `${p.franchise}|${p.divider || ''}` : 'loose');

    // Move to… (groups: places) and Add to… (files: groups).
    // groups mode: { franchises: [{ id, name, dividers: [{ id, name }] }], at: placeKey shared by the selection, or null }
    // items mode: { groups: [{ id, name, path, holds }], fromTray }
    function pickerRows(c, query = '') {
        const w = words(c.division), q = query.trim().toLowerCase();
        const match = r => !q || `${r.label} ${r.path}`.toLowerCase().includes(q);
        if (c.mode === 'groups') {
            const rows = [{ label: w.looseHead, path: 'Not in a franchise', place: {} }];
            for (const f of c.franchises) {
                rows.push({ label: f.name, path: 'Franchise', place: { franchise: f.id } });
                for (const d of f.dividers) rows.push({ label: d.name, path: f.name, place: { franchise: f.id, divider: d.id } });
            }
            return capList(rows.filter(match).map(r => (placeKey(r.place) === c.at ? { ...r, path: 'Already here', disabled: true } : r)));
        }
        const rows = c.fromTray ? [] : [{ label: 'Ungrouped', path: 'Back to Ungrouped', ungrouped: true }];
        for (const g of c.groups) if (!g.holds) rows.push({ label: g.name, path: g.path || (w.fr ? w.looseHead : ''), groupId: g.id });
        return capList(rows.filter(match));
    }

    // Moves ids by delta places; null when any of them is already at that edge. |delta| > 1 is a row step.
    function nudge(order, ids, delta) {
        const out = order.slice(), step = Math.abs(delta);
        const moving = out.filter(id => ids.includes(id));
        if (delta > 0) moving.reverse();
        if (!moving.length || !delta) return null;
        for (const id of moving) {
            const i = out.indexOf(id);
            if (step > 1 && Math.floor(i / step) === Math.floor((delta > 0 ? out.length - 1 : 0) / step)) return null;
            const j = step > 1 ? Math.max(0, Math.min(out.length - 1, i + delta)) : i + delta;
            if (j < 0 || j >= out.length || j === i) return null;
            out.splice(i, 1);
            out.splice(j, 0, id);
        }
        return out;
    }
    const edgeText = (delta, vertical) => (vertical ? `Already in the ${delta < 0 ? 'top' : 'bottom'} row` : `Already ${delta < 0 ? 'first' : 'last'} here`);

    // The key to select once the selected ones are gone: the next one after them, else the nearest before.
    function afterRemoval(visible, selected) {
        const gone = new Set(selected);
        let last = -1;
        visible.forEach((key, i) => { if (gone.has(key)) last = i; });
        return [...visible.slice(last + 1), ...visible.slice(0, Math.max(0, last)).reverse()].find(key => !gone.has(key)) || null;
    }

    // Combine: the groups' files in the dragged order. asDivs starts a divider named after each group on its first file.
    function combinePlan(groups, asDivs) {
        const members = [], names = {};
        let open = false; // a divider runs until the next one: a group's first file must not fall under the one before it
        for (const g of groups) g.items.forEach((it, i) => {
            members.push(it.key);
            const label = asDivs && !i ? [g.name, it.divider].filter(Boolean).join(' › ') : it.divider || (!i && open ? g.name : '');
            if (label) { names[it.key] = label; open = true; }
        });
        return { members, names, dividers: Object.keys(names).length };
    }

    return { combinePlan, NAME_ORDERED, looseByName, orderRank, words, plural, itemsWord, groupsWord, placeName, placeKey, quote, COLOURS, menuRows, pickerRows, nudge, edgeText, afterRemoval };
});
