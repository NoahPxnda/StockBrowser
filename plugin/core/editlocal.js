// Edit library's instant edits: applies one draft step to the page's own copy of the library.
// Pure and browser-safe (window.StockEditLocal). The draft in the main process still checks every step;
// a step this cannot show returns null and the page reloads from the draft instead.
//   view = { items, inline, tray }: state.items, the franchise members by franchise key ({ items, sections }), the Ungrouped files.
//   ctx  = { files: { key: { item, home } } } for files that sit in a group: the card and the id of the group holding it.
// apply() never changes what it is given (changed rows are copied); `undo` is the view as it was.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockEditLocal = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const byName = (a, b) => String(a.title).localeCompare(String(b.title), undefined, { numeric: true });
    const only = (edit, ...allowed) => Object.keys(edit).every(k => ['action', 'keys', 'expectedRevision', 'confirmation', ...allowed].includes(k));
    const looseGroup = i => !i.inlineOf && i.playlist && i.group?.role === 'set';

    // Copies of one group card wherever it is drawn (the list, and the members of its franchise); null when it is nowhere.
    function patchGroup(view, id, change) {
        let hit = false;
        const fix = list => list.map(i => {
            if (i.group?.id !== id) return i;
            hit = true;
            return change({ ...i, group: { ...i.group }, ...(i.playlist ? { playlist: { ...i.playlist } } : {}) });
        });
        const items = fix(view.items), inline = {};
        for (const [key, entry] of Object.entries(view.inline)) inline[key] = entry.items.some(i => i.group?.id === id) ? { ...entry, items: fix(entry.items) } : entry;
        return hit ? { ...view, items, inline } : null;
    }
    const find = (view, id) => view.items.find(i => i.group?.id === id) || Object.values(view.inline).flatMap(e => e.items).find(i => i.group?.id === id);
    const franchiseItem = (view, id) => { const f = view.items.find(i => i.group?.id === id); return f?.group.role === 'umbrella' ? f : null; };
    const named = (i, label) => ({ ...i, title: i.show ? `${i.show} · ${label}` : label, group: { ...i.group, album: label } });

    // A franchise shows how many groups and files it holds (a copy of its card is changed).
    function bump(franchise, member, sign) {
        const pl = franchise.playlist;
        if (!pl) return;
        pl.count = Math.max(0, (pl.count || 0) + sign);
        if (!pl.parts) return;
        const parts = { ...pl.parts }, files = member.playlist?.count || 0;
        for (const k of Object.keys(parts)) {
            if (k === `${pl.unit}s`) parts[k] = Math.max(0, parts[k] + sign);
            else if (member.playlist?.unit && k === `${member.playlist.unit}s`) parts[k] = Math.max(0, parts[k] + sign * files);
        }
        pl.parts = parts;
    }

    function details(view, edit) {
        const { keys, label, hidden, color } = edit;
        if (!only(edit, 'label', 'hidden', 'color') || !keys?.length) return null;
        if (keys.length === 1 && view.tray.some(f => f.key === keys[0])) { // a file: only its name
            if (hidden !== undefined || color !== undefined || !label) return null;
            return { ...view, tray: view.tray.map(f => (f.key === keys[0] ? { ...f, title: label } : f)) };
        }
        if (label !== undefined && keys.length !== 1) return null;
        let out = view;
        for (const id of keys) {
            out = out && patchGroup(out, id, i => {
                const g = i.group;
                if (hidden !== undefined) { if (hidden) g.hidden = true; else delete g.hidden; }
                if (color !== undefined) { if (color || g.role === 'umbrella') g.color = color; else delete g.color; }
                return label !== undefined ? named(i, label) : i;
            });
            if (!out) return null;
        }
        return out;
    }

    // Loose groups are ordered by name.
    function insertLoose(items, p) {
        const next = items.findIndex(i => looseGroup(i) && byName(i, p) > 0), last = items.map(looseGroup).lastIndexOf(true);
        const at = next >= 0 ? next : last >= 0 ? last + 1 : items.length;
        return [...items.slice(0, at), p, ...items.slice(at)];
    }

    // A new loose group made of tray files; ctx.make(label, fileCount) builds its card (the page knows the card's shape).
    function create(view, edit, ctx) {
        if (edit.role === 'umbrella' || !ctx.make || !only(edit, 'label', 'division', 'role') || !edit.label) return null;
        const inTray = new Set(view.tray.map(f => f.key));
        if (!(edit.keys || []).every(k => inTray.has(k))) return null;
        const moved = new Set(edit.keys);
        return { ...view, items: insertLoose(view.items, ctx.make(edit.label, moved.size)), tray: view.tray.filter(f => !moved.has(f.key)) };
    }

    // Groups into a franchise (targetId) or out of one (null), at the end of a divider.
    function moveGroups(view, edit) {
        const { keys, targetId = null } = edit;
        if (!only(edit, 'targetId', 'sectionId')) return null;
        const target = targetId ? franchiseItem(view, targetId) : null;
        if (targetId && (!target || !view.inline[target.key])) return null; // not a franchise, or its members are not loaded
        const sectionId = target && edit.sectionId ? edit.sectionId : null;
        if (sectionId && !view.inline[target.key].sections?.some(s => s.id === sectionId)) return null;
        const moving = keys.map(id => find(view, id));
        if (moving.some(m => !m || m.group.role !== 'set' || m.group.id === targetId)) return null;
        const gone = new Set(keys), copies = new Map(), inline = { ...view.inline };
        const franchise = key => {
            if (!copies.has(key)) { const f = view.items.find(i => i.key === key); copies.set(key, { ...f, playlist: { ...f.playlist } }); }
            return copies.get(key);
        };
        for (const m of moving) {
            if (m.inlineOf) bump(franchise(m.inlineOf), m, -1);
            if (target) bump(franchise(target.key), m, 1);
        }
        let items = view.items.filter(i => !gone.has(i.group?.id)).map(i => copies.get(i.key) || i);
        for (const [key, entry] of Object.entries(inline)) if (entry.items.some(i => gone.has(i.group?.id))) inline[key] = { ...entry, items: entry.items.filter(i => !gone.has(i.group?.id)) };
        const placed = moving.map(({ inlineOf, ...m }) => (target ? { ...m, inlineOf: target.key, sectionId } : { ...m, sectionId: null }));
        if (target) {
            inline[target.key] = { ...inline[target.key], items: [...inline[target.key].items, ...placed] };
            let end = items.findIndex(i => i.key === target.key);
            while (items[end + 1]?.inlineOf === target.key) end++;
            items = [...items.slice(0, end + 1), ...placed, ...items.slice(end + 1)];
        } else {
            for (const p of [...placed].sort(byName)) items = insertLoose(items, p);
        }
        return { ...view, items, inline };
    }

    // Files into a group, or (remove) back to Ungrouped.
    function moveFiles(view, edit, ctx) {
        const { keys, action, targetId } = edit;
        if (!only(edit, 'targetId')) return null;
        const inTray = new Set(view.tray.map(f => f.key)), count = new Map(), back = [];
        const add = (id, n) => count.set(id, (count.get(id) || 0) + n);
        for (const key of keys) {
            const held = ctx.files?.[key];
            if (inTray.has(key)) { if (action === 'remove') return null; }
            else if (held) { add(held.home, -1); if (action === 'remove') back.push(held.item); }
            else return null;
            if (action === 'move') add(targetId, 1);
        }
        if (action === 'move' && find(view, targetId)?.group.role !== 'set') return null;
        let out = view;
        for (const [id, n] of count) {
            if (!n) continue;
            out = patchGroup(out, id, i => { i.playlist.count = Math.max(0, (i.playlist.count || 0) + n); return i; });
            if (!out) return null;
        }
        const moved = new Set(keys);
        let tray = out.tray.filter(f => !moved.has(f.key));
        for (const item of back) {
            const at = tray.findIndex(f => byName(f, item) > 0);
            tray = at < 0 ? [...tray, item] : [...tray.slice(0, at), item, ...tray.slice(at)];
        }
        return { ...out, tray };
    }

    function section(view, { action, groupId, sectionId, label }) {
        if (action !== 'rename' || !sectionId || !label) return null;
        const f = franchiseItem(view, groupId), entry = f && view.inline[f.key];
        if (!entry?.sections?.some(s => s.id === sectionId)) return null;
        return { ...view, inline: { ...view.inline, [f.key]: { ...entry, sections: entry.sections.map(s => (s.id === sectionId ? { ...s, label } : s)) } } };
    }

    function apply(view, step, ctx = {}) {
        const edit = step.edit;
        let out = null;
        if (step.sections) out = section(view, step.sections);
        else if (edit?.action === 'rename' && edit.keys?.length === 1 && edit.label && only(edit, 'label')) out = patchGroup(view, edit.keys[0], i => named(i, edit.label));
        else if (edit?.action === 'details') out = details(view, edit);
        else if (edit?.action === 'create') out = create(view, edit, ctx);
        else if ((edit?.action === 'move' || edit?.action === 'remove') && edit.keys?.length) {
            const groups = edit.keys.map(k => !!find(view, k));
            if (groups.every(Boolean)) out = moveGroups(view, edit.action === 'remove' ? { ...edit, targetId: null } : edit);
            else if (!groups.some(Boolean)) out = moveFiles(view, edit, ctx);
        }
        return out ? { view: out, undo: view } : null;
    }

    return { apply };
});
