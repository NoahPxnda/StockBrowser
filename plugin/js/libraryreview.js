// Editable organisation review (layout A). Every change is a host operation; the view is always re-read from the host.
(function (root) {
    const NAMES = { video: 'Video', image: 'Images', texture: 'Textures', gif: 'GIFs', music: 'Music', sfx: 'Sound' };
    const ICONS = { video: '▷', image: '▧', texture: '▦', gif: '▤', music: '♫', sfx: '≋' };
    const VISUAL = ['video', 'image', 'texture', 'gif'], AUDIO = ['music', 'sfx'];
    const TYPING = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
    const MIME = 'application/x-stock-review';
    // confirm(text, action) → boolean; prompt(kind, values) → values | null; covers(item, done); exceptions({ body, done }); thumb(key) → url | null.
    function create({ h, api, confirm, prompt, covers = () => {}, exceptions = null, thumb = null, modalOpen = () => false }) {
        const element = h('div', { class: 'review-root' });
        let divisions = [], division = 'video', view = null, error = '', notice = '', busy = false, stale = false;
        let selection = new Set(), renaming = null, pickup = null, tagFilter = '', search = '', ungrouped = { items: [], hasMore: false, matching: 0 };
        let folded = new Set(), menu = null, detail = false, context = {}, focusKey = null, ungroupedRequest = 0;
        const thumbs = new Map();
        const groupById = id => view?.groups.find(g => g.id === id);
        const fileInGroups = key => view?.groups.some(g => g.files.some(f => f.key === key));
        const isFile = key => fileInGroups(key) || ungrouped.items.some(f => f.key === key);
        const lower = text => String(text || '').toLowerCase();
        const button = (text, onclick, cls = '', attrs = {}) => h('button', { type: 'button', class: cls, text, onclick, disabled: busy, ...attrs });

        async function load() {
            const request = ++ungroupedRequest;
            const [next, loose] = await Promise.all([api.organizationReview({ division }),
                api.organizationUngrouped({ division, query: search, offset: 0, limit: 40 })]);
            if (request !== ungroupedRequest) return;
            view = next; ungrouped = loose;
            for (const key of [...selection]) if (!groupById(key) && !isFile(key)) selection.delete(key);
            if (division !== 'sfx') for (const g of view.groups) if (g.role === 'set' && !thumbs.has(g.key)) wantThumb(g.key, () => paint());
        }
        // Thumbnails load three at a time; a file's only when its row scrolls into view. A miss is remembered, not retried.
        const pending = new Map(), queue = [];
        let active = 0;
        function wantThumb(key, apply) {
            if (!thumb) return;
            const url = thumbs.get(key);
            if (url) return apply(url);
            if (pending.has(key)) return pending.get(key).push(apply);
            if (thumbs.has(key)) return;
            pending.set(key, [apply]); thumbs.set(key, null); queue.push(key); pump();
        }
        function pump() {
            while (active < 3 && queue.length) {
                const key = queue.shift(); active++;
                Promise.resolve(thumb(key)).catch(() => null).then(url => {
                    if (url) { thumbs.set(key, url); for (const apply of pending.get(key)) apply(url); }
                    pending.delete(key); active--; pump();
                });
            }
        }
        const thumbImg = url => h('img', { src: url, alt: '', draggable: 'false' });
        const seen = typeof IntersectionObserver === 'function' ? new IntersectionObserver(entries => {
            for (const e of entries) if (e.isIntersecting) { seen.unobserve(e.target); wantThumb(e.target.dataset.thumbKey, url => e.target.replaceChildren(thumbImg(url))); }
        }, { rootMargin: '200px' }) : null;
        const watch = (el, key) => { if (!thumb || !VISUAL.includes(division)) return; el.dataset.thumbKey = key; if (thumbs.get(key)) el.replaceChildren(thumbImg(thumbs.get(key))); else seen?.observe(el); };
        async function reload(message = '') {
            try { await load(); error = ''; stale = false; notice = message; }
            catch (e) { error = 'Could not read the organisation: ' + e.message; stale = true; }
            paint();
        }
        async function moreUngrouped() {
            const request = ++ungroupedRequest;
            try {
                const page = await api.organizationUngrouped({ division, query: search, offset: ungrouped.items.length, limit: 40, expectedRevision: view.revision });
                if (request !== ungroupedRequest) return;
                ungrouped = page.restart ? page : { ...page, items: [...ungrouped.items, ...page.items] };
            } catch (e) { error = e.message; }
            paint();
        }
        async function searchUngrouped(value) {
            search = value; const request = ++ungroupedRequest;
            try { const page = await api.organizationUngrouped({ division, query: search, offset: 0, limit: 40 }); if (request === ungroupedRequest) ungrouped = page; }
            catch (e) { error = e.message; }
            paint();
        }

        // One host call per user action. Failures keep the selection and offer Refresh rather than guessing success.
        async function mutate(edit, message, { confirmText = '', preview = false } = {}) {
            if (busy || !view) return false;
            if (confirmText && !await confirm(confirmText, edit.action)) return false;
            busy = true; paint();
            try {
                const request = { ...edit, expectedRevision: view.revision };
                try {
                    if (preview) request.confirmation = (await api.previewGroupEdit(request)).confirmation;
                    await api.editGroups(request);
                } catch (e) {
                    if (preview || !/Preview and confirm/.test(e.message)) throw e;
                    busy = false;
                    if (!await confirm('This changes an accepted album’s membership. Files are not deleted, and Ctrl+Z undoes it.', edit.action)) { paint(); return false; }
                    busy = true;
                    request.confirmation = (await api.previewGroupEdit(request)).confirmation;
                    await api.editGroups(request);
                }
                await load(); error = ''; stale = false; notice = message;
                return true;
            } catch (e) { error = e.message; stale = true; return false; }
            finally { busy = false; paint(); }
        }
        async function undo() {
            if (busy || !view?.canUndo) { notice = view && !view.canUndo ? 'Nothing to undo.' : notice; paint(); return; }
            busy = true; paint();
            try { await api.undoOrganization(view.revision); await load(); error = ''; stale = false; notice = 'Edit undone.'; }
            catch (e) { error = e.message; stale = true; }
            finally { busy = false; paint(); }
        }

        const SAFE = 'Files are not deleted, and Ctrl+Z undoes this.';
        function dissolve(g) {
            const children = view.groups.filter(c => c.parentId === g.id);
            const files = g.files.length + children.reduce((n, c) => n + c.files.length, 0);
            return mutate({ action: 'dissolve', keys: [g.id] }, `${g.name} ungrouped.`, { preview: true,
                confirmText: `Ungroup “${g.name}”${children.length ? ` and its ${children.length} groups` : ''}? ${files} files return to Ungrouped. ${SAFE}` });
        }
        function merge(from, to) {
            return mutate({ action: 'merge', keys: [from.id], targetId: to.id }, `Merged into ${to.name}.`, { preview: true,
                confirmText: `Merge “${from.name}” into “${to.name}”? Its ${from.files.length} files move and the empty group is removed.${division === 'music' ? ' The destination album’s details and cover are kept.' : ''} ${SAFE}` });
        }
        // data: { file } | { group } | { tag }; target: group/franchise ID, a file key, 'ungrouped' or 'root'.
        async function drop(data, target) {
            if (!view || !data || !target) return;
            pickup = null;
            if (data.tag) {
                if (!isFile(target)) return;
                const keys = selection.has(target) && [...selection].every(isFile) ? [...selection] : [target];
                return mutate({ action: 'tags', keys, tags: { add: [data.tag] } }, `Tagged ${keys.length} ${keys.length === 1 ? 'file' : 'files'} “${data.tag}”.`);
            }
            const to = groupById(target);
            if (data.file) {
                const keys = selection.has(data.file) && selection.size > 1 && [...selection].every(isFile) ? [...selection] : [data.file];
                if (target === 'ungrouped') return keys.every(k => !fileInGroups(k)) ? undefined : mutate({ action: 'remove', keys: keys.filter(fileInGroups) }, 'Left ungrouped.');
                if (!to || to.role !== 'set') { notice = 'Drop files on a group.'; return paint(); }
                return mutate({ action: 'move', keys, targetId: to.id }, `Moved to ${to.name}.`);
            }
            const g = groupById(data.group);
            if (!g || g.id === target) return;
            if (to && to.role === g.role) return merge(g, to);
            if (to && to.role === 'umbrella' && g.role === 'set') return g.parentId === to.id ? undefined : mutate({ action: 'move', keys: [g.id], targetId: to.id }, `Added to ${to.name}.`);
            if (target === 'root' && g.parentId) return mutate({ action: 'remove', keys: [g.id] }, `${g.name} moved out of its franchise.`);
        }
        async function createGroup(role) {
            const values = await prompt(role === 'umbrella' ? 'franchise' : division === 'music' ? 'album' : 'group', { name: '' });
            const name = String(values?.name || '').trim();
            if (!name) return;
            await mutate({ action: 'create', keys: [], division, role, label: name }, `${name} created.`);
        }
        async function rename(id, value) {
            const g = groupById(id), name = String(value || '').trim();
            renaming = null;
            if (!g || !name || name === g.name) return paint();
            focusKey = id;
            await mutate({ action: 'rename', keys: [id], label: name }, `Renamed to ${name}.`);
        }
        async function editFile(file) {
            const values = await prompt('file', { name: file.name, tags: file.tags.join(', ') });
            if (!values) return;
            const name = String(values.name || '').trim(), wanted = String(values.tags || '').split(',').map(t => t.trim()).filter(Boolean);
            const add = wanted.filter(t => !file.tags.includes(t)), remove = file.tags.filter(t => !wanted.includes(t));
            if (name && name !== file.name && !await mutate({ action: 'display', keys: [file.key], names: { [file.key]: name } }, 'Display name saved.')) return;
            if (add.length || remove.length) await mutate({ action: 'tags', keys: [file.key], tags: { add, remove } }, 'Tags saved.');
        }
        async function addTag() {
            const keys = [...selection].filter(isFile);
            if (!keys.length) { notice = 'Select files first, or drag a tag onto a file.'; return paint(); }
            const values = await prompt('tag', { name: '' });
            const name = String(values?.name || '').trim();
            if (name) await mutate({ action: 'tags', keys, tags: { add: [name] } }, `Tagged ${keys.length} ${keys.length === 1 ? 'file' : 'files'} “${name}”.`);
        }
        async function albumMenu(id, action) {
            menu = null;
            const g = groupById(id);
            if (!g) return paint();
            if (action === 'cover') { paint(); return covers({ key: g.key, title: g.name, artist: g.artist, revision: view.revision }, () => { thumbs.delete(g.key); return reload('Cover changed.'); }); }
            const values = await prompt('album', { album: g.name, artist: g.artist, year: g.year, genre: g.genre });
            if (!values) return paint();
            const fields = Object.fromEntries(['album', 'artist', 'year', 'genre'].map(k => [k, String(values[k] ?? '').trim()]));
            if (!fields.album) { notice = 'An album needs a name.'; return paint(); }
            await mutate({ action: 'albumMetadata', keys: [id], fields }, 'Album details saved for the album and its tracks.');
        }
        async function deleteSelected() {
            const keys = [...selection];
            if (!keys.length) return;
            const groups = keys.map(groupById).filter(Boolean);
            if (groups.length && groups.length !== keys.length) { notice = 'Select groups or files, not both.'; return paint(); }
            if (groups.length > 1) { notice = 'Ungroup one group at a time.'; return paint(); }
            if (groups.length) { if (await dissolve(groups[0])) selection.clear(); return paint(); }
            const placed = keys.filter(fileInGroups);
            if (placed.length && await mutate({ action: 'remove', keys: placed }, 'Left ungrouped.')) selection.clear();
            paint();
        }
        function show(next) {
            if (!divisions.includes(next) || next === division && view) return;
            division = next; selection.clear(); renaming = null; pickup = null; tagFilter = ''; search = ''; menu = null; detail = false; notice = ''; error = ''; view = null;
            paint(); context.changed?.(division);
            return reload();
        }
        async function open(value) {
            context = value || {};
            divisions = (context.divisions || []).filter(d => NAMES[d]);
            division = divisions.includes(context.division) ? context.division : divisions[0];
            selection.clear(); asks.clear(); renaming = null; pickup = null; tagFilter = ''; search = ''; menu = null; detail = false; notice = ''; error = ''; view = null; folded = new Set();
            if (!division) { error = 'No completed media to review.'; return paint(); }
            paint(); context.changed?.(division);
            await reload();
            applyTarget();
        }
        // A stable group or file target is selected for review; one that is gone or in another media type fails closed.
        function applyTarget() {
            const t = context.target;
            if (!t || view == null || stale) return;
            const keys = t.groupId ? [t.groupId] : t.assetKeys || [];
            const found = keys.filter(k => groupById(k) || isFile(k));
            if (!found.length) { error = 'That group or those files are no longer in this media type. Nothing was changed; choose again.'; return paint(); }
            selection = new Set(found); focusKey = found[0];
            if (found.length < keys.length) notice = 'Some selected files are no longer here and were skipped.';
            paint();
        }
        // Global keys while the review is shown. Typing in a field or another modal is never intercepted.
        async function keydown(e) {
            const typing = TYPING.has(e.target?.tagName) || e.target?.isContentEditable;
            if (typing || modalOpen() || renaming) return;
            const mod = e.ctrlKey || e.metaKey;
            if (mod && lower(e.key) === 'z' && !e.shiftKey) { e.preventDefault?.(); return undo(); }
            if (e.key === 'Escape') {
                if (menu) { menu = null; return paint(); }
                if (pickup) { pickup = null; notice = 'Move cancelled.'; return paint(); }
                if (selection.size) { e.preventDefault?.(); selection.clear(); return paint(); }
                return;
            }
            if ((e.key === 'Delete' || e.key === 'Backspace') && selection.size) { e.preventDefault?.(); return deleteSelected(); }
        }
        function select(e, key) {
            e.stopPropagation?.();
            if (e.ctrlKey || e.metaKey) { selection.has(key) ? selection.delete(key) : selection.add(key); }
            else selection.clear();
            paint();
        }
        // Space picks up a row; Enter on a destination places it; Escape cancels (handled in keydown).
        function rowKeys(e, data, key) {
            if (TYPING.has(e.target?.tagName) || e.target?.tagName === 'BUTTON' && e.target !== e.currentTarget) return;
            if (e.key === ' ' && !pickup) { e.preventDefault?.(); e.stopPropagation?.(); pickup = data; focusKey = key; notice = 'Picked up. Tab to a group, then press Enter to place it. Escape cancels.'; return paint(); }
            if (e.key === 'Enter' && pickup) { e.preventDefault?.(); e.stopPropagation?.(); return drop(pickup, key); }
            if ((e.key === 'ContextMenu' || e.key === 'F10' && e.shiftKey) && division === 'music' && groupById(key)?.role === 'set') { e.preventDefault?.(); menu = key; return paint(); }
        }
        const dragStart = data => e => { e.stopPropagation?.(); e.dataTransfer?.setData(MIME, JSON.stringify(data)); if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'; };
        const dropZone = target => ({
            ondragover: e => { if ([...(e.dataTransfer?.types || [])].includes(MIME)) { e.preventDefault(); e.stopPropagation?.(); } },
            ondrop: e => { e.preventDefault(); e.stopPropagation?.(); let data = null; try { data = JSON.parse(e.dataTransfer.getData(MIME)); } catch { return; } drop(data, target); },
        });

        // ---------- rendering ----------
        const remember = (key, el) => { if (key && key === focusKey) paint.focus = el; return el; };
        function fileRow(f) {
            const dim = tagFilter && !f.tags.includes(tagFilter);
            const album = division === 'music' ? view.groups.find(g => g.files.includes(f)) : null;
            const art = album && thumbs.get(album.key);
            const fileThumb = h('span', { class: 'file-thumb ' + division, 'aria-hidden': 'true' }, art ? h('img', { src: art, alt: '', draggable: 'false' }) : ICONS[division]);
            watch(fileThumb, f.key);
            return remember(f.key, h('div', { class: 'file-row' + (selection.has(f.key) ? ' selected-item' : '') + (dim ? ' tag-dimmed' : '') + (pickup?.file === f.key ? ' picked' : ''),
                'data-select': f.key, draggable: 'true', tabindex: '0', role: 'option', 'aria-selected': String(selection.has(f.key)), 'aria-label': f.name,
                onclick: e => select(e, f.key), onkeydown: e => rowKeys(e, { file: f.key }, f.key), ondragstart: dragStart({ file: f.key }), ...dropZone(f.key) },
            fileThumb,
            h('div', { class: 'file-text' }, h('strong', { text: f.name }), h('small', { text: f.tags.join(', ') || (album?.artist ? album.artist + ' · ' + album.name : 'No tags') })),
            h('div', { class: 'file-actions' }, button('Edit', e => { e.stopPropagation(); editFile(f); }, 'quiet', { 'aria-label': 'Edit ' + f.name }))));
        }
        function heading(g, kind) {
            const isFolded = folded.has(g.id), music = division === 'music' && g.role === 'set';
            const art = g.role === 'set' && thumbs.get(g.key);
            const name = renaming === g.id
                ? h('input', { class: 'rename-input', 'data-rename': g.id, value: g.name, maxlength: '100', 'aria-label': 'Rename ' + g.name,
                    onkeydown: e => { e.stopPropagation?.(); if (e.key === 'Enter') { e.preventDefault?.(); rename(g.id, e.target.value); } else if (e.key === 'Escape') { renaming = null; focusKey = g.id; paint(); } },
                    onblur: e => { if (renaming === g.id) rename(g.id, e.target.value); } })
                : h('button', { type: 'button', class: 'rename-name', text: g.name, title: 'Click to rename', disabled: busy, onclick: e => { e.stopPropagation(); renaming = g.id; paint(); } });
            if (renaming === g.id) paint.focus = name;
            return h('div', { class: 'group-heading', draggable: g.role === 'set' || division !== 'music' ? 'true' : null, ondragstart: dragStart({ group: g.id }),
                oncontextmenu: music ? e => { e.preventDefault(); menu = g.id; paint(); } : null },
            button(isFolded ? '▸' : '▾', e => { e.stopPropagation(); isFolded ? folded.delete(g.id) : folded.add(g.id); paint(); }, 'fold-toggle', { 'aria-expanded': String(!isFolded), 'aria-label': (isFolded ? 'Expand ' : 'Collapse ') + g.name }),
            g.role === 'set' ? h('div', { class: 'group-art ' + division, 'aria-hidden': 'true' }, art ? h('img', { src: art, alt: '', draggable: 'false' }) : ICONS[division]) : null,
            h('h3', {}, name, h('small', { text: g.role === 'umbrella' ? 'Franchise' : music ? g.artist || 'Artist unknown' : kind })),
            h('div', { class: 'hover-tools' },
                music ? button('⋯', e => { e.stopPropagation(); menu = menu === g.id ? null : g.id; paint(); }, 'album-more', { 'aria-label': 'Album options for ' + g.name, 'aria-haspopup': 'menu' }) : null,
                button('×', e => { e.stopPropagation(); dissolve(g); }, 'ungroup-x', { 'aria-label': 'Ungroup ' + g.name, title: g.role === 'umbrella' ? 'Ungroup franchise' : 'Ungroup group' })),
            menu === g.id ? h('div', { class: 'album-menu', role: 'menu' },
                button('Find replacement cover…', e => { e.stopPropagation(); albumMenu(g.id, 'cover'); }, '', { role: 'menuitem' }),
                button('Change album metadata…', e => { e.stopPropagation(); albumMenu(g.id, 'metadata'); }, '', { role: 'menuitem' })) : null);
        }
        function groupCard(g) {
            const kind = division === 'music' ? 'Album' : division === 'texture' ? 'Material' : 'Group';
            return remember(g.id, h('section', { class: 'media-group' + (selection.has(g.id) ? ' selected-item' : '') + (pickup?.group === g.id ? ' picked' : ''), 'data-select': g.id, tabindex: '0',
                'aria-label': kind + ' ' + g.name, onclick: e => select(e, g.id), onkeydown: e => rowKeys(e, { group: g.id }, g.id), ...dropZone(g.id) },
            heading(g, kind),
            folded.has(g.id) ? null : h('div', { class: 'group-files', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': g.name + ' files' },
                ...(g.files.length ? g.files.map(fileRow) : [h('p', { class: 'empty', text: 'Drop files here.' })]),
                g.more ? h('p', { class: 'empty', text: `+${g.more} more in the Library` }) : null)));
        }
        // Folded cards are short, so two columns are packed by estimated height rather than strict alternation.
        function columns(groups) {
            if (!groups.length) return null;
            const cols = [[], []], heights = [0, 0];
            for (const g of groups) { const i = heights[0] <= heights[1] ? 0 : 1; cols[i].push(groupCard(g)); heights[i] += 68 + (folded.has(g.id) ? 0 : Math.max(1, g.files.length) * 55); }
            return h('div', { class: 'group-grid' }, ...cols.filter(c => c.length).map(c => h('div', { class: 'group-column' }, ...c)));
        }
        function franchise(f) {
            const children = view.groups.filter(g => g.parentId === f.id && g.role === 'set');
            return remember(f.id, h('section', { class: 'franchise-zone' + (selection.has(f.id) ? ' selected-item' : ''), 'data-select': f.id, tabindex: '0', 'aria-label': 'Franchise ' + f.name,
                onclick: e => select(e, f.id), onkeydown: e => rowKeys(e, { group: f.id }, f.id), ...dropZone(f.id) },
            heading(f, 'Franchise'),
            folded.has(f.id) ? null : h('div', { class: 'franchise-contents' }, columns(children) || h('p', { class: 'empty', text: 'Drop groups here.' }))));
        }
        function tabs() {
            const family = (list, label) => { const items = divisions.filter(d => list.includes(d)); return items.length ? h('span', { class: 'review-family', role: 'group', 'aria-label': label },
                ...items.map(d => h('button', { type: 'button', text: NAMES[d], 'data-review-tab': d, 'aria-pressed': String(d === division), onclick: () => show(d) }))) : null; };
            const visual = family(VISUAL, 'Visual media'), audio = family(AUDIO, 'Audio media');
            return divisions.length > 1 ? h('nav', { class: 'review-tabs', 'aria-label': 'Review media' }, visual, visual && audio ? h('span', { class: 'review-media-divider', role: 'separator', 'aria-orientation': 'vertical' }) : null, audio) : null;
        }
        function tagBox() {
            return h('div', { class: 'tag-box', role: 'group', 'aria-label': NAMES[division] + ' tags' }, h('strong', { text: 'Tags:' }),
                ...(view.tags.length ? view.tags.map(t => h('button', { type: 'button', class: 'tag-pill' + (tagFilter === t.name ? ' on' : ''), draggable: 'true', 'aria-pressed': String(tagFilter === t.name),
                    title: 'Highlight files with this tag. Drag onto a file to add it.', onclick: () => { tagFilter = tagFilter === t.name ? '' : t.name; paint(); }, ondragstart: dragStart({ tag: t.name }) },
                t.name, h('small', { text: String(t.count) }))) : [h('small', { class: 'empty', text: 'No tags yet.' })]),
                button('+', addTag, 'tag-add quiet', { 'aria-label': 'Add a tag to selected files', title: 'Add a tag to selected files' }));
        }
        // Ask AI: one session-only conversation per media pool. The host validates every proposal; nothing changes until Apply.
        const asks = new Map();
        const askState = () => { if (!asks.has(division)) asks.set(division, { open: false, loaded: false, text: '', busy: false, available: false, reason: '', items: [], error: '', research: false }); return asks.get(division); };
        async function toggleAsk() {
            const a = askState();
            a.open = !a.open;
            if (a.open && !a.loaded) {
                try { const st = await api.orgAssistantStatus({ division }); a.available = st.available; a.reason = st.reason || ''; a.items = st.transcript.map(m => ({ role: m.role, text: m.text, proposals: [] })); a.loaded = true; }
                catch (e) { a.error = e.message; }
            }
            a.refocus = a.open; paint();
        }
        async function sendAsk() {
            const a = askState(), text = a.text.trim();
            if (!text || a.busy) return;
            const pool = division;
            a.busy = true; a.error = ''; a.items.push({ role: 'user', text, proposals: [] }); a.text = ''; paint();
            try {
                const r = await api.orgAssistantAsk({ division: pool, selection: [...selection], text, ...(division === 'music' && a.research ? { research: true } : {}) });
                a.items.push({ role: 'assistant', text: r.rejected || r.text, proposals: r.proposals.map(p => ({ ...p, state: '' })) });
            } catch (e) { a.error = e.message; a.items.pop(); a.text = text; }
            a.busy = false; a.refocus = true; paint();
        }
        async function applyAsk(p) {
            if (busy) return;
            try { await api.orgAssistantApply(p.id, { division, ...(p.needsArtConfirm ? { confirmAlbumArt: p.confirmed === true } : {}) }); p.state = 'applied'; await reload('Applied. Ctrl+Z undoes it.'); }
            catch (e) { askState().error = e.message; paint(); }
        }
        function discardAsk(p) { p.state = 'discarded'; Promise.resolve(api.orgAssistantDiscard(p.id)).catch(() => {}); paint(); }
        function askBox() {
            const a = askState();
            const toggle = h('button', { type: 'button', class: 'ai-assist', 'aria-expanded': String(a.open), 'aria-label': 'Ask AI about this media pool', title: 'Ask AI', onclick: e => { e.stopPropagation(); toggleAsk(); } }, h('span', { 'aria-hidden': 'true', text: '✦ ' }), 'Ask AI');
            if (!a.open) return h('div', { class: 'ai-assist-wrap' }, toggle);
            const bubble = m => h('div', { class: 'ask-msg ' + m.role }, h('p', { text: m.text }),
                ...m.proposals.map(p => h('div', { class: 'ask-proposal' }, h('strong', { text: p.summary }),
                    h('p', { class: 'ask-diff' }, h('span', { text: 'Before: ' + p.before }), h('br'), h('span', { text: 'After: ' + p.after })),
                    p.links?.length ? h('p', { class: 'ask-links' }, ...p.links.map(url => h('a', { text: url.replace('https://', ''), title: url, onclick: () => api.openExternal(url) }))) : null,
                    p.thumb ? h('img', { class: 'ask-thumb', src: p.thumb, alt: 'Proposed album cover' }) : null,
                    p.sourceState ? h('small', { class: 'ask-source', text: p.sourceState + '. ' + (p.note || '') }) : null,
                    p.needsArtConfirm && !p.state ? h('label', { class: 'ask-confirm' }, h('input', { type: 'checkbox', checked: p.confirmed === true, onchange: e => { p.confirmed = e.target.checked; paint(); } }), " This picture is the album's cover") : null,
                    p.state ? h('small', { text: p.state === 'applied' ? 'Applied.' : 'Discarded.' })
                        : h('div', { class: 'ask-actions' }, button('Apply', () => applyAsk(p), 'primary', p.needsArtConfirm && p.confirmed !== true ? { disabled: true } : {}), button('Discard', () => discardAsk(p), 'quiet')))));
            const input = h('textarea', { class: 'ask-input', rows: '2', maxlength: '8000', 'aria-label': 'Message to Ask AI', placeholder: 'Ask about the selected files or groups…', value: a.text,
                oninput: e => { a.text = e.target.value; }, onkeydown: e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendAsk(); } } });
            input.value = a.text;
            return h('div', { class: 'ai-assist-wrap ask-panel', onclick: e => e.stopPropagation() }, toggle,
                h('p', { class: 'ask-intro', text: 'Select files or groups in this pool, then describe what to tidy. Ask AI can rename groups or files, add or remove tags, and ungroup. It sees only your selection, proposes changes you review here, and nothing changes until you press Apply. Ctrl+Z undoes an applied change.' }),
                division === 'music' ? h('label', { class: 'ask-research' }, h('input', { type: 'checkbox', checked: a.research, onchange: e => { a.research = e.target.checked; paint(); } }), ' Online album research',
                    h('small', { text: ' Off by default and only for this conversation. When on, album and artist text goes to MusicBrainz and linked Cover Art Archive pictures are fetched; local paths and audio are never uploaded.' })) : null,
                !a.available ? h('p', { class: 'ask-note', role: 'status', text: a.reason || 'Ask AI is not available.' }) : null,
                h('div', { class: 'ask-log', role: 'log', 'aria-live': 'polite' }, ...a.items.map(bubble)),
                a.error ? h('p', { class: 'validation', role: 'alert', text: a.error }) : null,
                h('small', { text: selection.size ? selection.size + ' selected' : 'Nothing selected: select items to ask about them.' }),
                input, h('div', { class: 'ask-actions' }, h('button', { type: 'button', class: 'primary', text: a.busy ? 'Asking…' : 'Send', disabled: !a.available || a.busy, onclick: sendAsk })));
        }
        function paint() {
            paint.focus = null;
            const name = NAMES[division] || '';
            const last = divisions.indexOf(division) === divisions.length - 1;
            const next = context.next?.(division);
            const header = [h('div', { class: 'eyebrow', text: (context.eyebrow || 'Organisation complete') + ' · Review' }),
                h('h1', { text: 'Review your ' + lower(name) }), h('p', { class: 'intro', text: 'Drag files into groups. Ungrouped files can stay ungrouped. Changes save as you make them.' })];
            const toolbar = h('div', { class: 'review-navigation' }, tabs(), h('div', { class: 'review-toolbar' },
                selection.size ? h('span', { class: 'selection-tools' }, h('small', { text: selection.size + ' selected' }), button('Clear', () => { selection.clear(); paint(); }, 'quiet clear-selection')) : null,
                h('details', { class: 'create-menu' }, h('summary', { 'aria-label': 'Create group or franchise' }, h('span', { 'aria-hidden': 'true', text: '＋ ' }), 'Create'),
                    h('div', { class: 'create-options' }, button(division === 'music' ? 'Album' : 'Group', () => createGroup('set'), 'quiet'), button('Franchise', () => createGroup('umbrella'), 'quiet')))));
            const status = h('div', { class: 'review-status' },
                error ? h('p', { class: 'validation', role: 'alert', text: error }) : null,
                stale ? button('Refresh', () => reload('Refreshed from the library.'), 'quiet') : null,
                h('p', { class: 'edit-status', role: 'status', text: notice || (busy ? 'Saving…' : '') }));
            let body;
            if (!view) body = [h('p', { class: 'empty', text: error ? '' : 'Loading…' })];
            else {
                const franchises = view.groups.filter(g => g.role === 'umbrella');
                const loose = view.groups.filter(g => g.role === 'set' && !g.parentId);
                body = [tagBox(), h('div', { class: 'review-workspace ' + division },
                    h('div', { class: 'group-workspace', ...dropZone('root') }, ...franchises.map(franchise), columns(loose),
                        !view.groups.length ? h('p', { class: 'empty', text: 'No groups yet. Create one, or drag files together.' }) : null),
                    h('section', { class: 'ungrouped-zone', tabindex: '0', 'aria-label': 'Ungrouped files', onkeydown: e => rowKeys(e, null, 'ungrouped'), ...dropZone('ungrouped') },
                        h('h3', {}, 'Ungrouped ', h('span', { text: String(view.ungrouped) })),
                        h('label', { class: 'ungrouped-search' }, h('span', { class: 'sr-only', text: 'Search ungrouped ' + lower(name) }),
                            h('input', { type: 'search', placeholder: 'Search ungrouped…', value: search, oninput: e => searchUngrouped(e.target.value) })),
                        h('div', { class: 'ungrouped-list', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': 'Ungrouped ' + lower(name) },
                            ...(ungrouped.items.length ? ungrouped.items.map(item => fileRow({ key: item.key, name: item.name || item.title, tags: (item.tags || []).map(t => t.name || t) }))
                                : [h('p', { class: 'empty', text: search ? 'No matching files.' : 'No ungrouped files.' })]),
                            ungrouped.hasMore ? button(`Show more (${ungrouped.matching - ungrouped.items.length} left)`, moreUngrouped, 'quiet') : null))),
                division === 'music' && exceptions ? h('section', { class: 'review-detail' }, h('div', { class: 'review-detail-head' }, h('h3', { text: 'Album evidence and exceptions' }),
                    button(detail ? 'Hide evidence' : 'Check album evidence…', () => { detail = !detail; paint(); if (detail) exceptions({ body: detailBody, done: () => reload('Album decisions saved. Ctrl+Z undoes them.') }); }, 'quiet')),
                detail ? detailBody : h('p', { class: 'list-note', text: 'Compare catalogue candidates, editions and artwork, then accept or reject each one. Nothing is accepted automatically.' })) : null];
            }
            const bottom = h('div', { class: 'review-bottom' }, h('div', {}, status,
                h('details', { class: 'keyboard-help' }, h('summary', { text: 'Keyboard controls' }),
                    h('p', { text: 'Ctrl/Cmd-click toggles selection. Click elsewhere, press Escape or Clear to deselect. Delete ungroups the selection; Ctrl/Cmd+Z undoes the latest change. Click a name to rename. Press Space to pick up a file or group, Tab to a destination, then Enter to place it; Escape cancels. On an album, Shift+F10 opens album options.' }))),
                askBox());
            const footer = h('footer', { class: 'footer' }, h('div', {}, context.finish ? button('Finish', () => context.finish(), 'quiet') : null), h('div', { class: 'actions' },
                !last ? button('Review ' + NAMES[divisions[divisions.indexOf(division) + 1]], () => show(divisions[divisions.indexOf(division) + 1]), 'primary')
                    : next ? button(next.label, next.run, 'primary') : context.finish ? button('Finish setup', () => context.finish(), 'primary') : null));
            element.replaceChildren(h('div', { class: 'review-page', onclick: () => { if (selection.size || menu) { selection.clear(); menu = null; paint(); } } }, ...header, toolbar, ...body, bottom, footer));
            if (paint.focus) { paint.focus.focus?.({ preventScroll: true }); focusKey = null; }
            const ask = asks.get(division);
            if (ask?.refocus) { ask.refocus = false; element.querySelector?.('.ask-input')?.focus?.({ preventScroll: true }); }
        }
        const detailBody = h('div', { class: 'review-detail-body' });
        return { element, open, show, keydown, drop, albumMenu, reload, division: () => division, divisions: () => divisions.slice() };
    }
    // Small modal dialogs for the review, styled like the Library group editor. Each resolves once.
    create.dialogs = function dialogs({ h, document }) {
        const FIELDS = { group: [['name', 'Group name']], album: [['album', 'Album'], ['artist', 'Artist'], ['year', 'Year'], ['genre', 'Genre']],
            franchise: [['name', 'Franchise name']], tag: [['name', 'Tag name']], file: [['name', 'Display name'], ['tags', 'Tags, separated by commas']] };
        const TITLES = { group: 'New group', album: 'Album details', franchise: 'New franchise', tag: 'Add a tag', file: 'Edit file' };
        function show(title, body, submit, danger, read) {
            return new Promise(resolve => {
                let result = null;
                const dlg = h('dialog', { class: 'settings tags-dlg group-editor review-dialog', 'aria-label': title });
                dlg.append(h('form', { method: 'dialog', onsubmit: e => { e.preventDefault(); result = read(); if (result !== undefined) dlg.close(); } },
                    h('header', {}, h('h2', { text: title })), ...body,
                    h('footer', {}, h('button', { class: 'btn', type: 'button', onclick: () => { result = null; dlg.close(); } }, 'Cancel'), h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), type: 'submit' }, submit))));
                const opener = document.activeElement;
                dlg.addEventListener('close', () => { dlg.remove(); opener?.focus?.({ preventScroll: true }); resolve(result); }, { once: true });
                document.body.append(dlg); dlg.showModal();
                (dlg.querySelector('input') || dlg.querySelector('button[type="submit"]')).focus();
            });
        }
        return {
            confirm: (text, action) => show(action === 'merge' ? 'Merge groups?' : action === 'dissolve' ? 'Ungroup?' : 'Confirm change', [h('p', { text })],
                action === 'merge' ? 'Merge' : action === 'dissolve' ? 'Ungroup' : 'Confirm', action === 'dissolve', () => true).then(Boolean),
            prompt: (kind, values) => {
                const inputs = FIELDS[kind].map(([key, label]) => [key, h('input', { 'aria-label': label, placeholder: label, autocomplete: 'off', maxlength: key === 'year' ? '4' : '100', value: values[key] ?? '' })]);
                inputs.forEach(([key, input]) => { input.value = values[key] ?? ''; });
                const error = h('p', { class: 'muted small', role: 'alert' });
                return show(TITLES[kind], [error, ...inputs.map(([, input]) => h('label', { class: 'row' }, input)), h('p', { class: 'muted small', text: 'Nothing changes on disk.' })], 'Save', false, () => {
                    const out = Object.fromEntries(inputs.map(([key, input]) => [key, input.value.trim()]));
                    if (kind === 'album' && out.year && !/^\d{4}$/.test(out.year)) { error.textContent = 'Use a four-digit year, or leave it empty.'; return undefined; }
                    return out;
                });
            },
        };
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = create;
    else root.LibraryReviewUI = create;
})(typeof window !== 'undefined' ? window : globalThis);
