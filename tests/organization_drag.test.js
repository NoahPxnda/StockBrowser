const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Sel = require('../plugin/core/selection');
const Shortcuts = require('../plugin/core/shortcuts');

// Drag-and-drop Move destinations: the renderer handlers around the existing Organize helpers.
// Loads the same slice as manual_organization.test.js and drives beginMoveDrag / moveTargetReason /
// moveSubmit with a fake DataTransfer, asserting the exact editGroups payloads and rejections.
function fixture() {
    const elements = new Map(), listeners = {}, calls = [];
    const document = { activeElement: null, addEventListener: (name, fn) => { listeners[name] = fn; },
        querySelectorAll: () => [], querySelector: () => null };
    class Element {
        constructor(tag, attrs = {}, children = []) {
            Object.assign(this, attrs); this.tag = tag; this.attrs = attrs; this.children = children.flat().filter(Boolean);
            this.textContent = attrs.text || ''; this.value = attrs.value || ''; this.listeners = {};
            this.classList = { add() {}, remove() {}, toggle() {}, contains: () => false };
        }
        append(...c) { this.children.push(...c.filter(Boolean)); }
        replaceChildren(...c) { this.children = c.filter(Boolean); }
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
    const $ = selector => { if (!elements.has(selector)) elements.set(selector, new Element('div')); return elements.get(selector); };
    document.body = new Element('body'); document.body.dataset = {};

    const choiceGroups = [
        { id: 'u1', name: 'Music Library', division: 'music', role: 'umbrella', parentId: null },
        { id: 'u2', name: 'Anime Music', division: 'music', role: 'umbrella', parentId: null },
        { id: 's1', name: 'Discovery', division: 'music', role: 'set', parentId: 'u1', sectionId: null },
        { id: 's3', name: 'Homework', division: 'music', role: 'set', parentId: 'u1', sectionId: null },
        { id: 's2', name: 'Random Access Memories', division: 'music', role: 'set', parentId: 'u2' },
        { id: 'v1', name: 'Cowboy Bebop', division: 'video', role: 'umbrella', parentId: null },
        { id: 'vs1', name: 'Season 1', division: 'video', role: 'set', parentId: 'v1' },
    ];
    // The drawn card or row behind a key, as toggleEditItem looks it up.
    document.querySelector = selector => {
        const found = /data-key="([^"]+)"/.exec(selector);
        return found ? Object.assign(new Element('div'), { dataset: { key: found[1] } }) : null;
    };
    const files = ['a', 'b'].map(key => ({ key, title: key, source: 'folders', kind: 'audio', category: 'music', downloaded: 'on disk' }));
    const groups = ['s1', 's2'].map(id => ({ key: id, title: choiceGroups.find(g => g.id === id).name, source: 'folders', kind: 'audio', category: 'music', group: { stable: true, id, division: 'music' } }));
    const umbrellas = ['u1', 'u2'].map(id => ({ key: id, title: choiceGroups.find(g => g.id === id).name, source: 'folders', kind: 'audio', category: 'music', group: { stable: true, id, division: 'music' } }));
    const items = [...files, ...groups, ...umbrellas];
    let revision = 1, stale = false, failRefresh = false, needConfirm = false;
    const api = {
        groupEditChoices: async () => ({ revision, canUndo: true, sections: [], groups: choiceGroups.map(g => ({ ...g })) }),
        previewGroupEdit: async edit => { calls.push(['preview', edit.action]); return { confirmation: 'ok' }; },
        editSections: async edit => { calls.push(['sections', JSON.parse(JSON.stringify(edit))]); revision++; },
        editGroups: async edit => { calls.push(JSON.parse(JSON.stringify(edit))); if (needConfirm && !edit.confirmation) throw new Error('Preview and confirm this membership change first.'); if (stale) { stale = false; revision++; throw new Error('Stale organization revision. Refresh and try again.'); } revision++; },
        undoOrganization: async () => calls.push('undo'),
    };
    const basket = { sel: Sel.empty(), items: new Map() };
    const context = { cardTitle: i => i.title, titleBarBottom: () => 0, thumbObserver: { observe() {}, unobserve() {} }, waveObserver: { unobserve() {} }, stopHover() {},
        editSteps: async (steps, options) => { calls.push({ steps: JSON.parse(JSON.stringify(steps)), label: options.label }); return { created: [] }; },
        editDone: label => calls.push(['toast', label]), window: { StockEditActions: require('../plugin/core/editactions'), matchMedia: () => ({ matches: false, addEventListener() {} }), addEventListener() {} }, $, document, api, editDialogs: { openCombineDialog: g => calls.push(['merge', Array.from(g, i => i.group.id)]), openFranchiseDropDialog: (keys, target) => calls.push(['franchiseDrop', Array.from(keys), target.id]) }, Sel, Shortcuts, basket, state: { site: 'folders', kind: 'music', items, reqId: 7 },
        h: (tag, attrs, ...children) => new Element(tag, attrs, children), icon: () => null,
        itemByKey: key => items.find(i => i.key === key),
        basketItems: () => [...basket.items.values()],
        setBasket: sel => { basket.sel = sel; basket.items = new Map(sel.keys.map(k => [k, items.find(i => i.key === k)])); },
        clearBasket: () => { basket.sel = Sel.empty(); basket.items.clear(); },
        toast: (...args) => calls.push(['toast', ...args]), listView: null, listStack: [], refreshEditActions() {},
        runSearch: async () => calls.push('search'), reopenAlbum: async () => calls.push('reopen'),
        clearOrganizationChanges() {}, leavePlaylistView() {}, paintLibView() {}, paintBands() {}, organizeFolders() {}, orgDivision: item => item.category,
        CSS: { escape: key => key }, failRefresh: () => { failRefresh = true; } };
    const source = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    Object.assign(context.api, { draftOpen: async () => ({ changes: 0, undo: '', redo: '' }), draftState: async () => ({ changes: 0, dirty: false, undo: '', redo: '', touched: { ids: [], divisions: [] } }),
        draftSave: async () => ({ changes: 0, removed: 0 }), draftDiscard: async () => {} });
    Object.assign(context, { savePrefs() {}, syncControls() {}, beginSearchSession() {}, albumPanel: {}, franchiseOpen: new Set(), setTimeout, clearTimeout });
    const sandbox = { window: {}, document };
    vm.runInNewContext(fs.readFileSync(require.resolve('../plugin/js/editdialogs.js'), 'utf8'), sandbox);
    context.editDialogs.frame = sandbox.window.StockEditDialogs({ h: context.h, icon: context.icon }).frame;
    vm.createContext(context);
    vm.runInContext(source.slice(source.indexOf('    // ---------- picked group cards'), source.indexOf('    // Seeks the card')), context);
    const run = code => vm.runInContext(code, context);
    const file = key => items.find(i => i.key === key);
    const dragEvent = () => ({
        dataTransfer: { data: new Map(), effectAllowed: '', dropEffect: '', setData(k, v) { this.data.set(k, v); }, getData(k) { return this.data.get(k) || ''; } },
        preventDefault() {}, stopPropagation() {}, currentTarget: new Element('div'),
    });
    return { context, calls, listeners, needConfirm: () => { needConfirm = true; }, run, file, dragEvent, stale: () => { stale = true; }, failRefresh: () => { failRefresh = true; } };
}

test('a selected two-file drag sends exactly one move with exact keys, target and frozen revision', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run("toggleEditItem('a'); toggleEditItem('b')");
    const ev = f.dragEvent();
    f.context.beginMoveDrag(ev, f.file('a'));
    assert.equal(ev.dataTransfer.getData('application/x-stock-browser-organization').length > 0, true, 'live token written');
    assert.equal(ev.dataTransfer.effectAllowed, 'move');
    assert.equal(f.run('moveTargetReason({ id: "s1" })'), '', 'same-division set is a valid target');
    assert.match(f.run('moveTargetReason({ id: "vs1" })'), /division/, 'other division rejected');
    assert.match(f.run('moveTargetReason({ id: "u1" })'), /Files move into a set/, 'wrong role rejected');
    await f.context.moveSubmit({ id: 's1' });
    assert.equal(f.calls.filter(c => c.action).length, 1, 'exactly one editGroups call');
    const call = f.calls.find(c => c.action);
    assert.deepEqual(call, { action: 'move', keys: ['a', 'b'], expectedRevision: 1, targetId: 's1' });
    assert.ok(!f.calls.some(c => c.action === 'merge' || c.action === 'ungroup'), 'never merges or ungroups');
});

test('an already ungrouped file dropped into Ungrouped makes no edit or refresh', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    const ev = f.dragEvent();
    f.context.beginMoveDrag(ev, f.file('a'), true);
    const before = f.calls.slice();
    await f.context.moveDrop(ev, { root: true });
    assert.deepEqual(f.calls, before, 'no mutation, toast or refresh');
    assert.equal(f.run('moveDrag'), null);

    f.run("toggleEditItem('s1')");
    f.context.beginMoveDrag(f.dragEvent(), f.file('s1'));
    await f.context.moveSubmit({ root: true });
    assert.deepEqual(f.calls.filter(c => c.action === 'ungroup').at(-1), { action: 'ungroup', keys: ['s1'], expectedRevision: 1 });
});

test('an album card uses edge placement only for a group drag', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    const edge = { clientX: 5, currentTarget: { getBoundingClientRect: () => ({ left: 0, width: 100 }) } };
    f.context.beginMoveDrag(f.dragEvent(), f.file('a'), true);
    assert.equal(f.context.cardDropTarget(edge, f.file('s2')).id, 's2');
    f.context.beginMoveDrag(f.dragEvent(), f.file('s1'));
    assert.equal(f.context.cardDropTarget(edge, f.file('s2')).before, 's2');
});

test('sets move under a same-division umbrella; a set onto a set merges', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run("toggleEditItem('s1')");
    f.context.beginMoveDrag(f.dragEvent(), f.file('s1'));
    assert.equal(f.run('moveTargetReason({ id: "u2" })'), '', 'umbrella accepts a set');
    assert.equal(f.run('moveTargetReason({ id: "s2" })'), '', 'a set onto a set is a merge');
    await f.context.moveSubmit({ id: 'u2' });
    assert.deepEqual(f.calls.find(c => c.action), { action: 'move', keys: ['s1'], expectedRevision: 1, targetId: 'u2' });
});

test('a franchise dropped on a franchise asks merge or divider; group and file drags stay separate', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.context.beginMoveDrag(f.dragEvent(), f.file('u1'));
    assert.equal(f.run('moveDrag.role'), 'umbrella');
    assert.equal(f.run('moveTargetReason({ id: "u2" })'), '');
    for (const t of ['{ before: "u2" }', '{ after: "u2" }', '{ id: "s2" }', '{ root: true }', '{ empty: true, owner: null }']) assert.notEqual(f.run('moveTargetReason(' + t + ')'), '', t);
    await f.context.moveSubmit({ id: 'u2' });
    assert.deepEqual(f.calls.find(c => c[0] === 'franchiseDrop'), ['franchiseDrop', ['u1'], 'u2']);
    assert.ok(!f.calls.some(c => c.action), 'nothing changes before the choice');
    assert.equal(f.run('moveDrag'), null);
    f.run("toggleEditItem('s1')");
    f.run("toggleEditItem('a'); toggleEditItem('b')");
    f.context.beginMoveDrag(f.dragEvent(), f.file('s1'));
    assert.equal(f.run('moveDrag.keys.join()'), 's1', 'a grid group only carries groups');
    f.context.beginMoveDrag(f.dragEvent(), f.file('a'), true);
    assert.equal(f.run('moveDrag.keys.join()'), 'a', 'the side list does not use grid picks');
    f.context.beginMoveDrag(f.dragEvent(), f.file('a'));
    assert.equal(f.run('moveDrag.keys.join()'), 'a,b', 'a grid file only carries files');
});

test('stale drop refreshes choices and view without retrying the mutation', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run("toggleEditItem('a')");
    f.context.beginMoveDrag(f.dragEvent(), f.file('a'));
    f.stale();
    await f.context.moveSubmit({ id: 's1' });
    assert.equal(f.calls.filter(c => c.action).length, 1, 'no automatic retry');
    assert.ok(f.calls.includes('search'), 'stale drop refreshes the view');
});

test('a changed scope cancels the drop without a mutation', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run("toggleEditItem('a')");
    f.context.beginMoveDrag(f.dragEvent(), f.file('a'));
    f.context.state.reqId = 99;
    await f.context.moveSubmit({ id: 's1' });
    assert.equal(f.calls.filter(c => c.action).length, 0);
    assert.equal(f.run('moveDrag'), null);
});

test('ordering a group before a sibling uses one atomic move with complete sibling order', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.context.beginMoveDrag(f.dragEvent(), f.file('s1'));
    await f.context.moveSubmit({ before: 's2' });
    assert.deepEqual(f.calls.find(c => c.action), { action: 'move', keys: ['s1'], expectedRevision: 1, targetId: 'u2', order: ['s1', 's2'], sectionId: null });
});

test('forged drops cannot submit', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.context.beginMoveDrag(f.dragEvent(), f.file('b'));
    await f.context.moveDrop(f.dragEvent(), { root: true });
    assert.equal(f.calls.filter(c => c.action).length, 0, 'external data cannot reuse a live session');
});


test('placing after a sibling keeps every sibling in the complete order', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.context.beginMoveDrag(f.dragEvent(), f.file('s1'));
    await f.context.moveSubmit({ after: 's2' });
    assert.deepEqual(f.calls.find(c => c.action), { action: 'move', keys: ['s1'], expectedRevision: 1, targetId: 'u2', order: ['s2', 's1'], sectionId: null });
});

// Chunk 211: every drop rule is one payload.
const drag = async (f, key) => { await f.run('setEditMode(true)'); f.context.beginMoveDrag(f.dragEvent(), f.file(key)); };
const sent = f => f.calls.filter(c => c.action);
const tracks = f => f.context.state.items.push(...['t1', 't2'].map(key => ({ key, title: key, source: 'folders', kind: 'audio', category: 'music', downloaded: 'on disk', inlineOf: 's1' })));

test('211: a set dropped on another set card opens the Merge dialog and sends no edit', async () => {
    const f = fixture(); await drag(f, 's1');
    await f.context.moveSubmit({ id: 's2' });
    assert.deepEqual(f.calls.filter(c => c[0] === 'merge'), [['merge', ['s2', 's1']]]);
    assert.equal(sent(f).length, 0);
});

test('211: track rows reorder, move, start a group or ungroup', async () => {
    const f = fixture(); tracks(f); await drag(f, 't1');
    await f.context.moveSubmit({ member: 't2', owner: 's1', after: true });
    assert.deepEqual(f.calls.find(c => c[0] === 'sections')[1], { action: 'reorderMembers', groupId: 's1', sectionId: null, order: ['t2', 't1'], expectedRevision: 1 });
    await drag(f, 't1');
    await f.context.moveSubmit({ id: 's2' });
    assert.deepEqual(sent(f).at(-1), { action: 'move', keys: ['t1'], targetId: 's2', expectedRevision: 2 });
    await drag(f, 't1');
    await f.context.moveSubmit({ empty: true, owner: null });
    assert.deepEqual(sent(f).at(-1), { action: 'create', keys: ['t1'], label: 'New album', expectedRevision: 3 });
    await drag(f, 't1');
    await f.context.moveSubmit({ root: true });
    assert.deepEqual(sent(f).at(-1), { action: 'remove', keys: ['t1'], expectedRevision: 4 });
    await drag(f, 't1');
    assert.match(f.run('moveTargetReason({ id: "s1" })'), /Already/, 'a track onto its own group is refused');
});

test('211: group edges, dividers, franchises and Ungrouped', async () => {
    const f = fixture(); await drag(f, 's1');
    await f.context.moveSubmit({ before: 's3' });
    assert.deepEqual(sent(f).at(-1), { action: 'move', keys: ['s1'], targetId: 'u1', order: ['s1', 's3'], sectionId: null, expectedRevision: 1 });
    await drag(f, 's1');
    await f.context.moveSubmit({ section: 'sec1', owner: 'u1' });
    assert.deepEqual(sent(f).at(-1), { action: 'move', keys: ['s1'], targetId: 'u1', sectionId: 'sec1', expectedRevision: 2 });
    await drag(f, 's1');
    await f.context.moveSubmit({ id: 'u2' });
    assert.deepEqual(sent(f).at(-1), { action: 'move', keys: ['s1'], targetId: 'u2', expectedRevision: 3 });
    await drag(f, 's1');
    await f.context.moveSubmit({ root: true });
    assert.deepEqual(sent(f).at(-1), { action: 'ungroup', keys: ['s1'], expectedRevision: 4 });
    f.run("toggleEditItem('s1'); toggleEditItem('s2')");
    f.context.beginMoveDrag(f.dragEvent(), f.file('s1'));
    const n = sent(f).length;
    await f.context.moveSubmit({ root: true });
    assert.equal(sent(f).length, n, 'two groups cannot be ungrouped at once');
    assert.ok(f.calls.some(c => c[0] === 'toast' && c[2] === 'err'));
});

test('211: an Ungrouped file lands in a panel row at that position or on empty space', async () => {
    const f = fixture(); tracks(f); await drag(f, 'a');
    await f.context.moveSubmit({ member: 't2', owner: 's1', after: false });
    assert.deepEqual(sent(f).at(-1), { action: 'move', keys: ['a'], targetId: 's1', members: ['t1', 'a', 't2'], expectedRevision: 1 });
    await drag(f, 'a');
    await f.context.moveSubmit({ empty: true, owner: null });
    assert.deepEqual(sent(f).at(-1), { action: 'create', keys: ['a'], label: 'New album', expectedRevision: 2 });
});

const DIVIDERS = '.edit-sec-label, .sec-label[data-owner]'; // the grid's labels and the Library bands

test('211: dividers move only inside their franchise', async () => {
    const f = fixture(); await f.run('setEditMode(true)');
    f.run('document.querySelectorAll = s => s.includes("edit-sec-label") ? [{ dataset: { section: "d1", owner: "u1" } }, { dataset: { section: "d2", owner: "u1" } }, { dataset: { section: "d3", owner: "u1" } }] : []');
    f.context.beginDividerDrag(f.dragEvent(), 'u1', 'd1');
    assert.notEqual(f.run('moveTargetReason({ divider: "d3", owner: "u2" })'), '', 'another franchise');
    assert.notEqual(f.run('moveTargetReason({ id: "s1" })'), '');
    await f.context.moveSubmit({ divider: 'd3', owner: 'u1' });
    assert.deepEqual(f.calls.find(c => c[0] === 'sections')[1], { action: 'reorderSections', groupId: 'u1', order: ['d2', 'd3', 'd1'], expectedRevision: 1 });
});

test('a dragged divider marks the side of the whole section it will land on', async () => {
    const f = fixture();
    await f.run('setEditMode(true)');
    f.run('moveDrag = { divider: "d2", owner: "u1", order: ["d1", "d2", "d3"] }');
    const over = target => { const ev = f.dragEvent(); ev.currentTarget.dataset = {}; f.context.moveOver(ev, target); return ev.currentTarget.dataset.drop; };
    assert.equal(over({ divider: 'd1', owner: 'u1' }), 'before');
    assert.equal(over({ divider: 'd3', owner: 'u1' }), 'after');
    let stopped = false;
    f.context.moveOver({ ...f.dragEvent(), stopPropagation() { stopped = true; } }, { id: 's1' });
    assert.equal(stopped, false, 'a card lets a divider drag reach its section');
});

test('chunk 264: D adds a divider after the picked one, Delete removes it', async () => {
    const f = fixture(); await f.run('setEditMode(true)');
    f.run('clearEditSelection()');
    await f.context.runEditAction('edit.remove');
    assert.equal(f.calls.filter(c => c.steps).length, 0, 'nothing picked, nothing done');
    f.run("setSelection('v', ['u1|sec1'])");
    await f.context.runEditAction('edit.remove');
    assert.deepEqual(f.calls.find(c => c.steps).steps, [{ sections: { action: 'remove', groupId: 'u1', sectionId: 'sec1', destinationId: null } }]);
    f.run("setSelection('v', ['u1|sec1'])");
    await f.context.runEditAction('edit.divider');
    assert.deepEqual(f.calls.filter(c => c.steps).at(-1).steps, [{ sections: { action: 'create', groupId: 'u1', label: 'New divider', after: 'sec1' } }]);
});

test('the built-in block (id "") drags, swaps and renames like a divider', async () => {
    const f = fixture(); await f.run('setEditMode(true)');
    f.run('document.querySelectorAll = s => s.includes("edit-sec-label") ? [{ dataset: { section: "d1", owner: "u1" } }, { dataset: { section: "", owner: "u1" } }] : []');
    f.context.beginDividerDrag(f.dragEvent(), 'u1', '');
    assert.equal(f.run('moveTargetReason({ divider: "d1", owner: "u1" })'), '');
    await f.context.moveSubmit({ divider: 'd1', owner: 'u1' });
    assert.deepEqual(f.calls.find(c => c[0] === 'sections')[1].order, ['', 'd1']);
    f.context.beginDividerDrag(f.dragEvent(), 'u1', 'd1');
    assert.equal(f.run('moveTargetReason({ divider: "", owner: "u1" })'), '');
    f.run('cancelMoveDrag()');
    f.context.document.activeElement = { closest: s => s === DIVIDERS ? { textContent: 'Albums · 2', dataset: { section: '', owner: 'u1' } } : null };
    await f.context.runEditAction('edit.rename');
    const form = f.context.document.body.children.at(-1).children[0];
    const walk = node => [node, ...(node.children || []).flatMap(walk)];
    assert.equal(walk(form).find(e => e.attrs?.['aria-label'] === 'Section name').value, 'Albums');
    await form.onsubmit({ preventDefault() {} });
    const call = f.calls.filter(c => c[0] === 'sections').at(-1)[1];
    assert.deepEqual([call.action, call.sectionId, call.label], ['rename', '', 'Albums']);
});

test('chunk 264: Alt+arrows move a group, a file or a divider among its siblings; a loose group stays', async () => {
    const f = fixture(); tracks(f); await f.run('setEditMode(true)');
    const nudge = async (kind, id) => { f.run(`setSelection('${kind}', ['${id}'])`); await f.context.nudgeSelection(1, false); return f.calls.filter(c => c.steps).at(-1)?.steps; };
    assert.deepEqual(await nudge('g', 's1'), [{ edit: { action: 'reorder', division: 'music', parentId: 'u1', order: ['s3', 's1'] } }]);
    assert.deepEqual(await nudge('i', 't1'), [{ sections: { action: 'reorderMembers', groupId: 's1', sectionId: null, order: ['t2', 't1'] } }]);
    f.run('document.querySelectorAll = s => s.includes("edit-sec-label") ? ["d1", "d2"].map(section => ({ dataset: { section, owner: "u1" }, matches: () => true, classList: { toggle() {} }, setAttribute() {}, removeAttribute() {}, focus() {}, scrollIntoView() {} })) : []');
    assert.deepEqual(await nudge('v', 'u1|d1'), [{ sections: { action: 'reorderSections', groupId: 'u1', order: ['d2', 'd1'] } }]);
    const before = f.calls.filter(c => c.steps).length;
    await nudge('g', 's2');
    assert.equal(f.calls.filter(c => c.steps).length, before, 'the only group of its franchise has nowhere to go');
});

test('211: a Preview and confirm error offers Move anyway, which previews and resends once', async () => {
    const f = fixture(); await drag(f, 'a'); f.needConfirm();
    await f.context.moveSubmit({ id: 's1' });
    const t = f.calls.find(c => c[0] === 'toast' && c[3]?.label === 'Move anyway');
    assert.ok(t);
    await t[3].run();
    assert.equal(sent(f).length, 2);
    assert.equal(sent(f)[1].confirmation, 'ok');
});

// Chunk 195: files dragged in from File Explorer.
function explorerDrop(f, { files = true, groupKey = null, organize = false } = {}) {
    const { context } = f;
    const grid = { id: 'grid' }, card = groupKey ? { dataset: { key: groupKey } } : null;
    f.run(`editMode = ${organize}; manualChoices = { revision: 5, groups: [] }`);
    Object.assign(context, { plural: (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`, refreshManualView: async () => f.calls.push('refreshed'), Element: Object });
    // The preload bridge delivers a FileList as nothing, so the handler must hand over a real array.
    context.api.pathsForFiles = list => (list === dropped ? [] : Array.from(list, x => x.path));
    context.api.importDropped = async drop => { f.calls.push(['import', drop]); return { revision: 6, text: 'Added 1 file.', outcome: {} }; };
    context.$ = sel => (sel === '#grid' ? grid : sel === '#scroller' ? {} : { classList: { add() {}, remove() {} } });
    context.document.querySelectorAll = () => [];
    context.document.querySelector = () => null;
    const el ={ closest: sel => (sel === '#scroller' ? {} : sel === '.card[data-key]' ? card : null) };
    const dropped = { 0: { path: 'C:\in\a.mp4' }, length: 1, [Symbol.iterator]: Array.prototype[Symbol.iterator] };
    let prevented = false;
    const e = { target: el, preventDefault() { prevented = true; }, stopPropagation() {}, dataTransfer: { types: files ? ['Files'] : ['text/plain'], files: dropped, dropEffect: '' } };
    return { e, prevented: () => prevented };
}

test('a file dropped on empty Library space is linked ungrouped for the active tab', async () => {
    const f = fixture(); const { e, prevented } = explorerDrop(f);
    await f.listeners.drop(e);
    assert.ok(prevented());
    const call = JSON.parse(JSON.stringify(f.calls.find(c => c[0] === 'import')[1]));
    assert.deepEqual(call, { paths: ['C:\in\a.mp4'], active: 'music' });
    assert.ok(f.calls.includes('refreshed'));
    assert.ok(f.calls.some(c => c[0] === 'toast' && c[1] === 'Added 1 file.' && c[2] === 'ok'));
});

test('a drop on a group card files into that group, in and outside edit mode', async () => {
    const f = fixture(); const { e } = explorerDrop(f, { groupKey: 's1', organize: true });
    await f.listeners.drop(e);
    assert.deepEqual(JSON.parse(JSON.stringify(f.calls.find(c => c[0] === 'import')[1])), { paths: ['C:\in\a.mp4'], target: { type: 'group', id: 's1' }, active: 'music' });
    const g = fixture(); const browse = explorerDrop(g, { groupKey: 's1', organize: false });
    await g.listeners.drop(browse.e);
    assert.equal(g.calls.find(c => c[0] === 'import')[1].target.id, 's1');
    const toasted = g.calls.find(c => c[0] === 'toast' && c[3]?.label === 'Undo');
    g.context.api.undoDrop = async request => { g.calls.push(['undoDrop', request.revision]); return {}; };
    await toasted[3].run();
    await toasted[3].run();
    assert.deepEqual(g.calls.filter(c => c[0] === 'undoDrop').map(c => c[1]), [6], 'one drop is undone once');
});

test('internal drags carry no Files type and are ignored by the Explorer handlers', async () => {
    const f = fixture(); const { e, prevented } = explorerDrop(f, { files: false });
    await f.listeners.drop(e); f.listeners.dragover(e);
    assert.equal(prevented(), false);
    assert.equal(f.calls.some(c => c[0] === 'import'), false);
});

test('a refused drop is an error toast and refreshes nothing', async () => {
    const f = fixture(); const { e } = explorerDrop(f, { groupKey: 's1', organize: true });
    f.context.api.importDropped = async () => ({ revision: null, text: 'Add to personal albums from Edit library.', outcome: { refused: 'Add to personal albums from Edit library.' } });
    await f.listeners.drop(e);
    assert.ok(f.calls.some(c => c[0] === 'toast' && c[2] === 'err' && /personal albums/.test(c[1])));
    assert.equal(f.calls.includes('refreshed'), false);
});

test('257: a drop made while one is running waits its turn', async () => {
    const f = fixture(); const first = explorerDrop(f), second = explorerDrop(f);
    const releases = [];
    f.context.api.importDropped = drop => new Promise(done => { f.calls.push(['import', drop]); releases.push(() => done({ revision: null, text: 'Stopped.', outcome: {} })); });
    const running = f.listeners.drop(first.e);
    await f.listeners.drop(second.e);
    const sentSoFar = () => f.calls.filter(c => c[0] === 'import').length;
    assert.equal(sentSoFar(), 1);
    assert.ok(f.calls.some(c => c[0] === 'toast' && /added when the current drop finishes/.test(c[1])));
    releases[0]();
    await new Promise(setImmediate);
    assert.equal(sentSoFar(), 2);
    releases[1]();
    await running;
});

test('the dock sits beside an open side column and lists music franchises on the Music tab', async () => {
    const f = fixture(); const { e } = explorerDrop(f);
    const docked = [];
    f.context.StockDropTarget = require('../plugin/core/droptarget');
    f.context.innerWidth = 1200; f.context.innerHeight = 800;
    const h = f.context.h; f.context.h = (...args) => Object.assign(h(...args), { style: {} }); // the pointer label is positioned
    f.context.setTimeout = () => 0; f.context.clearTimeout = () => {};
    f.context.document.body = { classList: { add() {}, remove() {} }, append: (...nodes) => docked.push(...nodes) };
    const $ = f.context.$;
    f.context.$ = sel => (sel === '#scroller' ? { getBoundingClientRect: () => ({ top: 100, height: 600, width: 900, right: 900 }) }
        : sel === '#grid' ? { id: 'grid', classList: { add() {} } } : $(sel));
    f.context.api.groupEditChoices = async () => ({ groups: [{ role: 'umbrella', division: 'video', name: 'JoJo' }, { role: 'umbrella', division: 'music', name: 'FNAF' }] });
    e.dataTransfer.items = [{ type: '' }];
    f.listeners.dragover(e);
    await new Promise(setImmediate);
    const dock = docked.find(n => n.tag === 'aside');
    assert.match(dock.attrs.style, /right: 300px/);
    assert.deepEqual(dock.children.find(n => n.attrs?.class === 'drop-list').children.map(n => n.textContent), ['FNAF']);
});
