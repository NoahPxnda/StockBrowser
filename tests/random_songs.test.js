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
    assert.ok(from > 0 && to > from, 'markers found');
    const el = () => ({ hidden: true, children: [], replaceChildren(...c) { this.children = c; }, get firstChild() { return { replaceWith() {} }; }, querySelectorAll: () => [] });
    const panel = el(), grid = el();
    const album = n => ({ key: 'al' + n, playlist: { count: 20 } });
    const lists = { fr: [album(1), album(2)] };
    for (const n of [1, 2]) lists['al' + n] = Array.from({ length: 20 }, (_, i) => ({ key: `t${n}-${i}`, title: 'x' }));
    const franchise = { key: 'fr', title: 'Danganronpa' }, rows = [], opened = [], menu = [];
    const context = {
        state: { kind: 'music', items: [franchise] }, inlineCache: new Map(), LV: require('../plugin/core/libraryview'),
        api: { openPlaylist: async key => { opened.push(key); return { items: lists[key] }; } }, browseVisible: x => x,
        $: s => (s === '#albumPanel' ? panel : grid), h: (tag, attrs, ...children) => Object.assign(el(), { attrs, children }), icon() {}, coverEl() {}, bandThumbs: () => [], cardTitle: i => i.title, GROUP_LABEL: {}, trackWord: n => `${n} tracks`, groupWord: () => 'album',
        franchiseOf: () => franchise, strkNode: item => { rows.push(item.key); return {}; }, stopHover() {}, fetchAllAhead() {}, fillLengths() {},
        franchiseOpen: new Set(), showMenu: (e, ...entries) => menu.splice(0, menu.length, ...entries), closeCardMenu() {}, Shortcuts: { binding() {} },
    };
    vm.runInNewContext(`${source.slice(from, to)}\n${source.slice(menuFrom, menuTo)}\nthis.out = { bandMenu, openRandomSongs, closeAlbumPanel };`, context);
    return { context, franchise, rows, opened, lists, menu, panel };
}

test('Random songs shows 30 tracks from a franchise\'s albums, and closing removes them all', async () => {
    const { context, franchise, rows } = setup();
    await context.out.openRandomSongs(franchise);
    assert.equal(rows.length, 30);
    assert.equal(new Set(rows).size, 30);
    assert.equal(context.state.items.length, 32); // franchise, the stand-in, 30 tracks
    await context.out.openRandomSongs(franchise); // a second click draws a new list instead of closing
    assert.equal(rows.length, 60);
    assert.equal(context.state.items.length, 32);
    context.out.closeAlbumPanel();
    assert.deepEqual(context.state.items.map(i => i.key), ['fr']);
});

test('Random album opens a whole visible album from the franchise menu', async () => {
    const { context, franchise, rows, opened, lists, menu, panel } = setup();
    const albums = lists.fr.map((album, n) => ({ ...album, sectionId: String(n), inlineOf: franchise.key }));
    context.state.items.push(...albums,
        { key: 'hidden', playlist: {}, group: { hidden: true }, inlineOf: franchise.key },
        { key: 'loose', playlist: {} },
        { key: 'track', inlineOf: franchise.key });

    context.out.bandMenu({}, franchise);
    const randomAlbum = menu.find(entry => entry.children[0]?.attrs.text === 'Random album');
    assert.ok(randomAlbum);
    await randomAlbum.attrs.onclick();
    assert.ok(albums.some(album => album.key === opened[0]));
    assert.deepEqual(rows, lists[opened[0]].map(track => track.key));

    await randomAlbum.attrs.onclick();
    assert.ok(albums.some(album => album.key === opened[1]));
    assert.notEqual(opened[1], opened[0]);
    assert.deepEqual(rows.slice(20), lists[opened[1]].map(track => track.key));
    assert.equal(panel.hidden, false);

    context.state.kind = 'video';
    context.out.bandMenu({}, franchise);
    assert.ok(!menu.some(entry => entry.children[0]?.attrs.text === 'Random album'));
});
