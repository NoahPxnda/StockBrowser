// Edit mode dialogs (chunk 210): Details for a group, franchise or file, and Merge for several groups.
// app.js creates it once with the panel's helpers. Both dialogs change nothing until their button is pressed;
// Details changes (cover included) apply on Save; Cancel discards them.
window.StockEditDialogs = function createEditDialogs({ api, h, icon, toast, appearance, groupArtwork, fileUrl, state, openCoverEditor, openCoverChoices, frameEditor, apply, refresh, done }) {
    const COLORS = [1, 2, 3, 4, 5, 6];
    const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

    // A row of 7 buttons: colours 1-6, then none. The current one is aria-pressed.
    const COLOUR_NAMES = window.StockEditActions.COLOURS.map(c => c.name);
    function colorDots(current, pick) {
        const row = h('div', { class: 'cdots', role: 'group', 'aria-label': 'Colour tag', style: 'padding:2px 0' });
        let value = current || 0;
        const dots = [...COLORS, 0].map(n => h('button', { type: 'button', class: 'edit-dot', 'data-color': n, title: COLOUR_NAMES[n], 'aria-label': COLOUR_NAMES[n], 'aria-pressed': String(n === value),
            onclick: () => { value = n; dots.forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.color) === n))); pick(n); } }));
        row.append(...dots);
        return row;
    }

    function shell(label, opener, width) {
        const dlg = h('dialog', { class: width ? 'dlg edit-dlg' : 'settings tags-dlg group-editor edit-dlg', 'aria-label': label, ...(width ? { style: `width:${width}px` } : {}) });
        dlg.addEventListener('close', () => { dlg.remove(); opener?.focus?.({ preventScroll: true }); }, { once: true });
        return dlg;
    }

    const GRIP = () => { const n = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); n.setAttribute('width', '10'); n.setAttribute('height', '14'); n.setAttribute('viewBox', '0 0 10 14'); n.setAttribute('fill', 'var(--text-3)'); n.setAttribute('aria-hidden', 'true'); n.innerHTML = [3, 7, 11].flatMap(y => [3, 7].map(x => `<circle cx="${x}" cy="${y}" r="1.2"/>`)).join(''); return n; };
    const clock = sec => Number.isFinite(sec) && sec > 0 ? `${Math.floor(sec / 60)}:${String(Math.round(sec % 60)).padStart(2, '0')}` : '';

    // Scrolls the box around a dragged row or cover while the pointer is held near its top or bottom edge.
    function edgeScroller() {
        let since = null;
        return (from, x, y, now) => {
            let box = from;
            while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement;
            const rect = box?.getBoundingClientRect(), speed = window.StockEdgeScroll.edgeSpeed;
            if (!rect || !speed(rect, x, y, Infinity)) { since = null; return false; }
            since ??= now;
            const before = box.scrollTop;
            box.scrollTop += speed(rect, x, y, now - since);
            return box.scrollTop !== before;
        };
    }

    // Drag rows (or Alt+Up / Alt+Down on a focused row) to reorder the tracks.
    function trackList(members, onChange) {
        const ol = h('ol', { class: 'edit-tracks', 'aria-label': 'Track order' });
        let order = [...members], dragging = null;
        const scroll = edgeScroller();
        ol.addEventListener('dragover', e => scroll(ol, e.clientX, e.clientY, e.timeStamp));
        const move = (from, to, focusKey) => {
            if (to < 0 || to >= order.length || from === to) return;
            order.splice(to, 0, order.splice(from, 1)[0]);
            paint(focusKey); onChange(order.map(m => m.key));
        };
        function paint(focusKey) {
            ol.replaceChildren(...order.map((m, i) => h('li', { class: 'trk edit-track', style: 'grid-template-columns:14px 22px minmax(0,1fr) auto;height:30px', tabindex: '0', draggable: 'true', 'data-key': m.key, 'aria-label': `${i + 1}. ${m.title}`,
                onkeydown: e => { if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); e.stopPropagation(); move(i, i + (e.key === 'ArrowUp' ? -1 : 1), m.key); } },
                ondragstart: e => { dragging = i; e.dataTransfer?.setData('text/plain', m.key); },
                ondragover: e => e.preventDefault(),
                ondrop: e => { e.preventDefault(); if (dragging !== null) move(dragging, i, m.key); dragging = null; } },
            GRIP(), h('span', { class: 'no', text: String(i + 1) }), h('span', { class: 'nm trunc', text: m.title }), h('span', { class: 'd', text: clock(m.duration) }))));
            if (focusKey) [...ol.children].find(li => li.dataset.key === focusKey)?.focus?.();
        }
        paint();
        return ol;
    }

    const coverUrl = m => m?.localThumb ? fileUrl(m.localThumb) : (m?.thumb || '');
    const coverTile = (m, extra = {}) => { const u = coverUrl(m); return h('div', { class: 'cover', style: u ? `background:center/cover url("${u}")` : 'background:var(--raised)', ...extra }); };

    // Details for a file (rename only), an album (cover frame, name, artist, track order) or a franchise (name, colour, sections).
    async function openDetailsDialog(item) {
        if (!item) return;
        const group = item.group;
        if (!group) return openFileDetails(item);
        return group.role === 'umbrella' ? openFranchiseDetails(item) : openAlbumDetails(item);
    }

    function dialogBody(dlg, { title, sub, body, onSave, canSave, error, width }) {
        const save = h('button', { type: 'submit', class: 'btn primary' }, 'Save');
        const form = h('form', { onsubmit: async e => {
            e.preventDefault();
            if (!canSave()) return;
            save.disabled = true;
            try { await onSave(); dlg.close(); } catch (err) { error.textContent = err.message; error.hidden = false; save.disabled = false; }
        } },
        h('div', { class: 'dlg-h' }, h('span', { class: 'grow', text: title }), h('span', { class: 't3', style: 'font-size:12px;font-weight:400', text: sub })),
        body, error,
        h('div', { class: 'dlg-f' }, h('button', { type: 'button', class: 'btn ghost', onclick: () => dlg.close() }, 'Cancel'), save));
        dlg.append(form);
        document.body.append(dlg); dlg.showModal();
        return save;
    }

    function openFileDetails(item) {
        const dlg = shell('Details', document.activeElement, 400);
        const name = h('input', { class: 'input', 'aria-label': 'Name', autocomplete: 'off', required: true, value: item.title || '' });
        name.value = item.title || '';
        const error = h('p', { role: 'alert', class: 'muted small', hidden: true, style: 'margin:0 16px 8px' });
        const save = dialogBody(dlg, { title: 'Details', sub: 'File', error, canSave: () => !!name.value.trim(),
            body: h('div', { style: 'padding:14px 16px' }, h('div', { class: 'field' }, h('label', { text: 'Name' }), name)),
            onSave: async () => { if (name.value.trim() !== item.title) await apply({ action: 'details', keys: [item.key], label: name.value.trim() }); } });
        name.addEventListener('input', () => { save.disabled = !name.value.trim(); });
        name.focus();
    }

    async function openAlbumDetails(item) {
        const group = item.group, opener = document.activeElement;
        let members = [];
        try { members = (await api.openPlaylist(item.key, { category: item.category })).items || []; } catch { /* the lists below stay empty */ }
        const dlg = shell('Details', opener, 660);
        const name = h('input', { class: 'input', 'aria-label': 'Name', autocomplete: 'off', required: true, value: item.title || '' });
        const artist = h('input', { class: 'input', 'aria-label': 'Artist', autocomplete: 'off', value: item.artist || item.author || '' });
        name.value = item.title || ''; artist.value = item.artist || item.author || '';
        const startArtist = artist.value, error = h('p', { role: 'alert', class: 'muted small', hidden: true, style: 'margin:0 16px 8px' });
        let order = members.map(m => m.key);
        // The framing tool: every cover source loads into it; nothing is saved before Save.
        const frame = frameEditor();
        let picked = false; // a newly chosen picture is a change, also when it is not dragged or zoomed
        const show = async src => { if (src === undefined) return false; try { await frame.load(src); return true; } catch (err) { toast(err.message, 'err'); return false; } };
        const load = async src => { if (await show(src)) picked = true; };
        const first = coverUrl(item);
        if (first) show(first);
        const withCovers = members.filter(m => m.localThumb || m.thumb);
        const fromTrack = h('div', { class: 'menu', role: 'menu', hidden: true, style: 'position:absolute;z-index:5;max-height:200px;overflow:auto' });
        const sources = h('div', { class: 'srcs', style: 'position:relative' },
            h('button', { type: 'button', class: 'btn sm', 'data-src': 'pick', onclick: async () => load(await api.coverImage('pick').catch(err => { toast(err.message, 'err'); })) }, 'Choose image…'),
            h('button', { type: 'button', class: 'btn sm', 'data-src': 'paste', onclick: async () => load(await api.coverImage('paste').catch(err => { toast(err.message, 'err'); })) }, 'Paste'),
            h('button', { type: 'button', class: 'btn sm', 'data-src': 'online', onclick: () => openCoverChoices(item, null, load) }, 'Find online…'),
            h('button', { type: 'button', class: 'btn sm', 'data-src': 'track', disabled: !withCovers.length, onclick: () => { fromTrack.hidden = !fromTrack.hidden; } }, 'From a track', h('span', { class: 't3', style: 'margin-left:4px', text: '▾' })), fromTrack);
        fromTrack.replaceChildren(...withCovers.map(m => h('button', { type: 'button', role: 'menuitem', class: 'mi', onclick: async () => { fromTrack.hidden = true; load(m.localThumb ? fileUrl(m.localThumb) : await api.coverImage('url', m.thumb).catch(() => m.thumb)); } }, m.title)));
        // In franchise: read only.
        const franchiseRow = h('div', { class: 'row', style: 'gap:8px;height:32px' }, h('span', { class: 't3', text: 'None' }));
        const parentId = item.parentId || item.group?.parentId;
        if (parentId) {
            (async () => {
                try {
                    const key = item.key.replace(/[^:]*$/, parentId), pl = await api.openPlaylist(key);
                    const thumbs = (pl.items || []).slice(0, 4).map(m => h('i', { style: `background-image:url("${coverUrl(m)}")` }));
                    franchiseRow.replaceChildren(h('span', { class: 'fr-thumb' }, ...thumbs), h('span', { class: 'grow', text: pl.title || '' }), item.section ? h('span', { class: 't3', style: 'font-size:12px', text: 'section ' + item.section }) : null);
                } catch { /* stays "None" */ }
            })();
        }
        const body = h('div', { style: 'padding:16px;display:flex;gap:18px;align-items:flex-start' },
            h('div', { class: 'col', style: 'gap:10px;flex:none' }, frame.el,
                h('div', { class: 'row', style: 'gap:8px;justify-content:flex-end' },
                    h('button', { type: 'button', class: 'btn ghost sm', 'data-act': 'reset', onclick: frame.reset }, 'Reset')), sources),
            h('div', { class: 'col grow', style: 'gap:14px;min-width:0' },
                h('div', { class: 'field' }, h('label', { text: 'Name' }), name), h('div', { class: 'field' }, h('label', { text: 'Artist' }), artist),
                h('div', { class: 'field' }, h('span', { class: 'lab', text: 'In franchise' }), franchiseRow),
                members.length > 1 ? h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Track order' }), h('div', { class: 'card-p', style: 'background:var(--bg);padding:4px;max-height:210px;overflow:auto' }, trackList(members, keys => { order = keys; }))) : null));
        const save = dialogBody(dlg, { title: 'Details', sub: 'Album', body, error, canSave: () => !!name.value.trim(),
            onSave: async () => {
                let cover = false, applied = false;
                if (picked || frame.changed()) { const path = await api.setCover(item.key, 'data', frame.toDataURL()); if (path) { item.localThumb = path; cover = true; } }
                const label = name.value.trim(), edit = { action: 'details', keys: [group.id] };
                if (label !== item.title) edit.label = label;
                if (artist.value.trim() !== startArtist.trim()) { await apply({ action: 'rename', keys: [group.id], label, artist: artist.value.trim() }); delete edit.label; applied = true; }
                if (!sameList(order, members.map(m => m.key))) edit.members = order;
                if (Object.keys(edit).length > 2) { await apply(edit); applied = true; }
                if (cover && !applied) { await refresh(); done('Changed the cover'); } // apply() repaints; a cover alone must too
            } });
        name.addEventListener('input', () => { save.disabled = !name.value.trim(); });
        name.focus();
    }

    async function openFranchiseDetails(item) {
        const group = item.group, opener = document.activeElement;
        let pl = { items: [], sections: [] };
        try { pl = await api.openPlaylist(item.key, { category: item.category }); } catch { /* an empty franchise */ }
        const dlg = shell('Details', opener, 400);
        const name = h('input', { class: 'input', 'aria-label': 'Name', autocomplete: 'off', required: true, value: item.title || '' });
        name.value = item.title || '';
        const error = h('p', { role: 'alert', class: 'muted small', hidden: true, style: 'margin:0 16px 8px' });
        let color = group.color || 0;
        // Pending layout: sections in order, each with its album cards. Members without a section start in "Albums".
        const real = pl.sections || [], albums = (pl.items || []).filter(m => m.group);
        const layout = real.map(x => ({ id: x.id, label: x.label, items: albums.filter(m => m.sectionId === x.id) }));
        const loose = albums.filter(m => !m.sectionId || !real.some(x => x.id === m.sectionId));
        if (loose.length || !layout.length) layout.unshift({ id: null, label: 'Albums', items: loose });
        const original = new Map(layout.flatMap(sec => sec.items.map(m => [m.group.id, sec.id])));
        const added = new Set();
        const list = h('div', { class: 'card-p', style: 'background:var(--bg);padding:4px;position:relative' });
        let hover = null, slotAt = null, lift = null;
        const paintSections = () => {
            list.replaceChildren(...layout.map((sec, si) => h('div', { class: 'fsec' + (hover === si ? ' drop' : ''), 'data-section': sec.id || '', 'data-index': String(si) },
                h('div', { class: 'row', style: 'gap:10px;height:22px' }, GRIP(), h('span', { class: 'grow trunc', style: 'font-weight:500', text: sec.label }), h('span', { class: 't3 mono', style: 'font-size:11px', text: String(sec.items.length) })),
                h('div', { class: 'fcov' }, ...sec.items.flatMap((m, i) => [hover === si && slotAt === i ? h('span', { class: 'slot' }) : null,
                    Object.assign(coverTile(m, { title: m.title, 'data-id': m.group.id, class: 'cover' + (lift?.id === m.group.id ? ' gone' : '') }), { onpointerdown: e => startDrag(e, m) })]),
                    hover === si && slotAt >= sec.items.length ? h('span', { class: 'slot' }) : null))));
        };
        const startDrag = (e, m) => {
            if (e.button) return;
            e.preventDefault();
            lift = { id: m.group.id, m };
            const ghost = coverTile(m, { class: 'cover flift', 'aria-hidden': 'true' }); ghost.style.position = 'fixed'; ghost.style.zIndex = 9999; document.body.append(ghost);
            const scroll = edgeScroller();
            let at = e;
            const tick = now => { if (scroll(list, at.clientX, at.clientY, now)) place(at); frame = requestAnimationFrame(tick); };
            let frame = requestAnimationFrame(tick);
            const place = ev => {
                at = ev;
                ghost.style.left = ev.clientX - 20 + 'px'; ghost.style.top = ev.clientY - 20 + 'px';
                const secEl = document.elementsFromPoint(ev.clientX, ev.clientY).find(n => n.classList?.contains('fsec') && list.contains(n));
                hover = secEl ? Number(secEl.dataset.index) : null; slotAt = null;
                if (secEl) { const covers = [...secEl.querySelectorAll('.fcov .cover')].filter(c => c.dataset.id !== m.group.id); slotAt = covers.filter(c => c.getBoundingClientRect().left + c.getBoundingClientRect().width / 2 < ev.clientX).length; }
                paintSections();
            };
            const done = ev => {
                document.removeEventListener('pointermove', place); document.removeEventListener('pointerup', done); ghost.remove(); cancelAnimationFrame(frame);
                const to = hover; lift = null;
                if (to !== null) {
                    const from = layout.find(sec => sec.items.includes(m));
                    from.items.splice(from.items.indexOf(m), 1);
                    layout[to].items.splice(Math.min(slotAt ?? layout[to].items.length, layout[to].items.length), 0, m);
                }
                hover = null; slotAt = null; paintSections();
            };
            document.addEventListener('pointermove', place); document.addEventListener('pointerup', done); place(e);
        };
        // Add a group: groups outside this franchise, matched by title; Add puts it in the last section.
        let candidates = null, shown = [];
        const find = h('input', { 'aria-label': 'Find a group to add', autocomplete: 'off' });
        const results = h('div', { class: 'card-p', style: 'padding:4px;margin-top:6px', hidden: true });
        const lastName = () => layout[layout.length - 1].label;
        const addGroup = c => {
            if (added.has(c.id)) return;
            added.add(c.id);
            layout[layout.length - 1].items.push({ title: c.name, thumb: c.cover || '', group: { id: c.id, role: 'set' } });
            find.value = ''; showResults(); paintSections();
        };
        const showResults = async () => {
            const q = find.value.trim().toLowerCase();
            if (!q) { results.hidden = true; shown = []; return; }
            if (!candidates) { try { candidates = (await api.organizationReview({ division: group.division })).groups || []; } catch { candidates = []; } }
            shown = candidates.filter(c => c.role === 'set' && c.parentId !== group.id && !added.has(c.id) && c.name.toLowerCase().includes(q)).slice(0, 6);
            const parentName = c => candidates.find(p => p.id === c.parentId)?.name;
            results.replaceChildren(...shown.map((c, i) => h('div', { class: 'row', 'data-result': c.id, style: `gap:10px;height:38px;padding:0 6px;border-radius:var(--r);background:${i ? 'transparent' : 'var(--raised)'}` },
                coverTile({ thumb: c.cover }, { style: `width:28px;flex:none;border-radius:3px;${c.cover ? `background:center/cover url("${c.cover}")` : 'background:var(--raised)'}` }),
                h('div', { class: 'grow', style: 'min-width:0' }, h('div', { class: 'trunc', style: 'font-weight:500', text: c.name }),
                    h('div', { class: 't3 trunc', style: 'font-size:11px', text: `${group.division === 'music' ? 'Album' : 'Group'} · ${c.files.length + (c.more || 0)} tracks · ${c.parentId ? 'in ' + (parentName(c) || 'a franchise') : 'in no franchise'}` })),
                h('button', { type: 'button', class: 'btn sm', onmousedown: e => e.preventDefault(), onclick: () => addGroup(c) }, 'Add'))),
                ...(shown.length ? [] : [h('div', { class: 't3', style: 'font-size:11.5px;padding:6px' }, 'Nothing to add.')]),
                h('div', { class: 't3', style: 'font-size:11.5px;padding:6px 6px 2px', text: `Adds to the last section, ${lastName()}. Enter adds the top one.` }));
            results.hidden = false;
        };
        find.addEventListener('input', showResults);
        find.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (shown[0]) addGroup(shown[0]); } });
        find.addEventListener('blur', () => { find.value = ''; results.hidden = true; shown = []; });
        const body = h('div', { style: 'padding:14px 16px;display:flex;flex-direction:column;gap:12px' },
            h('div', { class: 'field' }, h('label', { text: 'Name' }), name),
            h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Colour' }), colorDots(color, n => { color = n; })),
            h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Sections' }), list),
            h('div', { class: 'field' }, h('span', { class: 'lab', text: 'Add a group' }), h('label', { class: 'mini-search', style: 'width:auto;height:30px;margin:0' }, icon('search'), find), results));
        paintSections();
        const save = dialogBody(dlg, { title: 'Details', sub: `Franchise · ${albums.length} album${albums.length === 1 ? '' : 's'}`, body, error, canSave: () => !!name.value.trim(),
            onSave: async () => {
                const moves = new Map();
                for (const sec of layout) for (const m of sec.items) if (m.group.id && original.get(m.group.id) !== sec.id || added.has(m.group.id)) { const k = sec.id; moves.set(k, [...(moves.get(k) || []), m.group.id]); }
                for (const [sectionId, keys] of moves) await apply({ action: 'move', keys, targetId: group.id, sectionId });
                const edit = { action: 'details', keys: [group.id] };
                if (name.value.trim() !== item.title) edit.label = name.value.trim();
                if (color !== (group.color || 0)) edit.color = color;
                if (Object.keys(edit).length > 2) await apply(edit);
            } });
        name.addEventListener('input', () => { save.disabled = !name.value.trim(); });
        name.focus();
    }

    // Merge several groups into one. Nothing is sent before Merge (or Add as disc) is pressed.
    // "keep" preselects the survivor: the album something was dropped on.
    function openMergeDialog(groups, keep) {
        if (!groups?.length || groups.length < 2) return toast('Pick two or more groups to merge.', 'err');
        const opener = document.activeElement, dlg = shell('Merge groups', opener);
        const count = g => g.playlist?.count || 0;
        let survivor = keep || groups.reduce((best, g) => count(g) > count(best) ? g : best, groups[0]);
        const name = h('input', { class: 'new-group-name', 'aria-label': 'Name', autocomplete: 'off', required: true });
        name.value = survivor.title; let edited = false;
        name.addEventListener('input', () => { edited = true; merge.disabled = !name.value.trim(); });
        const error = h('p', { role: 'alert', class: 'muted small', hidden: true });
        const merge = h('button', { type: 'submit', class: 'btn primary' }, 'Merge');
        const albums = groups.every(g => g.group.division === 'music' && g.group.role !== 'umbrella');
        // The kept album stays as it is (Disc 1 if it has no disc yet); every other album follows as one more disc.
        const disc = albums ? h('button', { type: 'button', class: 'btn edit-disc', onclick: async () => {
            disc.disabled = merge.disabled = true;
            try {
                const lists = await Promise.all([survivor, ...groups.filter(g => g !== survivor)].map(async g => (await api.openPlaylist(g.key, { category: g.category })).items));
                const names = {};
                lists[0].forEach((t, i) => { const label = t.divider || (i ? '' : 'Disc 1'); if (label) names[t.key] = label; });
                let discs = Object.keys(names).length;
                for (const list of lists.slice(1)) if (list.length) names[list[0].key] = `Disc ${++discs}`;
                const { revision } = await api.groupEditChoices();
                const request = { action: 'disc', keys: groups.filter(g => g !== survivor).map(g => g.group.id), targetId: survivor.group.id, members: lists.flat().map(t => t.key), names, label: name.value, expectedRevision: revision };
                request.confirmation = (await api.previewGroupEdit(request)).confirmation;
                await apply(request); dlg.close();
            } catch (err) { error.textContent = err.message; error.hidden = false; disc.disabled = merge.disabled = false; }
        } }, 'Add as disc') : null;
        const cover = g => g.localThumb ? fileUrl(g.localThumb) : g.thumb;
        const total = groups.reduce((n, g) => n + count(g), 0);
        const rows = groups.map(g => h('label', { class: 'edit-merge-row' },
            h('input', { type: 'radio', name: 'keep', value: g.group.id, checked: g === survivor, onchange: () => { survivor = g; if (!edited) name.value = g.title; } }),
            cover(g) ? h('img', { class: 'edit-merge-cover', src: cover(g), alt: '', draggable: 'false' }) : h('span', { class: 'edit-merge-cover' }, icon('folder')),
            h('span', { class: 'edit-merge-title', text: g.title }), h('span', { class: 'muted small', text: count(g) ? count(g) + ' tracks' : '' })));
        dlg.append(h('form', { onsubmit: async e => {
            e.preventDefault();
            if (!name.value.trim()) { error.textContent = 'Type a name first.'; error.hidden = false; return; }
            merge.disabled = true;
            try {
                const { revision } = await api.groupEditChoices();
                const request = { action: 'merge', keys: groups.filter(g => g !== survivor).map(g => g.group.id), targetId: survivor.group.id, label: name.value.trim(), expectedRevision: revision };
                request.confirmation = (await api.previewGroupEdit(request)).confirmation;
                await apply(request); dlg.close();
            } catch (err) { error.textContent = err.message; error.hidden = false; merge.disabled = false; }
        } }, h('header', {}, h('h2', { text: `Merge ${groups.length} groups` }), h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('close'))),
        h('fieldset', { class: 'edit-field' }, h('legend', { text: 'Keep name and cover of' }), ...rows),
        h('label', { class: 'edit-field' }, h('span', { text: 'Name' }), name),
        disc ? h('p', { class: 'muted small', text: 'Add as disc keeps the picked album and puts the other tracks after it as the next disc.' }) : null,
        total ? h('p', { class: 'muted small', text: `${total} tracks together. Nothing changes on disk.` }) : h('p', { class: 'muted small', text: 'Nothing changes on disk.' }), error,
        h('footer', {}, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'), ...(disc ? [disc] : []), merge)));
        document.body.append(dlg); dlg.showModal(); name.focus();
    }

    // A franchise dropped on a franchise: merge them, or turn each dragged one into a divider of the target.
    function openFranchiseDropDialog(keys, target, names) {
        const dlg = shell('Drop franchise', document.activeElement);
        const error = h('p', { role: 'alert', class: 'muted small', hidden: true });
        const run = async action => {
            buttons.forEach(b => { b.disabled = true; });
            try {
                const { revision } = await api.groupEditChoices();
                const request = { action, keys, targetId: target.id, expectedRevision: revision };
                request.confirmation = (await api.previewGroupEdit(request)).confirmation;
                await apply(request); dlg.close();
            } catch (err) { error.textContent = err.message; error.hidden = false; buttons.forEach(b => { b.disabled = false; }); }
        };
        const buttons = [['merge', 'Merge franchises', 'btn'], ['nest', 'Add as divider', 'btn primary']].map(([action, label, cls]) => h('button', { type: 'button', class: cls, onclick: () => run(action) }, label));
        const named = names.map(n => `"${n}"`).join(', ');
        dlg.append(h('form', { onsubmit: e => e.preventDefault() }, h('header', {}, h('h2', { text: `Drop on ${target.name}` }), h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('close'))),
            h('dl', { class: 'franchise-drop-options' },
                h('dt', { text: 'Add as divider' }),
                h('dd', { text: `${named} ${names.length === 1 ? 'becomes one divider' : 'become dividers'} in ${target.name}. The albums move into ${names.length === 1 ? 'it' : 'them'} and the original dividers are removed.` }),
                h('dt', { text: 'Merge franchises' }),
                h('dd', { text: `Keep the name ${target.name} and all dividers from the combined franchises.` })),
            h('div', { class: 'franchise-drop-note', text: 'Nothing changes on disk.' }), error,
            h('footer', {}, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'), ...buttons)));
        document.body.append(dlg); dlg.showModal(); buttons[1].focus();
    }

    // Leaving Edit library with unsaved changes. Enter saves, Esc keeps editing.
    let leaving = null;
    const closeIcon = () => { const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), use = document.createElementNS(ns, 'use'); svg.setAttribute('class', 'ico'); use.setAttribute('href', '#i-close'); svg.append(use); return svg; };
    function openLeaveDialog({ changes, onSave, onDiscard }) {
        if (leaving?.open) return;
        const dlg = leaving = shell('Save your changes?', document.activeElement, 440);
        const answer = run => () => { dlg.close(); run(); };
        const save = h('button', { type: 'button', class: 'btn primary', onclick: answer(onSave) }, 'Save');
        dlg.append(h('div', { class: 'dlg-h' }, h('span', { class: 'grow', text: 'Save your changes?' }),
            h('button', { type: 'button', class: 'btn icon', title: 'Close (Esc)', 'aria-label': 'Close', onclick: () => dlg.close() }, closeIcon())),
            h('p', { class: 'dlg-text', text: `You made ${changes} change${changes === 1 ? '' : 's'} in Edit library. Save them, or discard them and go back to how the library was?` }),
            h('div', { class: 'dlg-f' }, h('button', { type: 'button', class: 'btn danger-q', onclick: answer(onDiscard) }, 'Discard'), h('div', { class: 'grow' }),
                h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Keep editing'), save));
        document.body.append(dlg); dlg.showModal();
        save.focus();
    }
    return { openDetailsDialog, openMergeDialog, openFranchiseDropDialog, openLeaveDialog, colorDots };
};
