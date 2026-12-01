const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Sel = require('../plugin/core/selection');
const Shortcuts = require('../plugin/core/shortcuts');

function fixture() {
    const elements = new Map(), listeners = {}, calls = [];
    const document = { activeElement: null, addEventListener: (name, fn) => { listeners[name] = fn; },
        querySelectorAll: () => [], querySelector: () => null };
    class Element {
        constructor(tag, attrs = {}, children = []) {
            Object.assign(this, attrs); this.tag = tag; this.attrs = attrs; this.children = children.flat().filter(Boolean);
            this.textContent = attrs.text || ''; this.value = attrs.value || ''; this.listeners = {};
            this.classList = { toggle() {}, add() {}, remove() {}, contains: () => false };
            this.style = this.style || {};
        }
        append(...children) { this.children.push(...children.filter(Boolean)); }
        replaceChildren(...children) { this.children = children.filter(Boolean); }
        setAttribute(key, value) { this.attrs[key] = value; }
        addEventListener(name, fn) { this.listeners[name] = fn; }
        focus() { document.activeElement = this; }
        matches() { return false; }
        closest() { return null; }
        querySelectorAll() { return []; }
        getBoundingClientRect() { return { top: 0 }; }
        showModal() { this.open = true; }
        close() { this.open = false; this.listeners.close?.(); }
        remove() { this.removed = true; }
        querySelector(selector) { return walk(this).find(e => selector.includes('submit') ? e.type === 'submit' : e.tag === 'button'); }
    }
    const walk = root => [root, ...root.children.filter(c => c instanceof Element).flatMap(walk)];
    const $ = selector => {
        if (!elements.has(selector)) elements.set(selector, new Element('div'));
        return elements.get(selector);
    };
    document.body = new Element('body'); document.body.dataset = {};
    // The drawn card or row behind a key, as toggleEditItem looks it up.
    document.querySelector = selector => {
        const found = /data-key="([^"]+)"/.exec(selector);
        return found ? Object.assign(new Element('div'), { dataset: { key: found[1] } }) : null;
    };
    const files = ['a', 'b'].map(key => ({ key, title: key, source: 'folders', kind: 'audio', category: 'music' }));
    const group = { key: 'g', title: 'Album', source: 'folders', playlist: { folder: 'album' }, group: { stable: true, id: 'g', role: 'set', division: 'music' } };
    const second = { ...group, key: 'g2', title: 'Second album', group: { ...group.group, id: 'g2' } };
    let revision = 1, stale = false;
    const api = { groupEditChoices: async () => ({ revision, canUndo: true, canRedo: true, sections: [], groups: [group, second].map(i => ({ id: i.key, name: i.title, role: i.group.role, division: 'music', parentId: null })) }),
        editGroups: async edit => { calls.push(edit); if (stale) { stale = false; revision++; throw new Error('Stale organization revision. Refresh and try again.'); } },
        undoOrganization: async () => calls.push('undo'), redoOrganization: async () => calls.push('redo'), previewGroupEdit: async () => ({ confirmation: 'ok' }), ungroup: async key => calls.push({ ungroup: key }),
        saveSettings: async patch => { Object.assign(context.state.settings, patch); calls.push({ save: patch }); } };
    const basket = { sel: Sel.empty(), items: new Map() };
    const context = { $, document, api, Sel, Shortcuts, basket, state: { site: 'folders', kind: 'music', settings: {}, items: [...files, group, second] },
        h: (tag, attrs, ...children) => new Element(tag, attrs, children), icon: () => null,
        itemByKey: key => [...files, group, second].find(i => i.key === key), basketItems: () => [...basket.items.values()],
        setBasket: sel => { basket.sel = sel; basket.items = new Map(sel.keys.map(k => [k, files.find(i => i.key === k)])); },
        clearBasket: () => { basket.sel = Sel.empty(); basket.items.clear(); },
        toast: (...args) => calls.push(args), listView: null, listStack: [], refreshEditActions() {}, clearOrganizationChanges() {},
        runSearch: async () => calls.push('search'), reopenAlbum: async () => calls.push('reopen'),
        leavePlaylistView() {}, paintLibView() {}, organizeFolders() {}, orgDivision: item => item.category, CSS: { escape: key => key },
        thumbObserver: { observe() {}, unobserve() {} }, waveObserver: { unobserve() {} }, stopHover() {},
        cardTitle: i => i.title, titleBarBottom: () => 0, editDone: label => calls.push([label]),
        editSteps: async (steps, options) => { calls.push({ steps: JSON.parse(JSON.stringify(steps)), label: options.label }); return { created: [] }; },
        showMenu: (e, ...children) => { context.menu = children.flat().filter(Boolean); }, closeCardMenu() {}, cap: s => s[0].toUpperCase() + s.slice(1), KIND_LABEL: {} };
    const source = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    Object.assign(context.api, { draftOpen: async () => ({ changes: 0, undo: '', redo: '' }), draftState: async () => ({ changes: 0, dirty: false, undo: '', redo: '', touched: { ids: [], divisions: [] } }),
        draftSave: async () => ({ changes: 0, removed: 0 }), draftDiscard: async () => {} });
    Object.assign(context, { savePrefs() {}, syncControls() {}, beginSearchSession() {}, albumPanel: {}, franchiseOpen: new Set(), ungroupedByKey: new Map(), setTimeout, clearTimeout,
        window: { StockEditActions: require('../plugin/core/editactions'), addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) } });
    vm.createContext(context);
    vm.runInContext(source.slice(source.indexOf('    // ---------- picked group cards'), source.indexOf('    // Seeks the card')), context);
    const sandbox = { window: { StockEditActions: require('../plugin/core/editactions') }, document, IntersectionObserver: class { observe() {} unobserve() {} } }; // the real lazy strip is checked by tools/check-edit-dialogs.cjs
    vm.runInNewContext(fs.readFileSync(require.resolve('../plugin/js/editdialogs.js'), 'utf8'), sandbox);
    context.editDialogs = sandbox.window.StockEditDialogs({ api, h: context.h, icon: () => null, toast: context.toast, fileUrl: x => x, state: context.state,
        frameEditor: () => ({ el: context.h('div'), load: async () => {}, draw() {}, reset() {}, changed: () => false, toDataURL: () => '' }),
        apply: edit => context.applyGroupEdit(edit), refresh: async () => {}, done: () => {}, placeOf: () => '' });
    const run = code => vm.runInContext(code, context);
    const dialog = () => document.body.children.filter(e => e.tag === 'dialog' && !e.removed).at(-1);
    const steps = () => calls.filter(c => c.steps).flatMap(c => c.steps);
    return { $, context, calls, files, group, second, run, steps, dialog, walk, document, listeners, stale: () => { stale = true; } };
}

test('ordinary organization actions create, rename and undo without destination dropdowns', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.calls.length = 0; // entering reloads the grid
    f.run("toggleEditItem('a'); toggleEditItem('b')");
    await f.run("runEditAction('edit.newGroup')");
    assert.deepEqual(f.steps()[0].edit.keys, ['a', 'b']);
    assert.equal(f.steps()[0].edit.action, 'create');
    f.run("clearEditSelection(); toggleEditItem('g')");
    await f.run("openGroupEditor(manualSelection(), 'rename')");
    const dlg = f.dialog();
    f.walk(dlg).find(e => e.attrs['aria-label'] === 'Group name').value = 'Renamed';
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    assert.equal(f.calls.find(c => c.action === 'rename').label, 'Renamed');
    await f.run('undoGroupEdit()');
    assert.ok(f.calls.includes('undo'));
});

test('mixed selection is explained, division navigation clears selections, Escape exits mode', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run("toggleEditItem('a'); toggleEditItem('g')");
    assert.deepEqual([f.context.basket.sel.keys.length, f.run('groupSel.size')], [0, 1], 'one kind is picked at a time');
    f.run("clearEditSelection(); toggleEditItem('a')");
    f.context.state.kind = 'video';
    f.run('syncEditScope()');
    assert.equal(f.context.basket.sel.keys.length, 0);
    f.listeners.keydown({ key: 'Escape', preventDefault() {} });
    await tick();
    assert.equal(f.run('editMode'), false);
});

test('stale edit retains label, refreshes revision and requires another submit; opened group survives', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run("toggleEditItem('g')");
    await f.run("openGroupEditor(manualSelection(), 'rename')");
    const dlg = f.dialog(), input = f.walk(dlg).find(e => e.attrs['aria-label'] === 'Group name');
    input.value = 'Keep this';
    const form = f.walk(dlg).find(e => e.tag === 'form');
    f.stale();
    await form.onsubmit({ preventDefault() {} });
    assert.equal(input.value, 'Keep this');
    assert.equal(f.calls.filter(c => c.action === 'rename').length, 1);
    f.context.listView = { item: f.group, saved: {} };
    await form.onsubmit({ preventDefault() {} });
    assert.equal(f.calls.filter(c => c.action === 'rename').at(-1).expectedRevision, 2);
    assert.ok(f.calls.includes('reopen'));
    assert.equal(f.context.listView.item.key, 'g');
    assert.equal(f.context.listView.saved.organizationDirty, true);
    assert.equal(f.run('groupSel.has("g")'), true, 'valid selection survives refresh');
});

test('selected groups explicitly combine into the kept one, and Cancel restores focus', async () => {
    const f = fixture();
    f.context.api.openPlaylist = async () => ({ items: [] });
    await f.run('setEditMode(true)');
    f.calls.length = 0; // entering reloads the grid
    f.run("toggleEditItem('g'); toggleEditItem('g2')");
    const opener = f.context.h('button'); opener.focus();
    await f.run("runEditAction('edit.merge')");
    let dlg = f.dialog();
    f.walk(dlg).find(e => e.children.includes('Cancel')).onclick();
    assert.equal(f.document.activeElement, opener);
    assert.equal(f.calls.length, 0);
    await f.run("runEditAction('edit.merge')"); dlg = f.dialog();
    f.walk(dlg).find(e => e.attrs['aria-label'] === 'Name').value = 'Both';
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    assert.equal(f.calls[0].action, 'disc');
    assert.equal(f.calls[0].label, 'Both');
});

test('stale section name survives refreshing destinations without an automatic retry', async () => {
    const f = fixture();
    f.context.listView = { item: { ...f.group, group: { ...f.group.group, revision: 1 } }, saved: {}, sections: [] };
    let attempts = 0;
    f.context.api.editSections = async edit => { f.calls.push(edit); if (!attempts++) throw new Error('Stale organization revision'); };
    f.context.api.openPlaylist = async () => ({ group: { ...f.group, group: { ...f.group.group, revision: 2 } }, sections: [{ id: 's', label: 'New destination' }] });
    f.run("openSectionDialog('create')");
    const dlg = f.dialog(), name = f.walk(dlg).find(e => e.attrs['aria-label'] === 'Section name');
    name.value = 'Kept section';
    const form = f.walk(dlg).find(e => e.tag === 'form');
    await form.onsubmit({ preventDefault() {} });
    assert.equal(name.value, 'Kept section');
    assert.equal(attempts, 1);
    await form.onsubmit({ preventDefault() {} });
    assert.equal(f.calls.filter(c => c.action === 'create').at(-1).expectedRevision, 2);
});

test('Delete on files in a group sends them to Ungrouped, with no targetId; tray files are left alone', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run("toggleEditItem('a'); toggleEditItem('b')");
    await f.run("runEditAction('edit.remove')");
    assert.deepEqual(f.steps(), []);
    for (const file of f.files) file.inlineOf = 'g';
    await f.run("runEditAction('edit.remove')");
    assert.deepEqual(f.steps(), [{ edit: { action: 'remove', keys: ['a', 'b'] } }]);
});



test('Ungrouped loads the whole list, restarts on a revision change and ignores late results', async () => {
    const f = fixture();
    const queries = [];
    let revision = 1, hold = false, pending, bump = false;
    f.context.api.organizationUngrouped = async opts => {
        queries.push(opts);
        if (hold) { hold = false; return new Promise(resolve => { pending = resolve; }); }
        if (bump && opts.offset) { bump = false; revision++; }
        const restart = opts.expectedRevision !== undefined && opts.expectedRevision !== revision;
        const offset = restart ? 0 : opts.offset;
        const rows = Array.from({ length: 450 }, (_, n) => ({ key: 'loose-' + n, title: 'Track ' + n, source: 'folders', category: opts.division }));
        return { revision, restart, matching: 450, total: 450, items: rows.slice(offset, offset + opts.limit), hasMore: offset + opts.limit < 450 };
    };
    const whole = () => assert.deepEqual([f.run('ungroupedItems.length'), f.run('new Set(ungroupedItems.map(i => i.key)).size'), f.run('ungroupedByKey.size')], [450, 450, 450]);
    await f.run('setEditMode(true)');
    await f.run('loadUngrouped()');
    whole();
    assert.equal(queries.at(-1).limit, 200);
    bump = true;
    await f.run('loadUngrouped()');
    whole();
    hold = true;
    const late = f.run('loadUngrouped()');
    await tick();
    await f.run('loadUngrouped()');
    pending({ revision, matching: 0, total: 0, items: [], hasMore: false });
    await late;
    whole();
    for (const [kind, division] of [['audio', 'sfx'], ['music', 'music'], ['video', 'video'], ['image', 'image'], ['texture', 'texture'], ['gif', 'gif']]) {
        f.context.state.kind = kind;
        await f.run('loadUngrouped()');
        assert.equal(queries.at(-1).division, division);
    }
});

test('edit mode starts off and Ctrl+Shift+E toggles it, except while typing, repeating or with a dialog open', async () => {
    const f = fixture();
    assert.equal(f.run('editMode'), false);
    // Entering opens a draft and leaving asks for its state, so both answer a tick later.
    const press = async (extra = {}) => { f.listeners.keydown({ key: 'E', ctrlKey: true, shiftKey: true, target: { tagName: 'DIV' }, preventDefault() {}, ...extra }); await tick(); };
    await press({ target: { tagName: 'INPUT' } }); await press({ repeat: true });
    assert.equal(f.run('editMode'), false);
    await press();
    assert.equal(f.run('editMode'), true);
    await press();
    assert.equal(f.run('editMode'), false);
    f.context.state.settings = { shortcuts: { 'organization.edit': 'Ctrl+Shift+G' } };
    await press();
    assert.equal(f.run('editMode'), false);
    await press({ key: 'G' });
    assert.equal(f.run('editMode'), true);
});

test('the permanent Edit groups button is gone', () => {
    assert.ok(!fs.readFileSync(require.resolve('../plugin/index.html'), 'utf8').includes('organizationToggle'));
    assert.ok(!fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8').includes('organizationToggle'));
});

const key = (f, k, extra = {}) => { const e = { key: k, preventDefault() { e.prevented = true; }, target: { tagName: 'BODY' }, ...extra }; f.listeners.keydown(e); return e; };

test('leaving with changes asks, and Done saves the draft once', async () => {
    const f = fixture(), asked = [];
    await f.run('setEditMode(true)');
    f.context.api.draftState = async () => ({ changes: 2, dirty: true, undo: '', redo: '', touched: { ids: [], divisions: [] } });
    f.context.api.draftSave = async () => { f.calls.push('save'); return { changes: 2, removed: 1 }; };
    f.context.editDialogs = { openLeaveDialog: options => asked.push(options) };
    Object.assign(f.context, { plural: (n, word) => `${n} ${word}s` });
    key(f, 'Escape'); await tick();
    assert.equal(asked[0].changes, 2);
    assert.equal(f.run('editMode'), true, 'nothing leaves until answered');
    await asked[0].onSave();
    assert.equal(f.calls.filter(c => c === 'save').length, 1);
    assert.ok(f.calls.some(c => c[0] === 'Saved 2 changes · removed 1 empty dividers'));
    assert.equal(f.run('editMode'), false);
});

test('chunk 217: L no longer cycles an edit view and still reaches playback', async () => {
    const f = fixture();
    const press = () => f.listeners.keydown({ key: 'l', preventDefault() {}, target: { tagName: 'BODY' } });
    press();
    assert.equal(f.calls.filter(c => c.save).length, 0, 'not editing: L is left alone');
    assert.equal(Shortcuts.actionFor({ key: 'l' }, {}, ['player.fwd']), 'player.fwd');
    await f.run('setEditMode(true)');
    const e = key(f, 'l');
    assert.equal(e.prevented, undefined);
    assert.equal(f.calls.filter(c => c.save).length, 0);
});

test('chunk 209: Delete ungroups a group and dissolves a franchise', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run("toggleEditItem('g')");
    key(f, 'Delete'); await tick();
    assert.deepEqual(f.steps(), [{ edit: { action: 'ungroup', keys: ['g'] } }]);
    f.group.group.role = 'umbrella';
    f.run("clearEditSelection(); toggleEditItem('g')");
    key(f, 'Delete'); await tick();
    assert.match(f.calls.filter(c => c.steps).at(-1).label, /^Dissolved/);
    assert.equal(f.document.body.children.filter(e => e.tag === 'dialog' && !e.removed).length, 0);
});

function panelStubs(f) {
    Object.assign(f.context, { countText: () => '', fetchAllAhead() {}, plural: (n, w) => n + ' ' + w, groupWord: () => 'album', listUnit: () => 'track',
        listNodes: () => ({ nodes: [], tracks: false, soundGrid: false }),
        LV: { insertMembers: items => items, removeMembers: items => items } });
    f.context.api.openPlaylist = async () => ({ items: [] });
}

test('chunk 209: one open group panel at a time; no selection bar', async () => {
    const f = fixture(); panelStubs(f);
    await f.run('setEditMode(true)');
    await f.run("openEditPanel('g', { parentElement: null })");
    const a = f.run('editOpen.panel');
    await f.run("openEditPanel('g2', { parentElement: null })");
    assert.equal(a.removed, true, 'the first panel is gone');
    assert.equal(f.run('editOpen.key'), 'g2');
    f.run("toggleEditItem('g')");
    assert.equal(f.$('#editBar').hidden, true);
});

test('chunk 264: in edit mode a click selects a group card and never opens it', async () => {
    const f = fixture(), opened = [];
    Object.assign(f.context, { toggleInline: k => opened.push(k), openPlaylistView: k => opened.push('view:' + k), inlineActive: () => true });
    await f.run('setEditMode(true)');
    const click = mods => f.run(`playlistCardClick(${mods}, itemByKey('g'), document.querySelector('[data-key="g"]'))`);
    click('{ ctrlKey: true }');
    assert.equal(f.run('groupSel.has("g")'), true);
    click('{}');
    assert.equal(f.run('groupSel.size'), 1);
    assert.deepEqual(opened, []);
});

test('chunk 209: hover previews are not blocked in edit mode, panel thumbnails are normal cards', () => {
    const app = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const start = app.indexOf('function startHover(');
    assert.ok(start > 0);
    assert.doesNotMatch(app.slice(start, start + app.slice(start).search(/\r?\n    \}\r?\n/)), /editMode/);
    assert.match(app, /card\.addEventListener\('mouseenter', \(\) => \{ startHover\(card, item\)/);
    const panel = app.slice(app.indexOf('async function openEditPanel('), app.indexOf('function closeEditPanel('));
    assert.match(panel, /listNodes\(item, \{ \.\.\.r, items: members \}, \{ editable: false, tiles: true \}\)/);
});

const tick = () => new Promise(r => setImmediate(r));

test('chunk 210: colour, hide, top and redo keys', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run("toggleEditItem('g')");
    key(f, '3'); await tick();
    assert.deepEqual(f.steps(), [], 'chunk 217: colour is for franchises only');
    key(f, 'p'); await tick();
    assert.match(f.calls.at(-1)[0], /ordered by name/);
    f.group.group.role = f.second.group.role = 'umbrella';
    key(f, '3'); await tick();
    assert.deepEqual(f.steps().at(-1), { edit: { action: 'details', keys: ['g'], color: 3 } });
    key(f, 'h'); await tick();
    assert.equal(f.steps().at(-1).edit.hidden, true);
    f.run("clearEditSelection(); toggleEditItem('g2')");
    key(f, 'p'); await tick();
    assert.deepEqual(f.steps().at(-1), { edit: { action: 'reorder', division: 'music', parentId: null, order: ['g2'] } });
    key(f, 'z', { ctrlKey: true, shiftKey: true }); await tick();
    assert.ok(f.calls.includes('redo'));
});

test('chunk 210: hidden groups are left out of browsing and kept while editing', async () => {
    const f = fixture();
    const list = [{ key: 'x', group: { hidden: true } }, { key: 'y', group: {} }, { key: 'z' }];
    assert.deepEqual(Array.from(f.run('browseVisible')(list), i => i.key), ['y', 'z']);
    await f.run('setEditMode(true)');
    assert.equal(f.run('browseVisible')(list).length, 3);
    const app = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    assert.match(app, /if \(item\.group\?\.hidden && editMode\) \{ card\.dataset\.hidden = 'true'/);
    assert.match(app, /const mixed = StockSiteSplit\.mixLists\([\s\S]*?const all = [^\n]*browseVisible\(mixed\.items\)/);
});

test('chunk 210: edit menu lists the group actions and 7 colour buttons for a franchise', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    const shown = () => f.walk(f.$('#cardMenu'));
    const labels = () => shown().filter(e => e.attrs.role === 'menuitem').map(e => e.children[0].children[0].attrs.text);
    const dots = () => shown().filter(e => /^swatch( |$)/.test(e.attrs.class || ''));
    const open = async () => { f.run("editMenu({ preventDefault() {}, stopPropagation() {} }, itemByKey('g'))"); await tick(); };
    await open();
    assert.ok(labels().includes('Ungroup') && labels().includes('Rename'), labels().join(', '));
    assert.equal(dots().length, 0, 'chunk 217: no colour dots on an album');
    f.group.group.role = 'umbrella';
    f.run('clearEditSelection()');
    await open();
    assert.equal(dots().length, 7);
    assert.ok(labels().includes('Dissolve'), labels().join(', '));
});

test('chunk 266: Combine sends nothing until pressed, then one combine with the name', async () => {
    const f = fixture();
    f.context.api.openPlaylist = async () => ({ items: [] });
    await f.context.editDialogs.openCombineDialog([f.group, f.context.itemByKey('g2')]);
    const dlg = f.dialog();
    assert.equal(f.calls.filter(c => c.action).length, 0);
    const name = f.walk(dlg).find(e => e.attrs['aria-label'] === 'Name');
    name.value = 'Both albums';
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    const merges = f.calls.filter(c => c.action === 'disc');
    assert.equal(merges.length, 1);
    assert.deepEqual([merges[0].label, Array.from(merges[0].keys), merges[0].targetId], ['Both albums', ['g2'], 'g']);
});

test('chunk 210: Details needs a name and sends one details edit', async () => {
    const f = fixture();
    f.context.api.openPlaylist = async () => ({ items: [] });
    await f.context.editDialogs.openDetailsDialog(f.group);
    const dlg = f.dialog();
    const name = f.walk(dlg).find(e => e.attrs['aria-label'] === 'Name');
    const save = f.walk(dlg).find(e => e.type === 'submit');
    name.value = ''; name.listeners.input();
    assert.equal(save.disabled, true);
    name.value = 'Renamed'; name.listeners.input();
    assert.equal(save.disabled, false);
    // Only franchises have a colour (chunk 217), so an album's Details has no colour dots.
    assert.equal(f.walk(dlg).some(e => e.attrs['aria-label'] === 'Orange'), false);
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    const edits = f.calls.filter(c => c.action === 'details');
    assert.equal(edits.length, 1);
    assert.deepEqual([edits[0].label, Object.keys(edits[0]).includes('color'), Object.keys(edits[0]).includes('hidden')], ['Renamed', false, false]);
});

test('with nothing picked, a key takes the focused franchise head', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.group.group.role = 'umbrella';
    const head = Object.assign(f.context.h('div'), { dataset: { key: 'g' } });
    head.closest = () => head;
    f.document.activeElement = head;
    await f.run("runEditAction('edit.hide')");
    assert.deepEqual(f.steps(), [{ edit: { action: 'details', keys: ['g'], hidden: true } }]);
});
