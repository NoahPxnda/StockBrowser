// The Just added column and the album page (chunk 256): corrections to the last drop. Every change sends the
// whole set of overrides, the main process plans the drop again, and one Undo still takes all of it back.
window.StockJustAdded = function createJustAdded({ api, $, h, icon, state, coverEl, findAlbum, applied, undo, show, editAlbum }) {
    const SECTIONS = { video: ['Episodes', 'OVA & Movies', 'Openings & endings', 'Clips'], music: ['Series', 'Games', 'Movies'] };
    const PART_NAME = { video: 'Video', music: 'Music', sfx: 'Sound', image: 'Image' };
    const NEW = '\u0000new';
    const story = row => row.role === 'season' || row.role === 'album';
    const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    const clock = s => { s = Math.round(s || 0); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };

    // drop: { id, view, overrides (wanted), good (last accepted), from, franchises }; page: the row id the album page shows.
    let drop = null, page = null, pageAt = '', naming = null, painting = false, chain = Promise.resolve(), sent = 0;

    function open(result, paths) {
        close();
        if (!result.outcome.groups.length || !result.view) return;
        const source = paths.length === 1 ? paths[0].split(/[\\/]/).filter(Boolean).pop() : `${paths.length} items`;
        const from = `${result.text.replace(/\.$/, '')} · from ${source}`;
        drop = { id: result.dropId, view: result.view, overrides: {}, good: {}, from, franchises: [] };
        paint();
        loadFranchises(drop);
    }
    async function loadFranchises(mine) {
        const choices = await api.groupEditChoices().catch(() => null);
        if (drop !== mine || !choices) return;
        mine.franchises = [...new Set(choices.groups.filter(g => g.role === 'umbrella' && ['video', 'music'].includes(g.division)).map(g => g.name))].sort((a, b) => a.localeCompare(b));
        paint();
    }
    function close() {
        drop = null; page = null; naming = null;
        paint();
    }
    function closePage() {
        if (!page) return;
        page = null; paint();
    }

    // One change to one row. Changes queue, so each plan includes the ones before it.
    function change(id, patch) {
        const mine = drop;
        if (!mine) return;
        mine.overrides = { ...mine.overrides, [id]: { ...mine.overrides[id], ...patch } };
        const wanted = mine.overrides, turn = ++sent;
        chain = chain.then(async () => {
            if (drop !== mine) return;
            try {
                const r = await api.reapplyDrop({ dropId: mine.id, overrides: wanted });
                if (drop !== mine) return;
                mine.view = r.view; mine.good = wanted;
                await applied(r);
                if (drop !== mine || turn !== sent) return;
                paint();
                loadFranchises(mine);
            } catch (err) {
                if (drop !== mine) return;
                if (/can no longer be changed/.test(err.message)) close();
                else { mine.overrides = mine.good; paint(); }
                applied(null, err);
            }
        });
    }

    // Native controls; data-f names each one so a repaint can give it the focus back.
    const text = (field, value, label, save, extra = {}) => h('input', { class: 'input', 'data-f': field, 'aria-label': label, autocomplete: 'off', value, ...extra,
        onchange: e => { if (!painting) save(e.target.value.trim()); }, onkeydown: e => { if (e.key === 'Enter') e.target.blur(); } });
    function select(field, label, options, value, save) {
        const el = h('select', { class: 'input', 'data-f': field, 'aria-label': label, onchange: e => save(e.target.value) }, ...options.map(([v, t]) => h('option', { value: v, text: t })));
        el.value = value;
        return el;
    }
    // scope: the column and the album page each have their own control for one row.
    function franchisePick(row, name, scope = '') {
        const field = `${scope}${row.id}|franchise`;
        if (naming === field) {
            const input = text(field, '', `New franchise for ${name}`, value => { naming = null; if (value) change(row.id, { franchise: value, section: null }); else paint(); }, { placeholder: 'New franchise name' });
            input.onblur = () => { if (!painting && naming === field && !input.value.trim()) { naming = null; paint(); } };
            return input;
        }
        const names = row.franchise && !drop.franchises.includes(row.franchise) ? [row.franchise, ...drop.franchises] : drop.franchises;
        return select(field, `Franchise of ${name}`, [['', 'No franchise'], ...names.map(n => [n, n === row.franchise && row.newFranchise ? `New: ${n}` : n]), [NEW, 'New franchise…']], row.franchise || '', value => {
            if (value !== NEW) return change(row.id, { franchise: value || null, section: null });
            naming = field; paint();
            document.querySelector(`[data-f="${CSS.escape(field)}"]`)?.focus();
        });
    }
    function sectionPick(row, name) {
        const word = row.division === 'music' ? 'Part' : 'Section';
        const list = SECTIONS[row.division].includes(row.section) || !row.section ? SECTIONS[row.division] : [row.section, ...SECTIONS[row.division]];
        return select(`${row.id}|section`, `${word} of ${name}`, [...(row.section ? [] : [['', `No ${word.toLowerCase()}`]]), ...list.map(s => [s, s])], row.section || '',
            value => { if (value) change(row.id, { section: value }); });
    }
    const roleOptions = row => {
        const into = row.roles.includes('into');
        const loose = row.base === 'video' ? 'Loose videos' : row.base === 'image' ? 'Loose images' : row.division === 'sfx' ? 'Loose sounds' : 'Loose tracks';
        const words = { season: 'Season / group', album: 'Album', sounds: 'Sound collection', images: 'Image set', loose, skip: 'Leave out', into: into ? `Into ${row.name}` : '' };
        const order = row.division === 'sfx' ? ['sounds', 'album', 'loose', 'skip'] : ['into', 'season', 'album', 'sounds', 'images', 'loose', 'skip'];
        return order.filter(r => row.roles.includes(r)).map(r => [r, words[r]]);
    };

    function rowEl(row) {
        if (row.duplicateOnly) return h('p', { class: 'ja-meta', text: `${row.folder}: all ${count(row.tracks.length, 'file')} already in the Library, skipped` });
        const card = row.id === '@card', grouped = !card && !['loose', 'skip'].includes(row.role);
        const role = select(`${row.id}|role`, `Add ${row.name} as`, roleOptions(row), row.role, value => change(row.id, card ? { role: value } : { role: value, section: null }));
        const meta = card ? count(row.count, 'file') : row.role === 'skip' ? 'Left out: nothing listed' : row.role === 'loose' ? `${count(row.count, 'file')}, ungrouped`
            : [count(row.count, row.division === 'video' ? 'video' : row.division === 'image' ? 'image' : row.division === 'sfx' ? 'sound' : 'track'), row.moved ? `${row.moved} moved in` : ''].filter(Boolean).join(' · ');
        return h('section', { class: 'ja-row', 'data-row': row.id },
            grouped ? text(`${row.id}|name`, row.name, `Name of ${row.name}`, value => { if (value && value !== row.name) change(row.id, { name: value }); }) : h('div', { class: 'ja-name', text: row.name }),
            role,
            grouped && story(row) ? franchisePick(row, row.name) : null,
            grouped && story(row) && row.franchise ? sectionPick(row, row.name) : null,
            h('div', { class: 'ja-foot' }, h('span', { class: 'ja-meta grow', text: meta }),
                grouped && row.role === 'album' && row.groupId ? h('button', { type: 'button', class: 'btn ghost sm', 'data-f': `${row.id}|edit`, onclick: () => { editAlbum(row); page = row.id; pageAt = at(); paint(); } }, 'Edit album') : null,
                row.role === 'skip' || card || !row.count ? null : h('button', { type: 'button', class: 'btn ghost sm', 'data-f': `${row.id}|show`, onclick: () => { closePage(); show(row); } }, 'Show')));
    }
    function ungroupedEl({ loose, ungrouped, guessed }) {
        if (!ungrouped && !guessed.length) return null;
        return h('section', { class: 'ja-row' }, h('div', { class: 'ja-name', text: 'Ungrouped' }),
            h('div', { class: 'ja-meta', text: Object.keys(PART_NAME).filter(k => loose[k]).map(k => `${PART_NAME[k]} ${loose[k]}`).join(' · ') }),
            ...guessed.map(g => h('div', { class: 'ja-foot' }, h('span', { class: 'grow trunc', text: g.title, title: g.title }),
                ...[['music', 'Music'], ['sfx', 'Sound']].map(([division, label]) => h('button', { type: 'button', class: 'btn sm toggle', 'data-f': `${g.id}|${division}`, 'aria-pressed': String(g.division === division),
                    'aria-label': `${g.title} is ${label}`, onclick: () => { if (g.division !== division) change(g.id, { division }); } }, label)))));
    }
    function notesEl({ notes }) {
        const lines = [notes.already + notes.duplicate ? `${notes.already + notes.duplicate} already in the Library, skipped` : '',
            notes.cover ? `${count(notes.cover, 'cover image')}, used as the cover` : '', notes.subtitle ? `${count(notes.subtitle, 'subtitle')}, kept with their videos` : '',
            notes.notMedia.length ? `not media: ${notes.notMedia.slice(0, 5).join(', ')}${notes.notMedia.length > 5 ? ` + ${notes.notMedia.length - 5} more` : ''}` : '',
            notes.leftOut ? `${notes.leftOut} left out by you` : ''].filter(Boolean);
        return lines.length ? h('section', { class: 'ja-row' }, h('div', { class: 'ja-name', text: 'Not added as cards' }), ...lines.map(l => h('div', { class: 'ja-meta', text: l }))) : null;
    }
    function columnEls() {
        const { view, from } = drop;
        return [
            h('div', { class: 'ja-head' }, h('div', { class: 'col grow' }, h('h2', { text: 'Just added' }), h('div', { class: 'ja-meta', text: from })),
                h('button', { type: 'button', class: 'ib', 'data-f': 'close', 'aria-label': 'Close Just added', title: 'Close (Esc)', onclick: close }, icon('close'))),
            h('div', { class: 'ja-body' }, h('p', { class: 'ja-meta', text: 'Already in the Library. Change anything here and it applies at once.' }),
                ...view.rows.map(rowEl), ungroupedEl(view), notesEl(view)),
            h('div', { class: 'ja-end' }, h('span', { class: 'ja-meta grow', text: 'Files stay where they are.' }),
                h('button', { type: 'button', class: 'btn sm', 'data-f': 'undo', title: 'Ctrl+Z', onclick: () => undo() }, 'Undo drop')),
        ];
    }

    function pageEls(row) {
        const kept = row.tracks.filter(t => t.kept), length = kept.reduce((s, t) => s + (t.duration || 0), 0);
        const off = () => row.tracks.filter(t => !t.kept && !t.duplicate).map(t => t.key);
        const field = (label, control) => h('label', { class: 'field' }, h('span', { class: 'lab', text: label }), control);
        return [
            h('button', { type: 'button', class: 'btn ghost sm ap-back', 'data-f': 'back', onclick: closePage }, '‹ Library'),
            h('div', { class: 'ap-head' }, coverEl(findAlbum(row.groupId) || { key: row.groupId || row.id, source: 'drop' }), h('div', { class: 'col grow' },
                h('div', { class: 'sp-crumb', text: ['Album', row.franchise || 'Albums', row.section].filter(Boolean).join(' · ') }),
                text('page|name', row.name, 'Album title', value => { if (value && value !== row.name) change(row.id, { name: value }); }, { class: 'input ap-title' }),
                text('page|artist', row.artist, 'Artist', value => { if (value !== row.artist) change(row.id, { artist: value }); }, { placeholder: 'Add artist' }),
                h('div', { class: 'sp-facts', text: [count(kept.length, 'track'), length ? clock(length) : ''].filter(Boolean).join(' · ') }))),
            h('div', { class: 'ap-form' }, field('Franchise', franchisePick(row, row.name, 'page:')), row.franchise ? field('Part', sectionPick(row, row.name)) : null,
                h('p', { class: 'ja-meta', text: `Stay in ${row.path}. Nothing is copied or renamed.` })),
            h('div', { class: 'disc', text: `Tracks · ${row.tracks.length}` }),
            h('ol', { class: 'ap-tracks' }, ...row.tracks.map((t, i) => h('li', { class: t.kept ? '' : 'out' },
                h('input', { type: 'checkbox', checked: t.kept, disabled: t.duplicate, 'data-f': `track|${t.key || i}`, 'aria-label': `Keep ${t.name}`,
                    onchange: e => change(row.id, { off: e.target.checked ? off().filter(k => k !== t.key) : [...off(), t.key] }) }),
                h('span', { class: 'ja-meta mono', text: String(i + 1) }),
                t.duplicate ? h('span', { class: 'trunc', text: t.name }) : text(`title|${t.key}`, t.name, `Name of track ${i + 1}`, value => {
                    if (value && value !== t.name) change(row.id, { titles: { ...drop.overrides[row.id]?.titles, [t.key]: value } });
                }, { disabled: !t.kept }),
                h('span', { class: 'ja-meta', text: t.duplicate ? 'twice in this drop' : t.from === null ? '' : t.kept ? `moved here from ${t.from || 'Ungrouped'}` : 'stays where it was' }),
                h('span', { class: 'ja-meta mono', text: t.duration ? clock(t.duration) : '' })))),
            h('p', { class: 'ja-meta', text: 'Saved. Changes apply as you make them; track names come from the file names, the files keep theirs.' }),
        ];
    }

    const at = () => `${state.site}|${state.kind}`;

    // Rebuilds both views, keeping the focus, a half-typed value and the scroll position.
    function fill(el, children) {
        const scroller = () => el.querySelector('.ja-body') || el;
        const top = scroller().scrollTop, active = el.contains(document.activeElement) ? document.activeElement : null;
        const typed = active?.tagName === 'INPUT' && active.type !== 'checkbox' && active.value !== active.defaultValue ? active.value : null;
        el.replaceChildren(...children.filter(Boolean));
        scroller().scrollTop = top;
        const next = active?.dataset.f && el.querySelector(`[data-f="${CSS.escape(active.dataset.f)}"]`);
        if (!next) return;
        if (typed !== null) next.value = typed;
        next.focus({ preventScroll: true });
    }
    function paint() {
        const column = $('#justAdded'), album = $('#albumPage');
        const row = drop?.view.rows.find(r => r.id === page);
        if (!row || row.role !== 'album' || !row.groupId || pageAt !== at()) page = null; // another tab or view closes it
        const here = ['folders', 'library'].includes(state.site);
        column.hidden = !drop || !here;
        album.hidden = !page || !here;
        $('#mainRow').classList.toggle('on-album-page', !album.hidden);
        painting = true; // removing a focused input fires its events
        try {
            fill(column, drop ? columnEls() : []);
            fill(album, page ? pageEls(row) : []);
        } finally { painting = false; }
    }

    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || !drop || e.defaultPrevented || (!page && $('#justAdded').offsetParent === null)) return;
        if (!$('#cardMenu').hidden || !$('#player').hidden || document.querySelector('dialog[open]') || ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
        e.preventDefault();
        if (page) closePage(); else close();
    });

    return { open, close, closePage, sync: paint };
};
