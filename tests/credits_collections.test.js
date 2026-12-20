const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Library } = require('../plugin/core/library');
const { format, STYLES, groupCredits } = require('../plugin/core/credits');
const { tempSettings } = require('./helpers');

test('Credits copy only the chosen scope, clear stale results and distinguish empty from failed reads', async () => {
    const src = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const nodes = {}, copied = [], list = ['Timeline clip', 'Other clip'].map((title, i) => ({ title, license: 'CC0', onTimeline: !i }));
    const $ = id => nodes[id] ||= {
        addEventListener(_, fn) { this.click = fn; }, showModal() { this.open = true; },
        replaceChildren(...children) { this.children = children; },
    };
    let read = async () => ({ list: [] });
    const ctx = { $, window: { StockCredits: require('../plugin/core/credits') }, state: { settings: { creditsStyle: 'plain' } },
        h: (_, attrs) => attrs, toast() {}, api: { timelineCredits: scope => scope === 'library' ? { list } : read(), copyText: text => copied.push(text) } };
    vm.runInNewContext(src.slice(src.indexOf('const Credits = window.StockCredits'), src.indexOf('// ---------- updates ----------')), ctx);
    const copy = $('#creditsCopyAll'), toggle = $('#creditsScope'), open = $('#creditsBtn').click;
    await open();
    assert.match($('#creditsBody').children[0].text, /No Library clips/);
    assert.ok(copy.disabled);
    await toggle.onclick();
    await copy.click();
    assert.match(copied[0], /Other clip/);
    read = async () => { throw new Error('Host busy'); };
    await toggle.onclick();
    assert.match($('#creditsBody').children[0].text, /Host busy/);
    assert.ok(copy.disabled);
    await copy.click();
    assert.equal(copied.length, 1);
    let finish;
    read = () => new Promise(resolve => { finish = resolve; });
    const slow = open();
    await toggle.onclick();
    finish({ list: [] });
    await slow;
    assert.ok(!copy.disabled);
    read = async () => ({ list });
    await toggle.onclick();
    await copy.click();
    assert.match(copied[1], /Timeline clip/);
    assert.doesNotMatch(copied[1], /Other clip/);
});

test('Collections has a scope button and removing a checked item requires confirmation', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    const from = source.indexOf('    function collectionMenuItems(');
    const to = source.indexOf('    function afterCollect(', from);
    const item = { key: 'song', title: 'Theme' };
    const collection = { id: 'favorites', name: 'Favorites', keys: [] };
    const calls = [];
    let confirmation;
    const context = {
        state: { collections: [collection] }, h: (tag, attrs) => attrs, icon() {}, closeCardMenu() {}, toast() {}, afterCollect() {},
        editDialogs: { frame: options => { confirmation = options; return { dlg: { querySelector() {} }, show() {} }; } },
        api: { collect: async (id, key, on) => {
            calls.push([id, key, on]);
            collection.keys = on ? [key] : [];
            return [collection];
        } },
    };
    const menu = vm.runInNewContext(`${source.slice(from, to)}\ncollectionMenuItems;`, context);
    const check = () => menu(item).find(row => row.role === 'menuitemcheckbox');
    await check().onclick();
    assert.deepStrictEqual(calls, [['favorites', 'song', true]]);
    assert.strictEqual(check()['aria-checked'], 'true');
    check().onclick();
    assert.deepStrictEqual(calls, [['favorites', 'song', true]]);
    assert.strictEqual(confirmation.title, 'Remove from collection?');
    await confirmation.onOk();
    assert.deepStrictEqual(calls, [['favorites', 'song', true], ['favorites', 'song', false]]);
    assert.strictEqual(check()['aria-checked'], 'false');
    assert.match(html, /id="scopeTabs"[\s\S]*?data-scope="collections"[^>]*aria-label="Collections"[^>]*>[\s\S]*?#i-star[\s\S]*?<\/button>/);
});

const CLIPS = [
    { title: 'Thunder 01', author: 'Jo', site: 'Wikimedia Commons', license: 'CC BY-SA 4.0', link: 'https://commons.example/t', credit: true },
    { title: 'Sky', author: 'Ana', site: 'Pexels', license: 'Pexels License', link: 'https://pexels.example/1', credit: false },
    { title: 'Sea', author: 'Ana', site: 'Pexels', license: 'Pexels License', link: 'https://pexels.example/2', credit: false },
    { title: 'Piano', author: 'Marta', site: 'Pixabay', license: 'Pixabay Content License', link: 'https://pixabay.example/p', credit: true, usage: 'Music by Marta from Pixabay' },
];

test('credits: YouTube block has a heading and one line per clip, grouped by site', () => {
    assert.deepStrictEqual(Object.keys(STYLES), ['youtube', 'endcard', 'lines']);
    assert.strictEqual(format(CLIPS, 'youtube'), [
        'Credits', '',
        'Pexels',
        '- "Sky" by Ana – Pexels License – https://pexels.example/1',
        '- "Sea" by Ana – Pexels License – https://pexels.example/2',
        '',
        'Pixabay',
        '- Music by Marta from Pixabay',
        '',
        'Wikimedia Commons',
        '- "Thunder 01" by Jo – CC BY-SA 4.0 – https://commons.example/t',
    ].join('\n'));
});

test('credits: end card lists each name once per site, no links; plain lines keep the old format', () => {
    assert.strictEqual(format(CLIPS, 'endcard'), 'Pexels: Ana\nPixabay: Marta\nWikimedia Commons: Jo');
    assert.strictEqual(format([{ site: 'NASA', title: 'x' }], 'endcard'), 'NASA');
    const lines = format(CLIPS, 'lines').split('\n');
    assert.strictEqual(lines[0], '"Thunder 01" by Jo (Wikimedia Commons), CC BY-SA 4.0 – https://commons.example/t');
    assert.strictEqual(lines[3], 'Music by Marta from Pixabay'); // the site's own text replaces the line
    assert.strictEqual(format([], 'youtube'), '');
});

function asset(id, extra = {}) {
    return { key: `pexels:video:${id}`, source: 'pexels', id, kind: 'video', title: `clip ${id}`, tags: 'sky', author: 'Ana', license: 'Pexels License', variants: [{ quality: '720p', url: `https://x/${id}.mp4` }], ...extra };
}

test('collections: create, star, rename, remove and delete, kept in the library index', () => {
    const lib = new Library(tempSettings());
    const a = lib.createCollection('  Project X   b-roll ');
    assert.strictEqual(lib.createCollection('project x b-roll'), a, 'same name (any case) gives the same collection');
    const b = lib.createCollection('whooshes');
    lib.addToCollection(a, asset('1', { downloaded: '720p', localFile: 'C:/x.mp4' }));
    lib.addToCollection(a, asset('2'));
    lib.addToCollection(a, asset('1', { title: 'clip 1 renamed' })); // already there: refreshed, keeps its place
    lib.addToCollection(b, asset('2'));

    assert.deepStrictEqual(lib.collections(), [
        { id: a, name: 'Project X b-roll', keys: ['pexels:video:1', 'pexels:video:2'] },
        { id: b, name: 'whooshes', keys: ['pexels:video:2'] },
    ]);
    const items = lib.collectionItems(a);
    assert.deepStrictEqual(items.map(i => i.title), ['clip 1 renamed', 'clip 2']);
    assert.strictEqual(items[0].variants[0].url, 'https://x/1.mp4', 'the whole asset is kept, to show and add without searching');
    assert.strictEqual(items[0].downloaded, undefined, 'panel-only flags are not stored');
    assert.deepStrictEqual(lib.collectionItems(a, { query: 'renamed' }).map(i => i.key), ['pexels:video:1']);

    assert.throws(() => lib.renameCollection(b, 'PROJECT X B-ROLL'), /already/);
    assert.throws(() => lib.createCollection('   '), /name/);
    lib.renameCollection(b, 'Whooshes & hits');
    lib.removeFromCollection(a, 'pexels:video:1');
    lib.deleteCollection(a);
    assert.deepStrictEqual(lib.collections(), [{ id: b, name: 'Whooshes & hits', keys: ['pexels:video:2'] }]);
    assert.throws(() => lib.addToCollection(a, asset('3')), /no longer exists/);

    // A second copy of the panel (same library folder) sees the same collections.
    assert.deepStrictEqual(new Library(lib.settings).collections(), lib.collections());
});

test('groupCredits: timeline clips first, needs before free, counts per section', () => {
    const list = [
        { title: 'a', credit: false, onTimeline: false },
        { title: 'b', credit: true, onTimeline: true },
        { title: 'c', credit: false, onTimeline: true },
        { title: 'd', credit: true, onTimeline: false },
    ];
    const g = groupCredits(list);
    assert.strictEqual(g.hasTimeline, true);
    assert.deepStrictEqual(g.timeline.needs.map(c => c.title), ['b']);
    assert.deepStrictEqual(g.timeline.free.map(c => c.title), ['c']);
    assert.deepStrictEqual(g.rest.needs.map(c => c.title), ['d']);
    assert.deepStrictEqual(g.rest.free.map(c => c.title), ['a']);
});

test('groupCredits: no timeline clips gives hasTimeline false; empty list gives empty sections', () => {
    const g = groupCredits([{ title: 'a', credit: true }]);
    assert.strictEqual(g.hasTimeline, false);
    assert.strictEqual(g.rest.needs.length, 1);
    const e = groupCredits([]);
    assert.deepStrictEqual([e.hasTimeline, e.timeline.needs, e.timeline.free, e.rest.needs, e.rest.free], [false, [], [], [], []]);
});

test('credits: buckets split clips into needs credit, check the rights and no credit needed', () => {
    const { bucketCredits } = require('../plugin/core/credits');
    const list = [
        { title: 'A', credit: true, license: 'CC BY' },
        { title: 'B', credit: false, license: 'Pexels License' },
        { title: 'C', credit: false, license: '' },
        { title: 'D', credit: false },
        { title: 'E', credit: true, license: '' },
    ];
    const b = bucketCredits(list);
    assert.deepStrictEqual(b.needs.map(c => c.title), ['A', 'E']);
    assert.deepStrictEqual(b.rights.map(c => c.title), ['C', 'D']);
    assert.deepStrictEqual(b.free.map(c => c.title), ['B']);
    assert.strictEqual(bucketCredits(null).needs.length, 0);
});
