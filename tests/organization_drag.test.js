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
        { id: 's1', name: 'Discovery', division: 'music', role: 'set', parentId: 'u1' },
        { id: 's2', name: 'Random Access Memories', division: 'music', role: 'set', parentId: 'u2' },
        { id: 'v1', name: 'Cowboy Bebop', division: 'video', role: 'umbrella', parentId: null },
        { id: 'vs1', name: 'Season 1', division: 'video', role: 'set', parentId: 'v1' },
    ];
    const files = ['a', 'b'].map(key => ({ key, title: key, source: 'folders', kind: 'audio', category: 'music', downloaded: 'on disk' }));
    const groups = ['s1', 's2'].map(id => ({ key: id, title: choiceGroups.find(g => g.id === id).name, source: 'folders', kind: 'audio', category: 'music', group: { stable: true, id, division: 'music' } }));
    const umbrellas = ['u1', 'u2'].map(id => ({ key: id, title: choiceGroups.find(g => g.id === id).name, source: 'folders', kind: 'audio', category: 'music', group: { stable: true, id, division: 'music' } }));
    const items = [...files, ...groups, ...umbrellas];
    let revision = 1, stale = false, failRefresh = false;
    const api = {
        groupEditChoices: async () => ({ revision, canUndo: true, groups: choiceGroups.map(g => ({ ...g })) }),
        editGroups: async edit => { calls.push(JSON.parse(JSON.stringify(edit))); if (stale) { stale = false; revision++; throw new Error('Stale organization revision. Refresh and try again.'); } revision++; },
        undoOrganization: async () => calls.push('undo'),
    };
    const basket = { sel: Sel.empty(), items: new Map() };
    const context = { $, document, api, Sel, Shortcuts, basket, state: { site: 'folders', kind: 'music', items, reqId: 7 },
        h: (tag, attrs, ...children) => new Element(tag, attrs, children), icon: () => null,
        itemByKey: key => items.find(i => i.key === key),
        basketItems: () => [...basket.items.values()],
        setBasket: sel => { basket.sel = sel; basket.items = new Map(sel.keys.map(k => [k, items.find(i => i.key === k)])); },
        clearBasket: () => { basket.sel = Sel.empty(); basket.items.clear(); },
        toast: (...args) => calls.push(['toast', ...args]), listView: null, listStack: [], refreshOrganizationActions() {},
        runSearch: async () => calls.push('search'), reopenAlbum: async () => calls.push('reopen'),
        clearOrganizationChanges() {}, leavePlaylistView() {}, paintLibView() {}, organizeFolders() {}, orgDivision: item => item.category,
        CSS: { escape: key => key }, failRefresh: () => { failRefresh = true; } };
    const source = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    vm.createContext(context);
    vm.runInContext(source.slice(source.indexOf('    // ---------- picked group cards'), source.indexOf('    // Seeks the card')), context);
    const run = code => vm.runInContext(code, context);
    const file = key => items.find(i => i.key === key);
    const dragEvent = () => ({
        dataTransfer: { data: new Map(), effectAllowed: '', dropEffect: '', setData(k, v) { this.data.set(k, v); }, getData(k) { return this.data.get(k) || ''; } },
        preventDefault() {}, stopPropagation() {}, currentTarget: new Element('div'),
    });
    return { context, calls, listeners, run, file, dragEvent, stale: () => { stale = true; }, failRefresh: () => { failRefresh = true; } };
}

test('a selected two-file drag sends exactly one move with exact keys, target and frozen revision', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.run("toggleOrganizationItem('a'); toggleOrganizationItem('b')");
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

test('an unselected file moves alone; root targets files as ungrouped and sets as root', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.context.beginMoveDrag(f.dragEvent(), f.file('a'));
    await f.context.moveSubmit({ root: true });
    assert.deepEqual(f.calls.find(c => c.action), { action: 'remove', keys: ['a'], expectedRevision: 1 });

    f.run('clearOrganizationSelection()');
    f.run("toggleOrganizationItem('s1')");
    f.context.beginMoveDrag(f.dragEvent(), f.file('s1'));
    await f.context.moveSubmit({ root: true });
    assert.deepEqual(f.calls.filter(c => c.action === 'remove').at(-1), { action: 'remove', keys: ['s1'], expectedRevision: 2 });
});

test('sets move under a same-division umbrella, never into a set or wrong division', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.run("toggleOrganizationItem('s1')");
    f.context.beginMoveDrag(f.dragEvent(), f.file('s1'));
    assert.equal(f.run('moveTargetReason({ id: "u2" })'), '', 'umbrella accepts a set');
    assert.match(f.run('moveTargetReason({ id: "s2" })'), /Groups move under an umbrella/, 'a set is not a target for a set');
    await f.context.moveSubmit({ id: 'u2' });
    assert.deepEqual(f.calls.find(c => c.action), { action: 'move', keys: ['s1'], expectedRevision: 1, targetId: 'u2' });
});

test('franchises reorder at root while mixed sources remain rejected', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    const ev = f.dragEvent();
    f.context.beginMoveDrag(ev, f.file('u1'));
    assert.equal(f.run('moveDrag.role'), 'umbrella');
    assert.match(f.run('moveTargetReason({id: "u2"})'), /only be reordered/);
    assert.equal(f.run('moveTargetReason({before: "u2"})'), '');
    f.run('cancelMoveDrag()');
    f.run("toggleOrganizationItem('s1')");
    f.run("toggleOrganizationItem('a')");
    const ev2 = f.dragEvent();
    f.context.beginMoveDrag(ev2, f.file('a'));
    assert.equal(f.run('moveDrag'), null, 'a mixed selection cannot be dragged');
});

test('stale drop refreshes choices and view without retrying the mutation', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.run("toggleOrganizationItem('a')");
    f.context.beginMoveDrag(f.dragEvent(), f.file('a'));
    f.stale();
    await f.context.moveSubmit({ id: 's1' });
    assert.equal(f.calls.filter(c => c.action).length, 1, 'no automatic retry');
    assert.ok(f.calls.includes('search'), 'stale drop refreshes the view');
});

test('a changed scope cancels the drop without a mutation', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.run("toggleOrganizationItem('a')");
    f.context.beginMoveDrag(f.dragEvent(), f.file('a'));
    f.context.state.reqId = 99;
    await f.context.moveSubmit({ id: 's1' });
    assert.equal(f.calls.filter(c => c.action).length, 0);
    assert.equal(f.run('moveDrag'), null);
});

test('ordering a group before a sibling uses one atomic move with complete sibling order', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.context.beginMoveDrag(f.dragEvent(), f.file('s1'));
    await f.context.moveSubmit({ before: 's2' });
    assert.deepEqual(f.calls.find(c => c.action), { action: 'move', keys: ['s1'], expectedRevision: 1, targetId: 'u2', order: ['s1', 's2'] });
});

test('keyboard pickup and placement share native validation; forged drops cannot submit', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.context.movePickup({ preventDefault() {}, stopPropagation() {} }, f.file('a'));
    await f.context.movePlace({ key: 'Enter', preventDefault() {}, stopPropagation() {} }, { id: 's1' });
    assert.equal(f.calls.filter(c => c.action).length, 1);
    const ev = f.dragEvent();
    f.context.beginMoveDrag(ev, f.file('b'));
    await f.context.moveDrop(f.dragEvent(), { root: true });
    assert.equal(f.calls.filter(c => c.action).length, 1, 'external data cannot reuse a live session');
});


test('root franchise order and last placement retain every hidden sibling', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.context.beginMoveDrag(f.dragEvent(), f.file('u2'));
    await f.context.moveSubmit({ before: 'u1' });
    assert.deepEqual(f.calls.find(c => c.action), { action: 'reorder', keys: ['u2'], expectedRevision: 1, division: 'music', parentId: null, order: ['u2', 'u1'] });
    f.context.beginMoveDrag(f.dragEvent(), f.file('s1'));
    await f.context.moveSubmit({ end: 's2' });
    assert.deepEqual(f.calls.filter(c => c.action).at(-1), { action: 'move', keys: ['s1'], expectedRevision: 2, targetId: 'u2', order: ['s2', 's1'] });
});

// Chunk 195: files dragged in from File Explorer.
function explorerDrop(f, { files = true, groupKey = null, organize = false } = {}) {
    const { context } = f;
    const grid = { id: 'grid' }, card = groupKey ? { dataset: { key: groupKey } } : null;
    f.run(`organizeMode = ${organize}; manualChoices = { revision: 5, groups: [] }`);
    Object.assign(context, { plural: (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`, refreshManualView: async () => f.calls.push('refreshed'), Element: Object });
    context.api.pathsForFiles = list => list.map(x => x.path);
    context.api.importDropped = async drop => { f.calls.push(['import', drop]); return { added: 1, filed: groupKey ? 1 : 0, refused: [{ name: 'a.txt', reason: 'Unsupported file type.' }] }; };
    context.$ = sel => (sel === '#grid' ? grid : sel === '#scroller' ? {} : { classList: { add() {}, remove() {} } });
    context.document.querySelectorAll = () => [];
    const el = { closest: sel => (sel === '#scroller' ? {} : sel === '.card[data-key]' ? card : null) };
    let prevented = false;
    const e = { target: el, preventDefault() { prevented = true; }, stopPropagation() {}, dataTransfer: { types: files ? ['Files'] : ['text/plain'], files: [{ path: 'C:\in\a.mp4' }], dropEffect: '' } };
    return { e, prevented: () => prevented };
}

test('a file dropped on empty Library space is imported ungrouped for the active tab', async () => {
    const f = fixture(); const { e, prevented } = explorerDrop(f);
    await f.listeners.drop(e);
    assert.ok(prevented());
    const call = JSON.parse(JSON.stringify(f.calls.find(c => c[0] === 'import')[1]));
    assert.deepEqual(call, { paths: ['C:\in\a.mp4'], targetGroupId: null, active: 'music' });
    assert.ok(f.calls.includes('refreshed'));
    assert.ok(f.calls.some(c => c[0] === 'toast' && /1 file added.*1 file refused.*a\.txt/.test(c[1])));
});

test('a drop on a group card in edit mode files into that group with the frozen revision; outside edit mode it is ungrouped', async () => {
    const f = fixture(); const { e } = explorerDrop(f, { groupKey: 's1', organize: true });
    await f.listeners.drop(e);
    assert.deepEqual(JSON.parse(JSON.stringify(f.calls.find(c => c[0] === 'import')[1])), { paths: ['C:\in\a.mp4'], targetGroupId: 's1', expectedRevision: 5, active: 'music' });
    const g = fixture(); const browse = explorerDrop(g, { groupKey: 's1', organize: false });
    await g.listeners.drop(browse.e);
    assert.equal(g.calls.find(c => c[0] === 'import')[1].targetGroupId, null);
});

test('internal drags carry no Files type and are ignored by the Explorer handlers', async () => {
    const f = fixture(); const { e, prevented } = explorerDrop(f, { files: false });
    await f.listeners.drop(e); f.listeners.dragover(e);
    assert.equal(prevented(), false);
    assert.equal(f.calls.some(c => c[0] === 'import'), false);
});
