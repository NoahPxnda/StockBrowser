// Edit library dialogs (chunks 210, 266): combine, details, crop, online covers, franchise drop, leave.
// One frame for all of them. app.js creates this once with the panel's helpers; nothing changes before the
// dialog's own button is pressed. A click outside closes only the dialogs that hold no edits (`light`).
window.StockEditDialogs = function createEditDialogs({ guard = () => {}, api, h, icon, toast, fileUrl, state, frameEditor, wave, apply, refresh, done, placeOf,
    applyDetails = async edits => { for (const edit of edits) await apply(edit); } }) {
    const A = window.StockEditActions;
    const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
    const capWord = s => s[0].toUpperCase() + s.slice(1);
    const short = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
    const aWord = word => (/^[aeiou]/.test(word) ? 'an ' : 'a ') + word;
    const clock = sec => Number.isFinite(sec) && sec > 0 ? window.StockDuration.clock(sec) : '';
    const coverUrl = m => m?.localThumb ? fileUrl(m.localThumb) : (m?.thumb || '');
    const artStyle = url => url ? `background-image:url(${JSON.stringify(url)})` : null;
    // A block that shows a cover, or the placeholder art when there is none.
    const art = (cls, url, attrs = {}) => h('div', { class: cls + (url ? '' : ' ph'), style: artStyle(url), ...attrs });
    const setArt = (el, url) => { el.classList.toggle('ph', !url); el.style.backgroundImage = url ? `url(${JSON.stringify(url)})` : ''; };
    const cap = text => h('span', { class: 'sec-cap', text });
    const field = (label, control) => h('label', { class: 'field' }, h('span', { class: 'lab', text: label }), control);
    const group = (label, ...controls) => h('div', { class: 'field' }, h('span', { class: 'lab', text: label }), ...controls);
    // Names are stored without " * ` # and up to 80 characters: the box takes no more, and drops those characters as they are typed.
    const NAME_LIMIT = 80, STRIPPED = /["*`#]/g;
    const textInput = (label, value, extra = {}) => {
        const input = h('input', { class: 'input', 'aria-label': label, autocomplete: 'off', spellcheck: 'false', maxlength: String(NAME_LIMIT), ...extra });
        input.value = value || '';
        input.addEventListener('input', () => { if (STRIPPED.test(input.value)) input.value = input.value.replace(STRIPPED, ''); STRIPPED.lastIndex = 0; });
        return input;
    };
    const readOnly = (text, iconId = 'folder') => {
        const label = h('span', { text, title: text });
        return h('div', { class: 'ro' }, icon(iconId), label);
    };
    function toggle(on, text, change) {
        let value = !!on;
        const button = h('button', { type: 'button', class: 'toggle' + (value ? ' on' : ''), role: 'switch', 'aria-checked': String(value),
            onclick: () => { value = !value; button.classList.toggle('on', value); button.setAttribute('aria-checked', String(value)); change(value); } });
        return h('label', { class: 'opt' }, button, h('span', { text }));
    }
    // None, then colours 1-6, as in the card menu. The current one is aria-pressed.
    function swatches(current, pick) {
        let value = current || 0;
        const buttons = [0, 1, 2, 3, 4, 5, 6].map(n => {
            const colour = A.COLOURS[n];
            return h('button', { type: 'button', class: 'swatch' + (n ? '' : ' none') + (n === value ? ' on' : ''), 'data-color': String(n), title: `${colour.name} (${n})`, 'aria-label': colour.name,
                'aria-pressed': String(n === value), style: n ? `background:${colour.css}` : null,
                onclick: () => { value = n; buttons.forEach((b, i) => { const on = [0, 1, 2, 3, 4, 5, 6][i] === n; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }); pick(n); } });
        });
        return h('div', { class: 'swatches-row', role: 'group', 'aria-label': 'Colour tag' }, ...buttons);
    }

    // The one dialog frame: title with a close button, body, footer (note, extra buttons, cancel, primary).
    // `onOk` runs on Save / Enter; the dialog closes when it succeeds and shows the error when it does not.
    function frame({ title, cls = '', note, extra = [], onOk, okLabel = 'Save', cancelLabel, body, light = false }) {
        const opener = document.activeElement;
        const dlg = h('dialog', { class: `dlg edit-dlg${cls ? ' ' + cls : ''}`, 'aria-label': title });
        dlg.addEventListener('close', () => { dlg.remove(); opener?.focus?.({ preventScroll: true }); }, { once: true });
        if (light) {
            let outside = false; // a drag that starts inside and ends outside must not close it
            dlg.addEventListener('mousedown', e => { outside = e.target === dlg; });
            dlg.addEventListener('click', e => { if (outside && e.target === dlg) dlg.close(); });
        }
        const error = h('p', { role: 'alert', class: 'dlg-error', hidden: true });
        const fail = err => { error.textContent = err.message; error.hidden = false; };
        const ok = onOk ? h('button', { type: 'submit', class: 'btn primary' }, okLabel) : null;
        let busy = false, valid = true;
        const setOk = value => { valid = value; if (ok) ok.disabled = busy || !valid; };
        const form = h('form', { onsubmit: async e => {
            e.preventDefault();
            if (!onOk || busy || !valid) return;
            busy = true; setOk(valid); error.hidden = true;
            try { await onOk(); dlg.close(); } catch (err) { busy = false; fail(err); setOk(valid); }
        } },
        h('div', { class: 'dlg-h' }, h('span', { class: 'ttl', text: title, title }),
            h('button', { type: 'button', class: 'ib', title: 'Close (Esc)', 'aria-label': 'Close', onclick: () => dlg.close() }, icon('close'))),
        ...[body].flat(), error,
        h('div', { class: 'dlg-f' }, note ? h('span', { class: 'note', text: note, title: note }) : null, ...extra,
            h('button', { type: 'button', class: 'btn', onclick: () => dlg.close() }, cancelLabel || (onOk ? 'Cancel' : 'Close')), ok));
        dlg.append(form);
        const show = focus => { document.body.append(dlg); dlg.showModal(); (focus || ok)?.focus?.(); focus?.select?.(); };
        return { dlg, show, setOk, fail, ok };
    }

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

    // Pointer reorder inside one dialog. Esc cancels only the drag; a press that does not move is a click.
    function reorderDrag(e, { root, selector, axis, onDrop, onClick }) {
        if (e.button || e.target.closest?.('input')) return;
        e.preventDefault();
        const source = e.currentTarget, scroll = edgeScroller(), from = [...root.querySelectorAll(selector)].indexOf(source);
        source.focus?.({ preventScroll: true });
        let at = e, moving = false, over = null, after = false, raf = 0;
        const clear = () => root.querySelectorAll('.slot-before, .slot-after').forEach(n => n.classList.remove('slot-before', 'slot-after'));
        const place = () => {
            const items = [...root.querySelectorAll(selector)];
            let best = Infinity;
            items.forEach((item, i) => {
                const r = item.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2, d = Math.hypot(at.clientX - x, at.clientY - y);
                if (d < best) { best = d; over = i; after = axis === 'x' ? at.clientX > x : at.clientY > y; }
            });
            clear();
            items[over]?.classList.add(after ? 'slot-after' : 'slot-before');
        };
        const tick = now => { if (scroll(source, at.clientX, at.clientY, now)) place(); raf = requestAnimationFrame(tick); };
        const move = ev => {
            at = ev;
            if (!moving) {
                if (Math.hypot(ev.clientX - e.clientX, ev.clientY - e.clientY) < 5) return;
                moving = true; source.classList.add('lift'); document.body.classList.add('dragging'); raf = requestAnimationFrame(tick);
            }
            place();
        };
        const end = () => {
            cancelAnimationFrame(raf); clear(); source.classList.remove('lift'); document.body.classList.remove('dragging');
            document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', end);
            document.removeEventListener('keydown', key, true);
        };
        const up = () => {
            end();
            if (!moving) return onClick?.(from);
            if (over === null) return;
            let to = over + (after ? 1 : 0);
            if (to > from) to--;
            if (to !== from) onDrop(from, to);
        };
        const key = ev => { if (ev.key === 'Escape' && moving) { ev.preventDefault(); ev.stopPropagation(); end(); } };
        document.addEventListener('pointermove', move); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', end);
        document.addEventListener('keydown', key, true);
    }

    // The framing tool as its own dialog: onUse gets the visible square as a data address.
    async function openCropDialog(src, onUse) {
        const preview = h('canvas', { class: 'prev', width: '96', height: '96', 'aria-hidden': 'true' });
        let loaded = false;
        const tool = frameEditor(null, () => tool.draw(preview));
        const f = frame({ title: 'Crop cover', cls: 'wide', okLabel: 'Use this cover', onOk: async () => { await onUse(tool.toDataURL()); },
            body: h('div', { class: 'dlg-b' }, h('div', { class: 'crop' }, tool.el,
                h('div', { class: 'crop-side' }, cap('Preview'), preview,
                    h('p', { class: 'sample-note', text: 'Drag the picture to move it. Use the slider or the mouse wheel to zoom.' })))) });
        f.setOk(false);
        f.show();
        try { await tool.load(src); loaded = true; } catch (err) { f.fail(err); }
        f.setOk(loaded);
        if (loaded) f.ok.focus?.();
    }

    // Covers found online (album services for music, TVmaze for shows). Pick one, frame it, use it.
    function openCoverSearch(item, onPick, { onRemove } = {}) {
        const settings = state.settings || {};
        const brave = !!String(settings.braveKey || '').trim() && !(settings.disabledSources || []).includes('brave'); // only when Brave is on with a key
        const query = textInput('Search covers', [item.title, item.artist].filter(Boolean).join(' '), { class: '' });
        const grid = h('div', { class: 'ogrid' });
        let source = 'albums', latest = 0;
        const crop = (how, arg) => async () => {
            try {
                const src = await api.coverImage(how, arg);
                if (src === undefined) return; // file dialog cancelled
                await openCropDialog(src, data => { f.dlg.close(); return onPick(data); });
            } catch (err) { toast(err.message, 'err'); }
        };
        const sources = h('select', { class: 'input', 'aria-label': 'Site', onchange: () => { source = sources.value; search(); } },
            ...[['albums', 'Album services', 'MusicBrainz, iTunes and Deezer'], ['youtube', 'YouTube', 'Thumbnails of YouTube videos (needs your YouTube key)'], ...(brave ? [['brave', 'Web (Brave)', 'Pictures from the web through Brave Image Search (uses your Brave credits; check the rights at the source)']] : [])]
                .map(([value, text, title]) => h('option', { value, title, text })));
        const note = text => grid.replaceChildren(h('div', { class: 'tree-none', text }));
        // "Album · Artist · Year · Service"
        const card = c => {
            const [name, ...rest] = String(c.label || '').split(' · ');
            const el = h('button', { type: 'button', class: 'ores', title: c.label, onclick: crop('url', c.url) },
                h('div', { class: 'img' }, h('img', { src: c.thumb, alt: '', loading: 'lazy', onerror: () => el.remove() })),
                h('div', { class: 't', text: name }), h('div', { class: 's', text: rest.join(' · ') }));
            return el;
        };
        // Only the newest lookup may paint: a slow earlier one must not replace its results.
        const load = async lookup => {
            const mine = ++latest;
            note('Looking…');
            try {
                const list = await lookup() || [];
                if (mine !== latest) return;
                if (list.length) grid.replaceChildren(...list.map(card)); else note('Nothing found. Try other words, another source, or upload a picture.');
            } catch (err) { if (mine === latest) note(err.message); }
        };
        const search = () => {
            if (!query.value.trim()) { latest++; return note('Type a name to search.'); }
            return load(() => api.coverSearch(query.value, source));
        };
        query.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
        const f = frame({ title: `Cover for “${short(item.title || '', 40)}”`, cls: 'wide',
            extra: [h('button', { type: 'button', class: 'btn', 'data-act': 'upload', onclick: crop('pick') }, icon('upload'), 'Upload…'),
                onRemove ? h('button', { type: 'button', class: 'btn', 'data-act': 'remove', onclick: () => { f.dlg.close(); onRemove(); } }, 'Remove cover') : null],
            body: h('div', { class: 'dlg-b' }, sources, h('label', { class: 'search' }, icon('search'), query), grid) });
        f.show(query);
        // First the choices made for this card; the search box is for anything else.
        return load(() => api.coverChoices(item.key));
    }

    // Details for a file (name), a group (cover, name, artist, order) or a franchise (name, tag, colour, dividers).
    async function openDetailsDialog(item) {
        if (!item) return;
        if (!item.group) return openItemDetails(item);
        return item.group.role === 'umbrella' ? openFranchiseDetails(item) : openGroupDetails(item);
    }

    function openItemDetails(item) {
        const word = item.kind === 'video' ? 'Video' : item.kind === 'audio' ? (item.category === 'music' ? 'Track' : 'Sound') : 'Image';
        const name = textInput('Name', item.title);
        const type = item.kind === 'video' ? 'Video' : item.kind === 'audio' ? (item.category === 'music' ? 'Music' : 'Sound') : 'Image';
        const picture = item.kind === 'audio' ? h('div', { class: 'pv-img aud' }, wave(item)) : art('pv-img ' + (item.kind === 'video' ? 'vid' : 'img'), coverUrl(item));
        const rows = [['Type', type], ['Length', clock(item.duration)], ['In', placeOf?.(item) || 'Ungrouped']];
        const facts = h('dl', { class: 'kv' });
        const paintFacts = more => facts.replaceChildren(...[rows[0], rows[1], more?.added && ['Added', new Date(more.added).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })], rows[2], more?.file && ['File', more.file, 'path']]
            .filter(row => row && row[1]).flatMap(([k, v, cls]) => [h('dt', { text: k }), h('dd', { text: v, ...(cls ? { class: cls } : {}) })]));
        paintFacts();
        Promise.resolve(api.fileFacts(item.key)).then(paintFacts, () => { /* the rows we already have stay */ });
        const f = frame({ title: `${word} details`, cls: 'details', onOk: async () => { if (name.value.trim() !== item.title) await apply({ action: 'details', keys: [item.key], label: name.value.trim() }); },
            body: h('div', { class: 'dlg-b' }, h('div', { class: 'item-det' },
                picture,
                h('div', { class: 'fields' }, field('Name', name), facts))) });
        name.addEventListener('input', () => f.setOk(!!name.value.trim()));
        f.show(name);
    }

    // The order list: a header wherever the divider changes, numbers restart under it. Drag or Alt+arrows reorders.
    const ORDER_CAP = 400;
    function orderList(members, onChange) {
        const box = h('div', { class: 'order' });
        const order = [...members];
        const move = (from, to) => {
            if (to < 0 || to >= order.length || from === to) return;
            const moved = order.splice(from, 1)[0];
            order.splice(to, 0, moved);
            paint(moved.key); onChange(order.map(m => m.key));
        };
        function paint(focusKey) {
            let divider, no = 0;
            const rows = order.slice(0, ORDER_CAP).flatMap((m, i) => {
                const next = m.divider || '';
                const head = next !== divider && next ? h('div', { class: 'disc' }, h('span', { text: next })) : null;
                if (next !== divider) no = 0;
                divider = next; no++;
                return [head, h('div', { class: 'trk', tabindex: '0', 'data-key': m.key, title: m.title, 'aria-label': `${no}. ${m.title}`,
                    onpointerdown: e => reorderDrag(e, { root: box, selector: '.trk', axis: 'y', onDrop: move }),
                    onkeydown: e => { if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) { e.preventDefault(); e.stopPropagation(); move(i, i + (e.key === 'ArrowUp' ? -1 : 1)); } } },
                h('span', { class: 'no', text: String(no) }), h('span', { class: 't', text: m.title }), h('span', { class: 'd', text: clock(m.duration) }))];
            }).filter(Boolean);
            if (order.length > ORDER_CAP) rows.push(h('div', { class: 'tree-none', text: `and ${order.length - ORDER_CAP} more` }));
            box.replaceChildren(...rows);
            if (focusKey) [...box.querySelectorAll('.trk')].find(row => row.dataset.key === focusKey)?.focus();
        }
        paint();
        return box;
    }

    const STRIP_BATCH = 16; // a little more than the three rows in view
    async function openGroupDetails(item) {
        const g = item.group, division = g.division, words = A.words(division), word = words.group[0], music = division === 'music', video = division === 'video';
        let members = [];
        try { members = (await api.openPlaylist(item.key, { category: item.category })).items || []; } catch { /* the lists below stay empty */ }
        const parentId = item.parentId || g.parentId;
        let place = words.looseHead;
        if (parentId) {
            try { const parent = await api.openPlaylist(item.key.replace(/[^:]*$/, parentId)); place = A.placeName(parent.title || '', item.section); } catch { /* stays the loose head */ }
        }
        let plain = item.title; // the card may carry the franchise ("JoJo · Season 2"); only the stored name is edited
        try { plain = ((await api.groupEditChoices()).groups || []).find(x => x.id === g.id)?.name || plain; } catch { /* the shown title stands */ }
        const name = textInput('Name', plain);
        const startArtist = item.artist || item.author || '';
        const artist = music ? textInput('Artist', startArtist, { placeholder: 'Unknown' }) : null;
        let order = members.map(m => m.key), hidden = !!g.hidden;
        // Pending cover: undefined (unchanged), 'clear' or a framed data address. Saved with the dialog.
        let pending;
        const shown = () => pending === 'clear' ? '' : pending || coverUrl(item);
        const cover = art('cv' + (video ? ' vid' : ''), coverUrl(item));
        const setCover = value => { pending = value; setArt(cover, shown()); cropButton.disabled = !shown(); removeX.hidden = !shown(); };
        const remove = () => setCover('clear');
        const cropFrom = async (how, arg) => {
            try {
                const src = how ? await api.coverImage(how, arg) : arg;
                if (src !== undefined) await openCropDialog(src, setCover); // undefined: file dialog cancelled
            } catch (err) { toast(err.message === 'Unsupported image.' ? 'That file is not a picture.' : err.message, 'err'); }
        };
        const cropCurrent = () => (pending || item.localThumb ? cropFrom(null, shown()) : cropFrom('url', item.thumb));
        const source = (id, iconId, label, run) => h('button', { type: 'button', class: 'btn sm', 'data-src': id, onclick: run }, icon(iconId), label);
        const cropButton = source('crop', 'crop', 'Crop…', cropCurrent);
        cropButton.disabled = !shown();
        const removeX = h('button', { type: 'button', class: 'cv-x', 'data-src': 'remove', title: 'Remove cover', 'aria-label': 'Remove cover', hidden: !shown(),
            onclick: () => { remove(); cropButton.parentElement.querySelector('[data-src=online]').focus(); } }, icon('close'));
        const seen = new Set();
        const fromItems = members.filter(m => { const u = coverUrl(m); if (!u || seen.has(u)) return false; seen.add(u); return true; });
        // The strip loads its pictures a batch at a time, as its own end scrolls into view.
        const strip = h('div', { class: 'from-track' }), end = h('i', {});
        let loaded = 0;
        const more = () => {
            strip.append(...fromItems.slice(loaded, loaded += STRIP_BATCH).map(m =>
                h('button', { type: 'button', class: video ? 'vid' : '', title: m.title, 'aria-label': `Use ${m.title}`, style: artStyle(coverUrl(m)),
                    onclick: () => (m.localThumb ? cropFrom(null, fileUrl(m.localThumb)) : cropFrom('url', m.thumb)) })), end);
            watch.unobserve(end);
            if (loaded < fromItems.length) watch.observe(end); else end.remove(); // observing anew reports an end still in view
        };
        const watch = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) more(); }, { root: strip });
        more();
        const left = h('div', {}, h('div', { class: 'cv-wrap' }, cover, removeX), h('div', { class: 'srcs' }, cropButton,
            source('online', 'globe', 'Find online…', () => openCoverSearch(item, setCover, { onRemove: shown() ? remove : null })),
            source('pick', 'upload', 'Upload…', () => cropFrom('pick')),
            source('paste', 'pool', 'Paste', () => cropFrom('paste'))),
        fromItems.length ? h('div', { class: 'from' }, cap(`From ${aWord(words.item[0])}`), strip) : null);
        const edited = h('span', { class: 'edited', hidden: !g.mine }, h('i', {}), 'Edited by you: the app won\'t rename it');
        const f = frame({ title: `${capWord(word)} details`, cls: 'details',
            onOk: async () => {
                guard();
                if (!name.value.trim()) throw new Error('Type a name first.');
                let changedCover = false, from;
                if (pending) {
                    from = (await api.groupEditChoices()).revision;
                    const path = await api.setCover(item.key, ...(pending === 'clear' ? ['clear'] : ['data', pending]));
                    if (pending === 'clear' || path) { item.localThumb = path || null; changedCover = true; }
                }
                const label = name.value.trim(), edit = { action: 'details', keys: [g.id] };
                if (label !== plain) edit.label = label;
                const edits = [];
                if (artist && artist.value.trim() !== startArtist.trim()) { edits.push({ action: 'rename', keys: [g.id], label, artist: artist.value.trim() }); delete edit.label; }
                if (hidden !== !!g.hidden) edit.hidden = hidden;
                if (!sameList(order, members.map(m => m.key))) edit.members = order;
                if (Object.keys(edit).length > 2) edits.push(edit);
                if (edits.length) await applyDetails(edits, from);
                else if (changedCover) { await refresh(); done('Changed the cover'); } // applyDetails() repaints; a cover alone must too
            },
            body: h('div', { class: 'dlg-b' }, h('div', { class: 'det' }, left,
                h('div', { class: 'fields' }, field('Name', name), artist ? field('Artist', artist) : null,
                    group('In', readOnly(place)),
                    toggle(hidden, 'Hidden while browsing', value => { hidden = value; }),
                    group(`Order · ${A.itemsWord(division, members.length)}`, members.length ? orderList(members, keys => { order = keys; }) : readOnly('Empty')),
                    edited))) });
        name.addEventListener('input', () => { f.setOk(!!name.value.trim()); edited.hidden = !g.mine && name.value.trim() === plain; });
        f.dlg.addEventListener('close', () => watch.disconnect(), { once: true });
        f.show(name);
    }

    async function openFranchiseDetails(item) {
        const g = item.group, division = g.division, words = A.words(division), video = division === 'video';
        let pl = { items: [], sections: [] };
        try { pl = await api.openPlaylist(item.key, { category: item.category }); } catch { /* an empty franchise */ }
        const name = textInput('Name', item.title);
        const startTag = g.tag || '';
        const tag = textInput('Tag', startTag, { maxlength: '6', placeholder: 'None' });
        let color = g.color || 0, hidden = !!g.hidden;
        // Pending layout: dividers in order, each with its group covers. Members without one start in the loose part.
        const real = pl.sections || [], albums = (pl.items || []).filter(m => m.group);
        const layout = real.map(x => ({ id: x.id, label: x.label, items: albums.filter(m => m.sectionId === x.id) }));
        const loose = albums.filter(m => !m.sectionId || !real.some(x => x.id === m.sectionId));
        if (loose.length || !layout.length) layout.unshift({ id: null, label: real.length ? 'Not in a divider' : capWord(words.group[1]), items: loose });
        const shape = () => JSON.stringify(layout.map(sec => [sec.id, sec.items.map(m => m.group.id)]));
        const startShape = shape();
        const added = new Set();
        const list = h('div', { class: 'fsecs' });
        let hover = null, slotAt = null, lift = null;
        const coverTile = (m, cls, extra = {}) => art(cls + (video ? ' vid' : ''), coverUrl(m), extra);
        const slot = () => h('span', { class: 'slot' });
        const paintSections = () => {
            list.replaceChildren(...layout.map((sec, si) => h('div', { class: 'fsec' + (hover === si ? ' drop' : ''), 'data-index': String(si) },
                h('div', { class: 'sec-cap' }, h('span', { text: sec.label }), h('span', { text: String(sec.items.length) })),
                h('div', { class: 'fcov' }, ...sec.items.flatMap((m, i) => [hover === si && slotAt === i ? slot() : null,
                    coverTile(m, 'c' + (lift === m.group.id ? ' gone' : ''), { title: m.title, 'data-id': m.group.id, onpointerdown: e => startDrag(e, m) })]),
                hover === si && slotAt >= sec.items.length ? slot() : null))));
        };
        const startDrag = (e, m) => {
            if (e.button) return;
            e.preventDefault();
            lift = m.group.id;
            const ghost = coverTile(m, 'c flift', { 'aria-hidden': 'true' });
            list.append(ghost);
            const scroll = edgeScroller();
            let at = e, raf = 0;
            const place = ev => {
                at = ev;
                const secEl = document.elementsFromPoint(ev.clientX, ev.clientY).find(n => n.classList?.contains('fsec') && list.contains(n));
                hover = secEl ? Number(secEl.dataset.index) : null; slotAt = null;
                if (secEl) slotAt = [...secEl.querySelectorAll('.fcov .c')].filter(c => c.dataset.id && c.dataset.id !== m.group.id)
                    .filter(c => { const r = c.getBoundingClientRect(); return r.left + r.width / 2 < ev.clientX; }).length;
                paintSections();
                list.append(ghost);
                ghost.style.left = ev.clientX - 18 + 'px'; ghost.style.top = ev.clientY - 18 + 'px';
            };
            const tick = now => { if (scroll(list, at.clientX, at.clientY, now)) place(at); raf = requestAnimationFrame(tick); };
            const end = () => {
                document.removeEventListener('pointermove', place); document.removeEventListener('pointerup', drop); document.removeEventListener('keydown', key, true);
                document.removeEventListener('pointercancel', end);
                cancelAnimationFrame(raf); lift = null; hover = null; slotAt = null; paintSections();
            };
            const drop = () => {
                if (hover !== null) {
                    const from = layout.find(sec => sec.items.includes(m)), to = layout[hover], index = slotAt ?? to.items.length;
                    from.items.splice(from.items.indexOf(m), 1);
                    to.items.splice(Math.min(index, to.items.length), 0, m);
                }
                end();
            };
            const key = ev => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end(); } };
            document.addEventListener('pointermove', place); document.addEventListener('pointerup', drop); document.addEventListener('pointercancel', end); document.addEventListener('keydown', key, true);
            raf = requestAnimationFrame(tick); place(e);
        };
        // Add a group: groups outside this franchise, matched by title; Add puts it in the last divider.
        let candidates = null, shown = [];
        const find = textInput('Find a group to add', '', { class: '' });
        const results = h('div', { class: 'found', hidden: true });
        const addGroup = c => {
            if (added.has(c.id)) return;
            added.add(c.id);
            layout[layout.length - 1].items.push({ title: c.name, thumb: c.cover || '', group: { id: c.id, role: 'set' } });
            find.value = ''; showResults(); paintSections();
        };
        const showResults = async () => {
            const q = find.value.trim().toLowerCase();
            if (!q) { results.hidden = true; shown = []; return; }
            if (!candidates) { try { candidates = (await api.organizationReview({ division })).groups || []; } catch { candidates = []; } }
            shown = candidates.filter(c => c.role === 'set' && c.parentId !== g.id && !added.has(c.id) && c.name.toLowerCase().includes(q)).slice(0, 6);
            const parentName = c => candidates.find(p => p.id === c.parentId)?.name;
            results.replaceChildren(...shown.map((c, i) => h('div', { class: 'found-row' + (i ? '' : ' top'), 'data-result': c.id },
                coverTile({ thumb: c.cover }, 'c'),
                h('div', { class: 'nm' }, h('span', { text: c.name, title: c.name }),
                    h('small', { text: `${capWord(words.group[0])} · ${A.itemsWord(division, c.files.length + (c.more || 0))} · ${c.parentId ? 'in ' + (parentName(c) || 'a franchise') : 'in no franchise'}` })),
                h('button', { type: 'button', class: 'btn sm', onmousedown: e => e.preventDefault(), onclick: () => addGroup(c) }, 'Add'))),
            h('div', { class: 'tree-none', text: shown.length ? `Adds to the last divider, ${layout[layout.length - 1].label}. Enter adds the top one.` : 'Nothing to add.' }));
            results.hidden = false;
        };
        find.addEventListener('input', showResults);
        find.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); if (shown[0]) addGroup(shown[0]); } });
        find.addEventListener('blur', () => { find.value = ''; results.hidden = true; shown = []; });
        const tracks = albums.reduce((n, m) => n + (m.playlist?.count || 0), 0);
        const facts = [`${albums.length} ${albums.length === 1 ? words.group[0] : words.group[1]}`, tracks ? A.itemsWord(division, tracks) : '', `${real.length} divider${real.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ');
        const f = frame({ title: 'Franchise details', cls: 'details',
            onOk: async () => {
                guard();
                if (!name.value.trim()) throw new Error('Type a name first.');
                // Everything is one edit, so one Save is one Undo step.
                const edit = { action: 'details', keys: [g.id] };
                if (shape() !== startShape) edit.layout = layout.map(sec => ({ sectionId: sec.id, ids: sec.items.map(m => m.group.id) }));
                if (tag.value.trim() !== startTag) edit.tag = tag.value.trim();
                if (name.value.trim() !== item.title) edit.label = name.value.trim();
                if (color !== (g.color || 0)) edit.color = color;
                if (hidden !== !!g.hidden) edit.hidden = hidden;
                if (Object.keys(edit).length > 2) await apply(edit);
            },
            body: h('div', { class: 'dlg-b' }, h('div', { class: 'det fr-det' },
                h('div', { class: 'fields' }, field('Name', name), field('Tag · up to 6 letters', tag),
                    group('Colour', swatches(color, n => { color = n; })),
                    toggle(hidden, 'Hidden while browsing', value => { hidden = value; }),
                    h('div', { class: 'res-facts', text: facts })),
                h('div', { class: 'fields' }, group('Dividers', list),
                    group('Add a group', h('label', { class: 'search' }, icon('search'), find), results)))) });
        paintSections();
        name.addEventListener('input', () => f.setOk(!!name.value.trim()));
        f.show(name);
    }

    // Combine several groups into one. The kept cover gives the result its name, cover and place; the cover order
    // is the divider order. Nothing is sent before Combine is pressed. `keep`: the group something was dropped on.
    async function openCombineDialog(groups, keep) {
        if (!groups?.length || groups.length < 2) return toast('Pick two or more groups to combine.', 'err');
        const division = groups[0].group.division, words = A.words(division), word = words.group[0], music = division === 'music', video = division === 'video';
        let parts;
        try {
            const stored = new Map(((await api.groupEditChoices()).groups || []).map(g => [g.id, g.name])); // g.title may carry the franchise ("JoJo · Season 1")
            parts = await Promise.all(groups.map(async g => {
                const pl = await api.openPlaylist(g.key, { category: g.category }), items = pl.items || [];
                return { group: g, name: stored.get(g.group.id) || g.title, items, art: coverUrl(g) || coverUrl(items.find(coverUrl)), dividers: new Set(items.map(m => m.divider).filter(Boolean)).size };
            }));
        } catch (err) { return toast(err.message, 'err'); }
        let kept = parts.find(p => p.group === keep) || parts.reduce((best, p) => p.items.length > best.items.length ? p : best, parts[0]);
        let asDividers = true, typed = null; // the name follows the kept cover until it is typed
        const facts = p => [A.itemsWord(division, p.items.length), p.dividers ? `${p.dividers} divider${p.dividers === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
        const covers = h('div', { class: 'cmb-covers' });
        const resultCover = art('res-cover' + (video ? ' vid' : ''), kept.art);
        const name = textInput('Name', kept.name);
        const resultFacts = h('div', { class: 'res-facts' }), resultList = h('div', { class: 'res-list' });
        const finalName = () => name.value.trim() || kept.name;
        const plan = () => A.combinePlan(parts.map(p => ({ name: p.name, items: p.items.map(m => ({ key: m.key, divider: m.divider })) })), asDividers);
        const reorder = (from, to) => { if (to < 0 || to >= parts.length) return false; parts.splice(to, 0, parts.splice(from, 1)[0]); paint(); return true; };
        const note = h('span', { class: 'note' });
        function paint() {
            covers.replaceChildren(...parts.map((p, i) => h('button', { type: 'button', class: 'dcover' + (video ? ' vid' : '') + (p === kept ? ' keep' : ''), 'aria-pressed': String(p === kept), title: p.name,
                onpointerdown: e => reorderDrag(e, { root: covers, selector: '.dcover', axis: 'x', onDrop: reorder, onClick: () => keepPart(p) }),
                onclick: e => { if (!e.detail) keepPart(p); }, // Space or Enter; the pointer goes through reorderDrag
                onkeydown: e => { if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { e.preventDefault(); e.stopPropagation(); const to = i + (e.key === 'ArrowLeft' ? -1 : 1); if (reorder(i, to)) covers.children[to]?.focus(); } } },
            h('span', { class: 'ord', text: String(i + 1) }), h('span', { class: 'grip', title: 'Drag to reorder' }, icon('grip')), art('cover', p.art),
            h('div', { class: 't', text: p.name }), h('div', { class: 's', text: facts(p) }), h('span', { class: 'keepb', text: 'Kept' }))));
            const result = plan();
            setArt(resultCover, kept.art);
            const dividers = new Set(Object.values(result.names)).size;
            resultFacts.textContent = [A.itemsWord(division, result.members.length), dividers ? `${dividers} divider${dividers === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
            resultList.replaceChildren(...(dividers ? [...new Set(result.members.map(k => result.names[k]).filter(Boolean))] : parts.map(p => p.name))
                .map((label, i) => h('div', {}, h('b', { text: String(i + 1) }), h('span', { text: label, title: label }))));
            const text = `The result takes the place of “${short(kept.name, 28)}”.`;
            note.textContent = text; note.title = text;
        }
        function keepPart(p) {
            kept = p;
            if (typed === null) name.value = p.name;
            const index = parts.indexOf(p);
            paint(); covers.children[index]?.focus?.({ preventScroll: true });
        }
        const f = frame({ title: `Combine ${parts.length} ${words.group[1]} into one`, cls: 'combine', okLabel: 'Combine', extra: [note],
            onOk: async () => {
                const result = plan(), { revision } = await api.groupEditChoices();
                const request = { action: 'disc', keys: parts.filter(p => p !== kept).map(p => p.group.group.id), targetId: kept.group.group.id,
                    members: result.members, names: result.names, label: finalName(), expectedRevision: revision };
                request.confirmation = (await api.previewGroupEdit(request)).confirmation;
                await apply(request);
            },
            body: h('div', { class: 'cmb' },
                h('div', { class: 'cmb-left' }, h('p', { class: 'cmb-intro', text: `Click the ${word} to keep: the result takes its name, cover and place. Drag to set the order (Alt+arrows with the keyboard).` }), covers),
                h('div', { class: 'cmb-right' }, cap('Result'), resultCover, name, resultFacts,
                    toggle(asDividers, `Each ${word} becomes a divider`, value => { asDividers = value; paint(); }), resultList)) });
        name.addEventListener('input', () => { typed = name.value; f.setOk(!!name.value.trim()); });
        paint();
        f.show(name);
    }

    // Leaving Edit library with unsaved changes. Enter saves, Esc keeps editing.
    let leaving = null;
    function openLeaveDialog({ changes, empty, onSave, onDiscard }) {
        if (leaving?.open) return;
        const f = frame({ title: 'Save your changes?', light: true, cancelLabel: 'Keep editing', onOk: async () => { f.dlg.close(); onSave(); },
            extra: [h('button', { type: 'button', class: 'btn danger-q', onclick: () => { f.dlg.close(); onDiscard(); } }, 'Discard'), h('span', { class: 'grow' })],
            body: h('div', { class: 'dlg-b' }, h('p', { class: 'dlg-p', text: `You made ${changes} change${changes === 1 ? '' : 's'} in Edit library. Save them, or discard them and go back to how the library was?` }), empty ? h('p', { class: 'dlg-p', text: 'Empty groups are removed automatically when you save.' }) : null) });
        leaving = f.dlg;
        f.show();
    }
    // Done with empty groups in the draft: name them before they go.
    function openEmptyDialog({ names, onOk }) {
        const list = names.slice(0, 5).map(n => `“${n}”`).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');
        const f = frame({ title: 'Empty groups are removed automatically', light: true, cancelLabel: 'Keep editing', okLabel: 'Remove and save', onOk: async () => { f.dlg.close(); onOk(); },
            body: h('div', { class: 'dlg-b' }, h('p', { class: 'dlg-p', text: list })) });
        f.show();
    }
    // A dropped folder: which media types to add. A type the folder lacks is greyed out. answer(types), or null when cancelled.
    function openDropTypes(counts, answer) {
        const files = n => n.toLocaleString('en-US') + (n === 1 ? ' file' : ' files');
        const boxes = [['video', 'Video'], ['image', 'Image'], ['sfx', 'Sound'], ['music', 'Music']].map(([type, name]) => {
            const box = h('input', { type: 'checkbox', value: type, checked: counts[type] > 0, disabled: !counts[type], onchange: () => paint() });
            return { box, row: h('label', { class: 'opt drop-type' + (counts[type] ? '' : ' off') }, box, h('span', { class: 'grow', text: name }), h('span', { class: 'n', text: counts[type] ? files(counts[type]) : 'None' })) };
        });
        const picked = () => boxes.filter(b => b.box.checked).map(b => b.box.value);
        let result = null;
        const f = frame({ title: 'Which media do you want to add?', okLabel: 'Add', onOk: async () => { result = picked(); },
            body: h('div', { class: 'dlg-b drop-types', role: 'group', 'aria-label': 'Media types' }, ...boxes.map(b => b.row)) });
        const paint = () => {
            const total = picked().reduce((n, type) => n + counts[type], 0);
            f.ok.textContent = total ? 'Add ' + files(total) : 'Add';
            f.setOk(total > 0);
        };
        f.dlg.addEventListener('close', () => answer(result), { once: true });
        paint();
        f.show();
    }
    // Done found that another panel removed something edited here: drop just that change, or keep editing.
    function openConflictDialog({ message, onDrop }) {
        const f = frame({ title: "Couldn't save", cancelLabel: 'Keep editing', okLabel: 'Drop that change', onOk: async () => { f.dlg.close(); onDrop(); },
            body: h('div', { class: 'dlg-b' }, h('p', { class: 'dlg-p', text: message }), h('p', { class: 'dlg-p', text: 'Drop that change to save the rest, or keep editing.' })) });
        f.show();
    }
    return { openConflictDialog, openEmptyDialog, openDetailsDialog, openCombineDialog, openLeaveDialog, openDropTypes, frame, swatches };
};
