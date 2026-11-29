// "Random songs" on a franchise: the side panel lists tracks from all its albums and leaves nothing behind.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('Random songs shows 30 tracks from a franchise\'s albums, and closing removes them all', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const from = source.indexOf('    const albumPanel = {'), to = source.indexOf("    document.addEventListener('keydown'", from);
    assert.ok(from > 0 && to > from, 'markers found');
    const el = () => ({ hidden: true, children: [], replaceChildren(...c) { this.children = c; }, get firstChild() { return { replaceWith() {} }; }, querySelectorAll: () => [] });
    const panel = el(), grid = el();
    const album = n => ({ key: 'al' + n, playlist: { count: 20 } });
    const lists = { fr: [album(1), album(2)] };
    for (const n of [1, 2]) lists['al' + n] = Array.from({ length: 20 }, (_, i) => ({ key: `t${n}-${i}`, title: 'x' }));
    const franchise = { key: 'fr', title: 'Danganronpa' }, rows = [];
    const context = {
        state: { kind: 'music', items: [franchise] }, inlineCache: new Map(), LV: require('../plugin/core/libraryview'),
        api: { openPlaylist: async key => ({ items: lists[key] }) }, browseVisible: x => x,
        $: s => (s === '#albumPanel' ? panel : grid), h: el, icon() {}, coverEl() {}, bandThumbs: () => [], cardTitle: i => i.title, GROUP_LABEL: {}, trackWord: n => `${n} tracks`, groupWord: () => 'album',
        franchiseOf: () => franchise, strkNode: item => { rows.push(item.key); return {}; }, stopHover() {}, fetchAllAhead() {}, fillLengths() {},
    };
    vm.runInNewContext(`${source.slice(from, to)}\nthis.out = { openRandomSongs, closeAlbumPanel };`, context);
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
