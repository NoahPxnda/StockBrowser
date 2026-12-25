// Chunk 337: panel and Settings bugs of the second audit. Each test runs the real functions cut out of the page scripts.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Sel = require('../plugin/core/selection');
const LV = require('../plugin/core/libraryview');
const LoadMore = require('../plugin/core/loadmore');

const APP = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
const SETTINGS = fs.readFileSync(require.resolve('../plugin/js/settings.js'), 'utf8');
function cut(source, from, to) {
    const a = source.indexOf(from), b = source.indexOf(to, a);
    assert.ok(a >= 0 && b > a, `marker not found: ${a < 0 ? from : to}`);
    return source.slice(a, b);
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const gate = () => { let open; const wait = new Promise(resolve => { open = resolve; }); return { wait, open }; };

function element() {
    const el = { listeners: {}, hidden: false, innerHTML: '', textContent: '', dataset: {}, style: { setProperty() {} },
        classList: { toggle() {}, add() {}, remove() {} }, parentElement: {},
        addEventListener(name, fn) { el.listeners[name] = fn; }, toggleAttribute() {}, setAttribute() {}, contains: () => false,
        querySelectorAll: () => [], querySelector: () => el.child ||= element(), append(...c) { el.children = [...el.children || [], ...c]; }, replaceChildren(...c) { el.children = c; } };
    return el;
}

// The DaVinci folder view: the whole section of app.js, with a fake listing.
function disk({ files = [], tree = [], folderUi = {} } = {}) {
    const nodes = new Map(), menus = [], saved = [];
    const $ = s => nodes.get(s) || nodes.set(s, element()).get(s);
    const state = { site: 'disk', page: 1, settings: { folderUi: { view: 'grid', ...folderUi } }, items: [], keys: new Set(), reqId: 1, query: '' };
    const listing = { path: 'D:\\m', up: null, crumb: [], tree, subs: [], files, total: files.length, searched: false, matches: files.length };
    const context = { $, state, document: {}, StockLoadMore: LoadMore, FOLDER_SVG: () => '', CHEV_SVG: '', readyGen: 0, structuredClone,
        api: { saveSettings: async patch => saved.push(patch), disk: async () => listing },
        esc: String, plural: (n, w) => `${n} ${w}`, diskCalls: () => [{ name: 'disk', args: {}, run: async () => listing }], takeReady() {}, markReady() {}, keepPage() {}, answerOf() {},
        cardFor: f => f.key, thumbObserver: { observe() {}, unobserve() {} }, watchMore() {}, showEmpty() {}, paintLegend() {}, paintLibView() {}, prepareScopes() {}, runSearch() {}, paintStar() {},
        showMenu: (e, ...children) => menus.push(children), mi: (label, run) => ({ label, run }), h: () => ({}), setTimeout: fn => (fn(), 0), clearTimeout() {}, addEventListener() {}, removeEventListener() {} };
    vm.createContext(context);
    vm.runInContext(cut(APP, '    const PIN_SVG', '    function diskFolderMenu(') + cut(APP, '    const dirOf = el', '    function diskMenu('), context);
    return { $, state, menus, saved, listing, context, run: code => vm.runInContext(code, context) };
}

test('C2: a new sort order repaints the files, and loading more then shows each file once', async () => {
    const files = Array.from({ length: 150 }, (_, i) => ({ key: `f${i}`, name: `f${i}`, mtime: i }));
    const d = disk({ files });
    await d.run('paintDisk(1)');
    const sort = label => {
        d.$('#diskSort').listeners.click({ currentTarget: { getBoundingClientRect: () => ({}) } });
        d.menus.at(-1).find(m => m.label === label).run();
        return tick();
    };
    for (const [label, first] of [['Date modified', 'f0'], ['Descending', 'f149']]) {
        await sort(label);
        assert.equal(d.state.items[0].key, first, label);
    }
    d.state.page = 2;
    await d.run('paintDisk(1, true)');
    const shown = d.$('#grid').children; // the cards: the repaint's page, then the appended one
    assert.equal(new Set(shown).size, shown.length, 'no file twice');
    assert.deepEqual(Array.from(d.state.items, f => f.key), [...files].reverse().map(f => f.key));
});

const row = (path, depth, kids, parent = null) => ({ path, name: path.split('\\').pop(), depth, kids, parent, count: 1 });

test('T2: open folders that are gone leave the saved list; an unplugged drive and a filtered tree keep theirs', async () => {
    const tree = [row('D:\\m', 0, 1), row('D:\\m\\a', 1, 0, 'D:\\m'), row('E:\\usb', 0, 0)];
    const open = ['D:\\m', 'd:\\M\\a\\', 'D:\\m\\gone', 'D:\\m\\gone\\deeper', 'E:\\usb\\clips'];
    const d = disk({ tree, folderUi: { open } });
    d.run("disk.filter = 'a'");
    await d.run('paintDisk(1)');
    assert.deepEqual(d.run('diskUi().open'), open, 'filtered');
    d.run("disk.filter = ''");
    await d.run('paintDisk(1)');
    assert.deepEqual([...d.run('diskUi().open')], ['D:\\m', 'd:\\M\\a\\', 'E:\\usb\\clips']);
    assert.equal(d.run("isOpenDir('D:\\\\m\\\\A')"), true, 'case and a trailing slash do not matter');
});

test('C3: a page of results loading meanwhile does not leave an opened group on Loading', async () => {
    const wait = gate();
    const group = { key: 'g', playlist: {} }, card = { classList: { add() {} } };
    let rendered = 0;
    const state = { reqId: 1, items: [group] };
    const context = { state, LV, itemByKey: () => group, closeEditPanel() {}, placeEditPanel() {}, cardTitle: () => 'G', groupWord: () => 'album',
        h: () => element(), renderEditPanel: () => rendered++, editOpen: null,
        api: { openPlaylist: async () => { await wait.wait; return { items: [{ key: 'm' }] }; } } };
    vm.createContext(context);
    vm.runInContext(cut(APP, '    async function openEditPanel(', '    function renderEditPanel('), context);
    const opening = context.openEditPanel('g', card, { scroll: false });
    state.reqId = 2;
    state.items = [...state.items, { key: 'more' }];
    wait.open();
    await opening;
    assert.equal(rendered, 1);
    assert.deepEqual(state.items.map(i => i.key), ['g', 'm', 'more']);
});

test('C7: ending a preview keeps what was saved meanwhile', () => {
    const state = { settings: { gifTab: 'on', other: 1 } };
    const context = { state, buildTabs() {}, syncControls() {}, paintMusicTitles() {}, ctx: {}, form: element() };
    vm.createContext(context);
    vm.runInContext(cut(SETTINGS, '    // Hover or focus a choice', '    function paintLibraryStorage('), context);
    context.previewSetting('gifTab', 'off');
    context.endPreview();
    assert.equal(state.settings.gifTab, 'on', 'a plain preview goes back');
    context.previewSetting('gifTab', 'off');
    state.settings = { gifTab: 'saved', other: 2 }; // the click's save answered while another choice was tried
    context.endPreview();
    assert.deepEqual(state.settings, { gifTab: 'saved', other: 2 });
});

function keys({ paint = () => {} } = {}) {
    const searches = [], toasts = [], painted = [];
    const state = { site: 'all', sources: [{ name: 'pixabay', keySetting: 'pixabayKey' }], settings: { pixabayKey: 'k' } };
    const input = { value: 'k' };
    const row = { src: state.sources[0], input, entry: { revision: 0, dirty: false }, enableRevision: 0 };
    const fields = new Map();
    const context = { state, credentialFields: fields, credentialRows: new Map([['x', row]]), fieldBaseline: new Map(), disableRevision: new Map(), keyTested: new Map(),
        siteUsable: n => !!state.settings.pixabayKey && n === 'pixabay', credentialValue: () => state.settings.pixabayKey, buildTabs: () => { paint(); painted.push('tabs'); }, syncControls() {}, paintSites() {}, paintKeyReminder() {}, paintChanged() {},
        runSearch: () => searches.push(1), runKeyTest: async () => ({ ok: true }), sourceConnection() {}, flashSaved() {}, toast: m => toasts.push(m), $: () => element(),
        saveSettings: async patch => ({ ...state.settings, ...patch() }), document: { dispatchEvent() {} }, Event: class {}, clearTimeout };
    vm.createContext(context);
    vm.runInContext('let credentialTimer = 0, credentialWriting = Promise.resolve();\n' + cut(SETTINGS, '    // The sites a search can use', '    function credentialState(')
        + cut(SETTINGS, '    // Remote checks require', '    // A reminder above'), context);
    const type = value => { input.value = value; fields.set('pixabay', { input, setting: 'pixabayKey', revision: 1, dirty: true, invalidate() {} }); return context.flushCredentials(); };
    return { context, searches, toasts, painted, input, type };
}

test('C8: a key check reloads nothing; a changed key does', async () => {
    const f = keys();
    await f.context.checkKey(f.input);
    assert.equal(f.searches.length, 0);
    assert.equal(f.painted.length, 1, 'the tabs still repaint');
    await f.type('new');
    assert.equal(f.searches.length, 1);
    await f.type('new');
    assert.equal(f.searches.length, 1, 'the same key again');
});

test('C9: a repaint that throws after a key save does not block the next save, and is shown', async () => {
    let broken = true;
    const f = keys({ paint: () => { if (broken) { broken = false; throw new Error('paint broke'); } } });
    await f.type('one');
    assert.deepEqual(f.toasts, ['paint broke']);
    assert.equal(await f.type('two'), true);
});

test('C9: a throwing repaint does not block later settings saves', async () => {
    const toasts = [], state = { settings: { a: 1 } };
    let value = 2, broken = true;
    const context = { state, form: { elements: [] }, flushCredentials: async () => true, collectSettings: () => ({ a: value }), toast: m => toasts.push(m), flashSaved() {}, fieldBaseline: new Map(), $: () => element(),
        saveSettings: async patch => ({ ...state.settings, ...patch }), applyEffects: () => { if (broken) { broken = false; throw new Error('paint broke'); } } };
    vm.createContext(context);
    vm.runInContext(cut(SETTINGS, '    let applying = ', '    // What a saved change repaints'), context);
    await context.applySettings().catch(() => {});
    value = 3;
    assert.equal(await context.applySettings(), true);
    assert.equal(state.settings.a, 3);
    assert.deepEqual(toasts, ['paint broke']);
});

test('C9: a preview that cannot close does not block the next preview', async () => {
    const toasts = [], drawn = [], asked = [];
    let down = true;
    const context = { h: () => ({}), document: { querySelector: () => null }, toast: m => toasts.push(m), previewWanted: null, previewShown: null, previewQueue: Promise.resolve(),
        previewIds: new Set(), previewKeep: null, previewBase: null, previewOpened: [], franchiseOpen: new Set(), shutPreviewOpened() {}, changedBy: () => new Set(), manualChoices: { groups: [] },
        $: () => ({ getBoundingClientRect: () => ({ left: 0, width: 0, bottom: 0 }), scrollIntoView() {} }), refreshManualView: async () => { if (down) throw new Error('view broke'); drawn.push(1); },
        api: { draftPreview: async () => asked.push(1), groupEditChoices: async () => ({ groups: [] }), draftPreviewEnd: async () => {} } };
    context.document.body = { append() {} };
    vm.createContext(context);
    vm.runInContext(cut(APP, '    // Shows the library as a menu row would leave it', '    function openDropMenu('), context);
    await context.showPreview({ steps: [] }).catch(() => {});
    down = false;
    await context.showPreview({ steps: [] });
    assert.equal(asked.length, 2, 'the second preview is drawn');
    assert.ok(drawn.length);
    assert.deepEqual(toasts, ['view broke']);
});

test('C10: starring picked clips saves once and reloads the open collection once', async () => {
    const calls = [], reloads = [], menus = [];
    const list = [{ id: 'c1', name: 'N', keys: [] }];
    const state = { collections: list, site: 'collections', collection: 'c1' };
    const context = { state, basket: { sel: { keys: ['a', 'b', 'c'] } }, api: { collect: async (...args) => { calls.push(args); return list; } }, toast() {}, plural: () => '', paintCollBar() {},
        runSearch: () => reloads.push(1), closeCardMenu() {}, $: () => ({ hidden: true }), h: (tag, attrs) => attrs, nameField() {}, icon() {}, showMenu: (e, ...c) => menus.push(c.flat().filter(Boolean)),
        openMenu() {}, placeMenu() {}, CSS: { escape: String }, document: { querySelector: () => null } };
    vm.createContext(context);
    vm.runInContext(cut(APP, '    function openBasketCollectMenu(', '    // Esc empties the basket') + cut(APP, '    function afterCollect(', '    function openCollection('), context);
    const items = [];
    context.showMenu = context.openMenu = (...args) => items.push(...args.flat(3));
    context.$ = () => ({ hidden: true, replaceChildren: (...c) => items.push(...c), getBoundingClientRect: () => ({}) });
    context.openBasketCollectMenu({ currentTarget: { getBoundingClientRect: () => ({}) }, stopPropagation() {} });
    await items.find(i => i && i.role === 'menuitem').onclick();
    await tick();
    assert.equal(calls.length, 1);
    assert.deepEqual([...calls[0][1]], ['a', 'b', 'c']);
    assert.equal(reloads.length, 1);
});

test('C11: a drop whose Undo failed can be undone again', async () => {
    const revisions = [];
    let fail = true;
    const context = { justAdded: null, toast() {}, state: {}, document: { querySelectorAll: () => [] }, manualChoices: null, refreshManualView: async () => {},
        api: { undoDrop: async ({ revision }) => { revisions.push(revision); if (fail) { fail = false; throw new Error('busy'); } return {}; }, groupEditChoices: async () => ({}) } };
    vm.createContext(context);
    vm.runInContext('let lastDrop = 7;\n' + cut(APP, '    async function undoLastDrop(', '    // Ctrl+Z outside Edit library'), context);
    for (let i = 0; i < 3; i++) await context.undoLastDrop();
    assert.deepEqual(revisions, [7, 7]);
});

test('C11: Done says why when the draft cannot be read, and saves nothing', async () => {
    const toasts = [];
    const context = { editBusy: false, settleRename: async () => true, editQueue: Promise.resolve(), toast: m => toasts.push(m), $: () => element(),
        api: { draftState: async () => { throw new Error('no draft.'); }, draftSave: async () => assert.fail('saved') } };
    vm.createContext(context);
    vm.runInContext(cut(APP, '    async function doneEdit(', '    // Also answers a window close'), context);
    assert.equal(await context.doneEdit(), false);
    assert.match(toasts[0], /no draft\./);
    assert.equal(context.editBusy, false);
});

test('C11: one Save of Group details is one step, the cover saved just before included', async () => {
    const calls = [];
    let revision = 4;
    const context = { editMode: true, serial: run => run(), guardDrop() {}, refreshManualView: async () => {}, editDone() {}, applyGroupEdit: async edit => calls.push(edit),
        api: { groupEditChoices: async () => ({ revision }), editSteps: async (steps, options) => calls.push({ steps: steps.length, ...options }) } };
    vm.createContext(context);
    vm.runInContext(cut(APP, '    // One Save of Group details', '    function redoGroupEdit('), context);
    const edits = [{ action: 'rename' }, { action: 'details' }];
    await context.applyDetails(edits, 3);
    await context.applyDetails(edits, undefined);
    await context.applyDetails(edits, 4); // the same picture again made no step: nothing to join
    assert.deepEqual(JSON.parse(JSON.stringify(calls)), [true, false, false].map(fold => ({ steps: 2, revision: 4, fold })));
});

test('T1: Pick all builds the selection once, with the same keys, order and anchor', () => {
    const state = { items: [{ key: 'b' }, { key: 'c' }, { key: 'd' }] }, set = [];
    const context = { state, Sel, basket: { sel: { keys: ['a', 'c'], anchor: 'a' } }, editMode: false, setBasket: sel => set.push(sel) };
    vm.createContext(context);
    vm.runInContext(cut(APP, '    function pickAllShown(', "    document.addEventListener('keydown'"), context);
    context.Sel = { ...Sel, click: () => assert.fail('one selection per clip') };
    context.pickAllShown();
    assert.deepEqual(JSON.parse(JSON.stringify(set)), [{ keys: ['a', 'c', 'b', 'd'], anchor: 'd' }]);
});
