// What dropping something in Edit library does, and the caption that says so. Pure and browser-safe (window.StockEditDrop).
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./editactions'));
    else root.StockEditDrop = factory(root.StockEditActions);
})(typeof self !== 'undefined' ? self : this, A => {
    // Which targets take each kind: g groups, i files, f franchises, v dividers.
    const FILES = ['group', 'sec', 'frloose', 'fr', 'loose', 'tray', 'tree-fr', 'tree-sec', 'tree-loose', 'tree-g', 'drawer', 'item'];
    const ACC = { g: FILES, i: FILES, f: ['fr', 'tree-fr'], v: ['sec', 'fr', 'tree-fr', 'tree-sec', 'loose', 'tree-loose'] };

    const cap = s => s[0].toUpperCase() + s.slice(1);
    const a = word => `${/^[aeiou]/i.test(word) ? 'an' : 'a'} ${word}`;
    const share = (rect, x, y) => ({ x: (x - rect.left) / rect.width, y: (y - rect.top) / rect.height });

    // 'before', 'on' or 'after'. loose: the target group is ordered by name. head: a franchise band's header box.
    function zoneOf(type, kind, rect, x, y, { audio, loose, head } = {}) {
        const r = share(rect, x, y);
        const split = (at, low, high) => (at < low ? 'before' : at > high ? 'after' : 'on');
        if (type === 'group' && kind === 'g') return loose ? 'on' : split(r.x, 0.25, 0.75);
        if (type === 'item' && kind === 'i') return (audio ? r.y : r.x) < 0.5 ? 'before' : 'after';
        if (type === 'tree-fr' && kind === 'f') return split(r.y, 0.3, 0.7);
        if (type === 'sec' && kind === 'v') return r.x < 0.5 ? 'before' : 'after';
        if (type === 'tree-sec' && kind === 'v') return r.y < 0.5 ? 'before' : 'after';
        if (type === 'fr' && kind === 'f' && head) {
            // On the head means "into"; above or below its middle means before or after.
            if (y >= head.top + head.height * 0.25 && y <= head.top + head.height * 0.75) return 'on';
            return y < head.top + head.height * 0.25 || y < rect.top + rect.height / 2 ? 'before' : 'after';
        }
        return 'on';
    }

    const res = (caption, label, steps, after) => ({ ok: true, cap: caption, label, steps, ...(after ? { after } : {}) });
    const bad = why => ({ ok: false, why });
    const entry = (id, label, sub, ico, steps, rest) => ({ id, label, sub, ico, steps, ...rest });
    // The list with ids moved to just before or after the target; no target puts them last.
    const placed = (list, ids, target, after) => {
        const out = list.filter(x => !ids.includes(x)), at = out.indexOf(target);
        out.splice(at < 0 ? out.length : at + (after ? 1 : 0), 0, ...ids);
        return out;
    };

    // Why a place that takes nothing of this kind refuses it, or null.
    function noDropWhy(kind, division, fromTray) {
        const w = A.words(division);
        if (kind === 'f') return 'A franchise only goes beside or into another franchise';
        if (kind === 'v') return 'A divider goes inside a franchise, or becomes one';
        if (kind === 'g') return `${cap(w.group[1])} can't go inside ${a(w.group[0])}`;
        return fromTray ? 'Already in Ungrouped' : null;
    }
    // The caption while over nothing in particular.
    function idleText(kind, division) {
        const w = A.words(division);
        if (kind === 'f') return 'Drop on a franchise';
        if (kind === 'v') return 'Drop beside a divider or on a franchise';
        if (kind === 'g') return `Drop on a place or another ${w.group[0]}`;
        return `Drop on ${a(w.group[0])} or a place`;
    }

    // ctx: { division, groups, sections (both in shown order), counts: Map(groupId → files), members(groupId) → file keys }
    // drag: { k, ids, fromTray }; group and franchise ids, file keys, or "franchise|divider".
    // target: { type, zone, f, v, g, i }
    function resolveDrop(ctx, drag, target) {
        const { k, ids } = drag, { type, zone = 'on' } = target, { division } = ctx, w = A.words(division);
        if (!ACC[k]?.includes(type)) return null;
        const n = ids.length;
        const idle = why => ({ ok: false, idle: true, why: why || idleText(k, division) });
        const byId = id => ctx.groups.find(g => g.id === id);
        const section = id => ctx.sections.find(s => s.id === id);
        const intoPlace = type === 'sec' || type === 'tree-sec' ? { fid: target.f, sid: target.v || null }
            : ['frloose', 'fr', 'tree-fr'].includes(type) ? { fid: target.f, sid: null } : { fid: null, sid: null };
        const placeText = p => (p.fid ? A.placeName(byId(p.fid)?.name, p.sid && section(p.sid)?.name) : w.looseHead);

        if (k === 'g') {
            const dragged = ids.map(byId);
            if (dragged.some(g => !g)) return null;
            const inFranchise = dragged.every(g => g.parentId);
            const what = n === 1 ? A.quote(dragged[0].name) : A.groupsWord(division, n, inFranchise);
            const files = list => list.reduce((sum, id) => sum + (ctx.counts.get(id) || 0), 0);
            if (type === 'group' || type === 'tree-g') {
                const to = byId(target.g);
                if (!to) return null;
                if (ids.includes(to.id)) return idle();
                const next = after => {
                    const siblings = ctx.groups.filter(g => g.division === to.division && g.parentId === to.parentId).map(g => g.id);
                    return [{ edit: { action: 'move', keys: ids, targetId: to.parentId, sectionId: to.sectionId || null, order: placed(siblings, ids, to.id, after) } }];
                };
                if (zone !== 'on' && to.parentId) return res(`Move next to ${A.quote(to.name)}`, `Moved ${what} next to ${A.quote(to.name)}`, next(zone === 'after'), { select: ids[0] });
                const word = w[to.parentId ? 'group' : 'looseGroup'][0], all = [to.id, ...ids];
                const merge = [{ edit: { action: 'merge', keys: ids, targetId: to.id } }], combine = { id: 'combine', ids: all };
                if (!w.fr) return { ok: true, cap: `Combine into one ${word}…`, act: combine };
                const menu = [entry('combine', `Combine into one ${word}…`, `${A.itemsWord(division, files(all))} in total`, 'merge', merge, { act: combine })];
                if (to.parentId) {
                    const franchise = byId(to.parentId)?.name, divider = to.sectionId && section(to.sectionId)?.name;
                    menu.push(entry('nextTo', 'Put next to it', A.placeName(franchise, divider), 'arrow', next(true),
                        { done: `Moved ${what} next to ${A.quote(to.name)}`, after: { select: ids[0] } }));
                } else {
                    menu.push(entry('newFranchise', n === 1 ? 'Put both in a new franchise' : `Put all ${n + 1} in a new franchise`, 'Name it next', 'layers',
                        [{ edit: { action: 'create', keys: all, role: 'umbrella', label: 'New franchise' } }], { act: { id: 'newFranchise', ids: all } }));
                }
                return { ok: true, cap: `Drop on ${A.quote(to.name.length > 28 ? to.name.slice(0, 27).trimEnd() + '…' : to.name)}`, menu };
            }
            if (type === 'drawer' || type === 'item') {
                const to = byId(target.g), word = w[to?.parentId ? 'group' : 'looseGroup'][0];
                const subject = n === 1 ? cap(a(w[inFranchise ? 'group' : 'looseGroup'][0])) : cap(what);
                return bad(`${subject} can't go inside ${a(word)}`);
            }
            if (type === 'tray') {
                const back = `${A.itemsWord(division, files(ids))} back to Ungrouped`;
                return res(`Ungroup · ${back}`, `Ungrouped ${what} · ${back}`, ids.map(id => ({ edit: { action: 'ungroup', keys: [id] } })));
            }
            const p = intoPlace, name = placeText(p);
            if (dragged.every(g => g.parentId === p.fid && (!p.fid || (g.sectionId || null) === p.sid))) return bad(`Already in ${p.fid ? A.quote(name) : name}`);
            return res(`Move ${p.fid ? 'into' : 'to'} ${name}`, `Moved ${what} to ${name}`,
                [{ edit: { action: 'move', keys: ids, targetId: p.fid, ...(p.fid ? { sectionId: p.sid } : {}) } }], { select: ids[0] });
        }

        if (k === 'i') {
            const iw = A.itemsWord(division, n);
            if (['group', 'tree-g', 'drawer', 'item'].includes(type)) {
                const to = byId(target.g);
                if (!to) return null;
                const members = ctx.members(to.id), mine = ids.every(id => members.includes(id)), name = A.quote(to.name);
                if (type === 'item') {
                    if (ids.includes(target.i)) return idle();
                    const order = placed(members.includes(target.i) ? members : [target.i], ids, target.i, zone === 'after');
                    const steps = [{ edit: { action: 'move', keys: ids, targetId: to.id, members: order } }];
                    return mine ? res(n === 1 ? 'Move here' : `Move ${iw} here`, `Reordered ${name}`, steps)
                        : res(`Add ${iw} to ${name} here`, `Added ${iw} to ${name}`, steps);
                }
                if (mine) return type === 'drawer' ? idle(`Drop between two ${w.item[1]} to reorder`) : bad(`Already in ${name}`);
                return res(`Add ${iw} to ${name}`, `Added ${iw} to ${name}`, [{ edit: { action: 'move', keys: ids, targetId: to.id } }], { select: to.id });
            }
            if (type === 'tray') return drag.fromTray ? bad('Already in Ungrouped') : res(`Back to Ungrouped · ${iw}`, `${iw} back to Ungrouped`, [{ edit: { action: 'remove', keys: ids } }]);
            const p = intoPlace;
            const caption = p.fid ? `New ${w.group[0]} in ${placeText(p)} · ${iw}` : `New ${w.looseGroup[0]} · ${iw}`;
            return { ok: true, cap: caption, act: { id: 'newGroup', ids, place: p } };
        }

        if (k === 'f') {
            const to = byId(target.f);
            if (!to) return null;
            if (ids.includes(to.id)) return idle();
            const first = byId(ids[0]), what = n === 1 ? A.quote(first?.name || '') : `${n} franchises`, name = A.quote(to.name);
            if (zone !== 'on') {
                const all = ctx.groups.filter(g => g.division === to.division && g.role === 'umbrella').map(g => g.id);
                return res(`Move ${zone === 'before' ? 'above' : 'below'} ${name}`, `Moved ${what}`,
                    [{ edit: { action: 'reorder', division, parentId: null, order: placed(all, ids, to.id, zone === 'after') } }], { select: ids[0] });
            }
            const dividers = ctx.sections.filter(s => s.groupId === ids[0]).length;
            const children = ctx.groups.filter(g => g.parentId === ids[0]).length;
            const sub = n === 1 && dividers ? `${dividers === 1 ? 'Its divider goes' : `Its ${dividers} dividers go`}; its ${A.plural(children, w.group)} go under one divider`
                : `${what} ${n === 1 ? 'becomes a divider' : 'become dividers'}`;
            const after = { select: to.id };
            return { ok: true, cap: `Into ${name}: choose…`, menu: [
                entry('nest', n === 1 ? `Add as a divider in ${name}` : `Add as ${n} dividers in ${name}`, sub, 'divider',
                    [{ edit: { action: 'nest', keys: ids, targetId: to.id } }], { done: `Added ${what} as a divider in ${name}`, after }),
                entry('merge', `Merge into ${name}`, `Its dividers and ${w.group[1]} join it`, 'merge',
                    [{ edit: { action: 'merge', keys: ids, targetId: to.id } }], { done: `Merged ${what} into ${name}`, after }),
            ] };
        }

        const dividers = ids.map(id => { const [owner, sid] = id.split('|'); return { owner, sid }; });
        const sids = dividers.map(d => d.sid);
        const what = n === 1 ? A.quote(section(sids[0])?.name || '') : `${n} dividers`;
        const to = byId(target.f);
        // Foreign dividers move across one by one; ones already there are then put in order.
        const move = (beforeId, afterId) => {
            const own = ctx.sections.filter(s => s.groupId === to.id).map(s => s.id);
            const list = own.filter(id => !sids.includes(id));
            let at = beforeId ? list.indexOf(beforeId) : afterId ? list.indexOf(afterId) + 1 : list.length;
            if (at < 0) at = list.length;
            const before = list[at] || null;
            const steps = dividers.filter(d => d.owner !== to.id)
                .map(d => ({ sections: { action: 'moveSection', groupId: d.owner, sectionId: d.sid, destinationId: to.id, before } }));
            if (dividers.some(d => d.owner === to.id)) {
                list.splice(at, 0, ...sids);
                steps.push({ sections: { action: 'reorderSections', groupId: to.id, order: list } });
            }
            return steps;
        };
        if (type === 'sec' || type === 'tree-sec') {
            if (!to) return null;
            if (!target.v) return type === 'sec' ? res(`Move to the end of ${A.quote(to.name)}`, `Moved ${what}`, move()) : null;
            if (sids.includes(target.v)) return idle();
            const after = zone === 'after';
            return res(`Move ${after ? 'after' : 'before'} ${A.quote(section(target.v)?.name || '')}`, `Moved ${what}`,
                move(after ? null : target.v, after ? target.v : null));
        }
        if (type === 'fr' || type === 'tree-fr') return to ? res(`Move to the end of ${A.quote(to.name)}`, `Moved ${what} to ${A.quote(to.name)}`, move()) : null;
        return { ok: true, cap: n === 1 ? `Make ${what} its own franchise` : `Make ${what} franchises`, act: { id: 'toFranchise', ids } };
    }

    return { ACC, zoneOf, resolveDrop, noDropWhy, idleText };
});
