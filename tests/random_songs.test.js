// "Random songs" on a franchise: the side panel lists tracks from all its albums and leaves nothing behind.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const from = source.indexOf('    const albumPanel = {'), to = source.indexOf("    document.addEventListener('keydown'", from);
    const menuFrom = source.indexOf('    function bandMenu('), menuTo = source.indexOf('    // Back to the results', menuFrom);
    const paletteFrom = source.indexOf('    const Act = window.StockActions;'), paletteTo = source.indexOf('    const inEditScope', paletteFrom);
    const coverFrom = source.indexOf('    async function coverMenu('), coverTo = source.indexOf('    async function refreshEditActions', coverFrom);
    assert.ok(from > 0 && to > from, 'markers found');
    const el = () => ({ hidden: true, children: [], classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, append(...c) { this.children.push(...c); }, replaceChildren(...c) { this.children = c; }, get firstChild() { return { replaceWith: node => { this.children[0] = node; } }; }, querySelectorAll: () => [] });
    const panel = el(), grid = el();
    const album = n => ({ key: 'al' + n, playlist: { count: 20 } });
    const lists = { fr: [album(1), album(2)] };
    for (const n of [1, 2]) lists['al' + n] = Array.from({ length: 24 }, (_, i) => ({ key: `t${n}-${i}`, title: 'x' }));
    const franchise = { key: 'fr', title: 'Danganronpa' }, rows = [], opened = [], menu = [];
    const context = {
        state: { kind: 'music', items: [franchise] }, inlineCache: new Map(), LV: require('../plugin/core/libraryview'),
        api: { openPlaylist: async key => { opened.push(key); return { items: lists[key] }; } }, browseVisible: x => x,
        $: s => (s === '#albumPanel' ? panel : grid), h: (tag, attrs, ...children) => Object.assign(el(), { attrs, children }), icon: id => id, coverEl: item => Object.assign(el(), { key: item.key }), bandThumbs: () => [], cardTitle: i => i.title, GROUP_LABEL: {}, trackWord: n => `${n} tracks`, groupWord: () => 'album',
        franchiseOf: () => franchise, strkNode: item => { rows.push(item.key); return {}; }, stopHover() {}, fetchAllAhead() {}, fillLengths() {},
        franchiseOpen: new Set(), showMenu: (e, ...entries) => menu.splice(0, menu.length, ...entries), closeCardMenu() {}, Shortcuts: { binding() {} },
        window: { StockActions: require('../plugin/core/actions') }, listView: null, listStack: [],
        SITE_LABEL: { folders: 'Library' }, KIND_LABEL: { music: 'Music' }, cap: x => x, looseLabel: () => 'Albums',
        panelTracks: new Map(), itemByKey: key => context.state.items.find(item => item.key === key),
        mi: (label, run) => ({ label, run }), keyOf() {}, canRandomize: () => false,
    };
    vm.runInNewContext(`${source.slice(from, to)}\n${source.slice(menuFrom, menuTo)}\n${source.slice(paletteFrom, paletteTo)}\n${source.slice(coverFrom, coverTo)}\nthis.out = { actions, bandMenu, coverMenu, openRandomSongs, closeAlbumPanel };`, context);
    return { context, franchise, rows, opened, lists, menu, panel };
}

test('Random songs shows 30 tracks from a franchise\'s albums, and closing removes them all', async () => {
    const { context, franchise, rows, panel } = setup();
    await context.out.openRandomSongs(franchise);
    assert.equal(panel.children[0].children[0].children[0].attrs.class, 'fr-thumb');
    assert.equal(rows.length, 30);
    assert.equal(new Set(rows).size, 30);
    assert.equal(context.state.items.length, 32); // franchise, the stand-in, 30 tracks
    await context.out.openRandomSongs(franchise); // a second click draws a new list instead of closing
    assert.equal(rows.length, 60);
    assert.equal(context.state.items.length, 32);
    context.out.closeAlbumPanel();
    assert.deepEqual(context.state.items.map(i => i.key), ['fr']);
});

test('Ctrl+K List random songs shows sampled tracks beside the current results with a shuffle cover', async () => {
    const { context, rows, panel } = setup();
    const shared = { key: 'shared', kind: 'audio' };
    const newTrack = { key: 'new', kind: 'audio' };
    context.state.items.push(shared);
    context.state.filters = {};
    context.searchParams = () => ({});
    context.api.randomItems = async () => ({ items: [newTrack, shared], total: 25 });
    context.openListView = () => assert.fail('Music picks should open in the side panel');
    const ctx = { kind: 'music', scope: 'folders', site: 'folders', query: '' };
    const [match] = context.out.actions.match('random songs 2', ctx);
    await match.action.run(ctx, match.arg);
    assert.deepEqual(rows, ['new', 'shared']);
    assert.equal(panel.hidden, false);
    assert.deepEqual(panel.children[0].children[0].children, ['shuffle']);
    assert.deepEqual(context.state.items.map(i => i.key), ['fr', 'shared']);
    assert.deepEqual([...context.panelTracks.keys()], ['new', 'shared']);
    context.out.closeAlbumPanel();
    assert.equal(panel.hidden, true);
    assert.equal(context.panelTracks.size, 0);
    assert.deepEqual(context.state.items.map(i => i.key), ['fr', 'shared']);
});

test('Random songs on an album picks up to 20 tracks only from that album and uses its cover', async () => {
    const { context, franchise, rows, opened, lists, menu, panel } = setup();
    const album = { ...lists.fr[1], title: 'Soundtrack', kind: 'audio', category: 'music', group: { id: 'album' } };
    context.state.items.push(album);
    await context.out.coverMenu({ stopPropagation() {} }, album);
    const command = menu.find(entry => entry?.label === 'Random songs');
    assert.ok(command);
    await command.run();
    assert.deepEqual(opened, [album.key]);
    assert.equal(rows.length, 20);
    assert.equal(new Set(rows).size, 20);
    assert.ok(rows.every(key => lists[album.key].some(track => track.key === key)));
    assert.equal(panel.children[0].children[0].key, album.key);
    context.out.closeAlbumPanel();
    assert.deepEqual(context.state.items.map(i => i.key), ['fr', album.key]);
    context.out.bandMenu({}, franchise);
    assert.ok(!menu.some(entry => entry?.children[0]?.attrs.text === 'Random album'));
});
