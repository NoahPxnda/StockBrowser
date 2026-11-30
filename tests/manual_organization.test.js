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
        }
        append(...children) { this.children.push(...children.filter(Boolean)); }
        replaceChildren(...children) { this.children = children.filter(Boolean); }
        setAttribute(key, value) { this.attrs[key] = value; }
        addEventListener(name, fn) { this.listeners[name] = fn; }
        focus() { document.activeElement = this; }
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
    const files = ['a', 'b'].map(key => ({ key, title: key, source: 'folders', kind: 'audio', category: 'music' }));
    const group = { key: 'g', title: 'Album', source: 'folders', playlist: { folder: 'album' }, group: { stable: true, id: 'g', role: 'set', division: 'music' } };
    const second = { ...group, key: 'g2', title: 'Second album', group: { ...group.group, id: 'g2' } };
    let revision = 1, stale = false;
    const api = { groupEditChoices: async () => ({ revision, canUndo: true, canRedo: true, groups: [group, second].map(i => ({ id: i.key, name: i.title, role: 'set', division: 'music' })) }),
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
        showMenu: (e, ...children) => { context.menu = children.flat().filter(Boolean); }, closeCardMenu() {}, cap: s => s[0].toUpperCase() + s.slice(1), KIND_LABEL: {} };
    const source = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    Object.assign(context.api, { draftOpen: async () => ({ changes: 0, undo: '', redo: '' }), draftState: async () => ({ changes: 0, dirty: false, undo: '', redo: '', touched: { ids: [], divisions: [] } }),
        draftSave: async () => ({ changes: 0, removed: 0 }), draftDiscard: async () => {} });
    Object.assign(context, { savePrefs() {}, syncControls() {}, beginSearchSession() {}, albumPanel: {}, franchiseOpen: new Set(), ungroupedByKey: new Map(), setTimeout, clearTimeout,
        window: { addEventListener() {}, matchMedia: () => ({ matches: false, addEventListener() {} }) } });
    vm.createContext(context);
    vm.runInContext(source.slice(source.indexOf('    // ---------- picked group cards'), source.indexOf('    // Seeks the card')), context);
    const sandbox = { window: {}, document };
    vm.runInNewContext(fs.readFileSync(require.resolve('../plugin/js/editdialogs.js'), 'utf8'), sandbox);
    context.editDialogs = sandbox.window.StockEditDialogs({ api, h: context.h, icon: () => null, toast: context.toast, appearance: require('../plugin/core/appearance'), groupArtwork: () => null, fileUrl: x => x, state: context.state,
        coverGo: () => () => async () => {}, openCoverEditor() {}, openCoverChoices() {}, frameEditor: () => ({ el: context.h('div'), load: async () => {}, fit() {}, fill() {}, reset() {}, changed: () => false, toDataURL: () => '' }), apply: edit => context.applyGroupEdit(edit) });
    const run = code => vm.runInContext(code, context);
    const button = label => [...walk($('#editBar')), ...walk($('#editFrameTools'))].find(e => e.tag === 'button' && e.children.includes(label));
    const dialog = () => document.body.children.filter(e => e.tag === 'dialog' && !e.removed).at(-1);
    return { $, context, calls, files, group, run, button, dialog, walk, document, listeners, stale: () => { stale = true; } };
}

test('ordinary organization controls create, rename and undo without destination dropdowns', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.calls.length = 0; // entering reloads the grid
    f.run("toggleEditItem('a'); toggleEditItem('b')");
    assert.equal(f.button('Group').disabled, false);
    await f.button('Group').onclick();
    let dlg = f.dialog();
    f.walk(dlg).find(e => e.attrs['aria-label'] === 'Group name').value = 'New album';
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    assert.deepEqual(Array.from(f.calls[0].keys), ['a', 'b']);
    assert.equal(f.calls[0].label, 'New album');
    f.run("toggleEditItem('a')");
    assert.equal(f.button('Move to group'), undefined);
    f.run("clearEditSelection(); toggleEditItem('g')");
    await f.run("openGroupEditor(manualSelection(), 'rename')");
    dlg = f.dialog();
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
    assert.equal(f.button('Group').disabled, true);
    assert.match(f.button('Group').title, /groups or files/);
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

test('selected groups explicitly merge into one selected target, and Cancel restores focus', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.calls.length = 0; // entering reloads the grid
    f.run("toggleEditItem('g'); toggleEditItem('g2')");
    assert.equal(f.button('Merge').disabled, false);
    const opener = f.button('Merge'); opener.focus();
    await opener.onclick();
    let dlg = f.dialog();
    f.walk(dlg).find(e => e.children.includes('Cancel')).onclick();
    assert.equal(f.document.activeElement, opener);
    assert.equal(f.calls.length, 0);
    await opener.onclick(); dlg = f.dialog();
    f.walk(dlg).find(e => e.attrs['aria-label'] === 'Name').value = 'Both';
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    assert.equal(f.calls[0].action, 'merge');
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

test('keyboard Remove sends no targetId, the same payload as a drag to the root', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run("toggleEditItem('a'); toggleEditItem('b')");
    await f.button('Remove').onclick();
    const dlg = f.dialog();
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    const remove = f.calls.find(c => c.action === 'remove');
    assert.deepEqual(Array.from(remove.keys), ['a', 'b']);
    assert.equal('targetId' in remove, false);
    assert.equal(remove.expectedRevision, 1);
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

test('chunk 209: Delete ungroups files and loose groups, skips franchises; F2 on a file explains', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run("toggleEditItem('a')");
    key(f, 'Delete');
    await new Promise(r => setImmediate(r));
    assert.equal(f.dialog()?.attrs['aria-label'], 'Edit grouping');
    assert.ok(f.walk(f.dialog()).some(e => e.tag === 'h2' && e.attrs.text === 'Remove from group'));
    f.dialog().close();
    f.run("clearEditSelection(); toggleEditItem('g')");
    key(f, 'Delete');
    await new Promise(r => setImmediate(r));
    assert.deepEqual(f.calls.filter(c => c.ungroup), [{ ungroup: 'g' }]);
    const before = f.calls.length;
    f.group.group.role = 'umbrella';
    f.run("clearEditSelection(); toggleEditItem('g')");
    key(f, 'Delete');
    await new Promise(r => setImmediate(r));
    assert.deepEqual(f.calls.slice(before).filter(c => c.ungroup), [{ ungroup: 'g' }], 'Delete dissolves a franchise (chunk 210); its groups stay');
    f.group.group.role = 'set';
    f.run("clearEditSelection(); toggleEditItem('a')");
    const open = f.document.body.children.length;
    key(f, 'F2');
    await new Promise(r => setImmediate(r));
    assert.match(String(f.calls.at(-1)), /Rename works on groups/);
    assert.equal(f.document.body.children.filter(e => e.tag === 'dialog' && !e.removed).length, 0);
});

function panelStubs(f) {
    Object.assign(f.context, { cardTitle: i => i.title, countText: () => '', fetchAllAhead() {}, plural: (n, w) => n + ' ' + w, groupWord: () => 'album', listUnit: () => 'track',
        listNodes: () => ({ nodes: [], tracks: false, soundGrid: false }),
        LV: { insertMembers: items => items, removeMembers: items => items } });
    f.context.api.openPlaylist = async () => ({ items: [] });
}

test('chunk 209: one open group panel at a time; selection bar uses short labels', async () => {
    const f = fixture(); panelStubs(f);
    await f.run('setEditMode(true)');
    await f.run("openEditPanel('g', { parentElement: null })");
    const a = f.run('editOpen.panel');
    await f.run("openEditPanel('g2', { parentElement: null })");
    assert.equal(a.removed, true, 'the first panel is gone');
    assert.equal(f.run('editOpen.key'), 'g2');
    f.run("toggleEditItem('g')");
    const labels = f.walk(f.$('#editBar')).filter(e => e.tag === 'button').map(e => e.children[0]);
    assert.deepEqual(labels, ['Merge', 'Group', 'Ungroup', undefined]);
    f.run("clearEditSelection(); toggleEditItem('a')");
    assert.equal(f.walk(f.$('#editBar')).filter(e => e.tag === 'button').map(e => e.children[0])[2], 'Remove');
});

test('chunk 209: in edit mode a click opens a group card and Ctrl-click picks it', async () => {
    const f = fixture(), opened = [];
    Object.assign(f.context, { toggleInline: k => opened.push(k), openPlaylistView: k => opened.push('view:' + k), inlineActive: () => true });
    await f.run('setEditMode(true)');
    f.run("playlistCardClick({ ctrlKey: true }, itemByKey('g'), {})");
    assert.equal(f.run('groupSel.has("g")'), true);
    assert.deepEqual(opened, [], 'picking does not open');
    f.run("playlistCardClick({}, itemByKey('g'), {})");
    assert.deepEqual(opened, ['g']);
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

test('chunk 210: colour, hide, top, redo and Delete-on-franchise keys', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run("toggleEditItem('g')");
    key(f, '3'); await tick();
    assert.equal(f.calls.filter(c => c.action === 'details').length, 0, 'chunk 217: colour is for franchises only');
    f.group.group.role = 'umbrella';
    key(f, '3'); await tick();
    assert.deepEqual(f.calls.filter(c => c.action === 'details').map(c => [Array.from(c.keys), c.color]), [[['g'], 3]]);
    f.group.group.role = 'set';
    key(f, 'h'); await tick();
    assert.equal(f.calls.filter(c => c.action === 'details').at(-1).hidden, true);
    key(f, 'p'); await tick();
    const top = f.calls.find(c => c.action === 'reorder');
    assert.deepEqual([top.division, top.parentId, Array.from(top.order)], ['music', null, ['g']]);
    key(f, 'z', { ctrlKey: true, shiftKey: true }); await tick();
    assert.ok(f.calls.includes('redo'));
    f.group.group.role = 'umbrella';
    f.run("toggleEditItem('g')");
    key(f, 'Delete'); await tick();
    assert.deepEqual(f.calls.filter(c => c.ungroup), [{ ungroup: 'g' }]);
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

test('chunk 210: edit menu lists the group actions and 7 colour buttons; a franchise dissolves', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    const labels = () => f.context.menu.filter(e => e.attrs.role === 'menuitem').map(e => e.children[0].attrs?.text ?? e.children[0]);
    const dots = () => f.context.menu.flatMap(e => f.walk(e)).filter(e => e.attrs.role === 'radio');
    f.run("editMenu({ preventDefault() {}, stopPropagation() {} }, itemByKey('g'))");
    assert.deepEqual(labels(), ['Rename…', 'Merge into…', 'Create parent group…', 'Move to group…', 'File under section…', 'Remove from parent group', 'Move to top', 'Hide', 'Ungroup']);
    assert.equal(dots().length, 0, 'chunk 217: no colour dots on an album');
    f.group.group.role = 'umbrella';
    f.run("editMenu({ preventDefault() {}, stopPropagation() {} }, itemByKey('g'))");
    assert.equal(dots().length, 7);
    assert.deepEqual(labels(), ['Rename…', 'Add divider', 'Franchise tag…', 'Move to top', 'Hide', 'Dissolve franchise']);
    f.group.group.role = 'set';
});

test('chunk 210: Merge sends nothing until pressed, then one merge with the name', async () => {
    const f = fixture();
    f.context.editDialogs.openMergeDialog([f.group, f.context.itemByKey('g2')]);
    const dlg = f.dialog();
    assert.equal(f.calls.filter(c => c.action).length, 0);
    const name = f.walk(dlg).find(e => e.attrs['aria-label'] === 'Name');
    name.value = 'Both albums';
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    const merges = f.calls.filter(c => c.action === 'merge');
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
    assert.equal(f.walk(dlg).some(e => e.attrs['aria-label'] === 'Colour 2'), false);
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    const edits = f.calls.filter(c => c.action === 'details');
    assert.equal(edits.length, 1);
    assert.deepEqual([edits[0].label, Object.keys(edits[0]).includes('color'), Object.keys(edits[0]).includes('hidden')], ['Renamed', false, false]);
});
