// Edit mode dialogs (chunk 210): Details for a group, franchise or file, and Merge for several groups.
// app.js creates it once with the panel's helpers. Both dialogs change nothing until their button is pressed;
// cover buttons in Details are the one exception (covers live outside Undo and save right away).
window.StockEditDialogs = function createEditDialogs({ api, h, icon, toast, appearance, groupArtwork, fileUrl, state, coverGo, openCoverEditor, openCoverChoices, apply }) {
    const COLORS = [1, 2, 3, 4, 5, 6];
    const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

    // A row of 7 buttons: none, then colour 1-6. The current one is aria-pressed.
    function colorDots(current, pick) {
        const row = h('div', { class: 'edit-menu-dots', role: 'group', 'aria-label': 'Colour tag' });
        let value = current || 0;
        const dots = [0, ...COLORS].map(n => h('button', { type: 'button', class: 'edit-dot', 'data-color': n, 'aria-label': n ? 'Colour ' + n : 'No colour', 'aria-pressed': String(n === value),
            onclick: () => { value = n; dots.forEach((b, i) => b.setAttribute('aria-pressed', String(i === n))); pick(n); } }));
        row.append(...dots);
        return row;
    }

    function shell(label, opener) {
        const dlg = h('dialog', { class: 'settings tags-dlg group-editor edit-dlg', 'aria-label': label });
        dlg.addEventListener('close', () => { dlg.remove(); opener?.focus?.({ preventScroll: true }); }, { once: true });
        return dlg;
    }

    // Drag rows (or Alt+Up / Alt+Down on a focused row) to reorder the tracks.
    function trackList(members, onChange) {
        const ol = h('ol', { class: 'edit-tracks', 'aria-label': 'Track order' });
        let order = [...members], dragging = null;
        const move = (from, to, focusKey) => {
            if (to < 0 || to >= order.length || from === to) return;
            order.splice(to, 0, order.splice(from, 1)[0]);
            paint(focusKey); onChange(order.map(m => m.key));
        };
        function paint(focusKey) {
            ol.replaceChildren(...order.map((m, i) => h('li', { class: 'edit-track', tabindex: '0', draggable: 'true', 'data-key': m.key, 'aria-label': `${i + 1}. ${m.title}`,
                onkeydown: e => { if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); e.stopPropagation(); move(i, i + (e.key === 'ArrowUp' ? -1 : 1), m.key); } },
                ondragstart: e => { dragging = i; e.dataTransfer?.setData('text/plain', m.key); },
                ondragover: e => e.preventDefault(),
                ondrop: e => { e.preventDefault(); if (dragging !== null) move(dragging, i, m.key); dragging = null; } },
            h('span', { class: 'edit-track-n', text: String(i + 1) }), h('span', { class: 'edit-track-title', text: m.title }))));
            if (focusKey) [...ol.children].find(li => li.dataset.key === focusKey)?.focus?.();
        }
        paint();
        return ol;
    }

    async function openDetailsDialog(item) {
        if (!item) return;
        const opener = document.activeElement, group = item.group, franchise = group?.role === 'umbrella';
        let members = [];
        if (group) { try { members = (await api.openPlaylist(item.key, { category: item.category })).items || []; } catch { /* the lists below stay empty */ } }
        const dlg = shell('Details', opener);
        const name = h('input', { class: 'new-group-name', 'aria-label': 'Name', autocomplete: 'off', required: true, value: item.title || '' });
        name.value = item.title || '';
        const error = h('p', { role: 'alert', class: 'muted small', hidden: true });
        const save = h('button', { type: 'submit', class: 'btn primary' }, 'Save');
        let color = group?.color || 0, hidden = !!group?.hidden, collage = [...(group?.collage || [])], order = members.map(m => m.key);
        const type = group && appearance.groupType(item);
        const real = type ? appearance.groupChoices(state.settings, type).artwork : 'cover';
        let artwork = real;
        const preview = h('div', { class: 'edit-preview' });
        const paintPreview = () => {
            if (!type) return;
            const shown = { ...item, group: { ...group, collage } };
            const settings = { ...state.settings, groupAppearance: { ...(state.settings.groupAppearance || {}), [type]: { ...appearance.groupChoices(state.settings, type), artwork } } };
            const presentation = appearance.groupPresentation(shown, settings, members);
            preview.replaceChildren(presentation ? groupArtwork(presentation) : icon('folder'));
        };
        const panels = {
            cover: h('div', { class: 'edit-art-panel', 'data-for': 'cover' },
                h('button', { type: 'button', class: 'btn small', onclick: () => openCoverEditor(item, coverGo(item, paintPreview), 'pick') }, 'Choose file…'),
                h('button', { type: 'button', class: 'btn small', onclick: () => openCoverChoices(item, coverGo(item, paintPreview)) }, 'Find online…'),
                franchise ? h('select', { class: 'edit-use-cover', 'aria-label': 'Use a group\'s cover', onchange: async e => {
                    const child = members.find(m => m.key === e.target.value); e.target.value = '';
                    if (child) await useChildCover(child);
                } }, h('option', { value: '', text: 'Use a group\'s cover…' }), ...members.filter(m => m.localThumb || m.thumb).map(m => h('option', { value: m.key, text: m.title }))) : null,
                h('button', { type: 'button', class: 'btn small ghost', onclick: () => coverGo(item, paintPreview)('clear')() }, 'Automatic'),
                h('p', { class: 'muted small', text: 'Cover changes save right away.' })),
            collage: h('div', { class: 'edit-art-panel', 'data-for': 'collage' },
                franchise ? h('div', { class: 'edit-collage-list', role: 'group', 'aria-label': 'Groups in the collage' }, ...members.map(m => h('label', { class: 'edit-collage-pick' },
                    h('input', { type: 'checkbox', 'data-id': m.group?.id, checked: collage.includes(m.group?.id), onchange: e => {
                        const id = m.group?.id; if (!id) return;
                        if (e.target.checked && collage.length >= 4) { e.target.checked = false; return; }
                        collage = e.target.checked ? [...collage, id] : collage.filter(x => x !== id); paintPreview();
                    } }), h('span', { text: m.title })))) : h('p', { class: 'muted small', text: 'A collage uses the covers of the groups inside a franchise.' }),
                h('p', { class: 'muted small', text: 'Pick up to 4. Unpicked groups fill the rest.' })),
            folder: h('div', { class: 'edit-art-panel', 'data-for': 'folder' }, h('p', { class: 'muted small', text: 'The picked cover is kept for when the setting changes.' })),
        };
        async function useChildCover(child) {
            try {
                const img = new Image();
                await new Promise((ok, bad) => { img.onload = ok; img.onerror = () => bad(new Error('That cover could not be opened.')); img.src = child.localThumb ? fileUrl(child.localThumb) : child.thumb; });
                const side = Math.min(img.width, img.height), canvas = document.createElement('canvas');
                canvas.width = canvas.height = 600;
                canvas.getContext('2d').drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 600, 600);
                const path = await api.setCover(item.key, 'data', canvas.toDataURL('image/jpeg', 0.9));
                if (path) { item.localThumb = path; paintPreview(); toast('Cover changed.', 'ok'); }
            } catch (err) { toast(err.message, 'err'); }
        }
        const choices = ['cover', 'collage', 'folder'];
        const buttons = choices.map(v => h('button', { type: 'button', class: 'btn small', 'data-art': v, 'aria-pressed': String(v === artwork),
            onclick: () => { artwork = v; buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(choices[i] === v))); for (const [k, p] of Object.entries(panels)) p.hidden = k !== v; paintPreview(); } }, v[0].toUpperCase() + v.slice(1)));
        const seg = h('div', { class: 'seg', role: 'group', 'aria-label': 'Thumbnail preview' }, ...buttons);
        for (const [k, p] of Object.entries(panels)) p.hidden = k !== artwork;
        const hide = h('input', { type: 'checkbox', 'aria-label': 'Hide while browsing', checked: hidden, onchange: e => { hidden = e.target.checked; } });
        name.addEventListener('input', () => { save.disabled = !name.value.trim(); });
        save.disabled = !name.value.trim();
        const sections = [
            h('label', { class: 'edit-field' }, h('span', { text: 'Name' }), name),
            franchise ? h('div', { class: 'edit-field' }, h('span', { text: 'Colour' }), colorDots(color, n => { color = n; })) : null,
            group ? h('label', { class: 'check' }, hide, h('span', { text: 'Hide while browsing' })) : null,
            type ? h('div', { class: 'edit-field' }, h('span', { text: 'Thumbnail' }), preview, seg, panels.cover, panels.collage, panels.folder) : null,
            group && !franchise && members.length > 1 ? h('div', { class: 'edit-field' }, h('span', { text: 'Track order' }), trackList(members, keys => { order = keys; }), h('p', { class: 'muted small', text: 'Drag a row, or press Alt+Up / Alt+Down.' })) : null,
        ];
        dlg.append(h('form', { onsubmit: async e => {
            e.preventDefault();
            if (!name.value.trim()) { error.textContent = 'Type a name first.'; error.hidden = false; return; }
            const edit = { action: 'details', keys: [group?.id || item.key] };
            if (name.value.trim() !== item.title) edit.label = name.value.trim();
            if (group) {
                if (franchise && color !== (group.color || 0)) edit.color = color;
                if (hidden !== !!group.hidden) edit.hidden = hidden;
                if (franchise && !sameList(collage, group.collage || [])) edit.collage = collage;
                if (!franchise && !sameList(order, members.map(m => m.key))) edit.members = order;
            }
            if (Object.keys(edit).length === 2) return dlg.close();
            save.disabled = true;
            try { await apply(edit); dlg.close(); } catch (err) { error.textContent = err.message; error.hidden = false; save.disabled = false; }
        } }, h('header', {}, h('h2', { text: 'Details' }), h('button', { class: 'btn icon', type: 'button', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('close'))),
        ...sections, error,
        h('footer', {}, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'), save)));
        paintPreview();
        document.body.append(dlg); dlg.showModal(); name.focus();
    }

    // Merge several groups into one. Nothing is sent before Merge is pressed.
    function openMergeDialog(groups) {
        if (!groups?.length || groups.length < 2) return toast('Pick two or more groups to merge.', 'err');
        const opener = document.activeElement, dlg = shell('Merge groups', opener);
        const count = g => g.playlist?.count || 0;
        let survivor = groups.reduce((best, g) => count(g) > count(best) ? g : best, groups[0]);
        const name = h('input', { class: 'new-group-name', 'aria-label': 'Name', autocomplete: 'off', required: true });
        name.value = survivor.title; let edited = false;
        name.addEventListener('input', () => { edited = true; merge.disabled = !name.value.trim(); });
        const error = h('p', { role: 'alert', class: 'muted small', hidden: true });
        const merge = h('button', { type: 'submit', class: 'btn primary' }, 'Merge');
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
        total ? h('p', { class: 'muted small', text: `${total} tracks together. Nothing changes on disk.` }) : h('p', { class: 'muted small', text: 'Nothing changes on disk.' }), error,
        h('footer', {}, h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, 'Cancel'), merge)));
        document.body.append(dlg); dlg.showModal(); name.focus();
    }

    return { openDetailsDialog, openMergeDialog, colorDots };
};
