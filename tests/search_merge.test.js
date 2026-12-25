const test = require('node:test');
const assert = require('node:assert/strict');
const { Searcher } = require('../plugin/core/search');
const { tempSettings } = require('./helpers');

function fake(byKind) {
    const s = new Searcher(tempSettings({}), async () => { throw new Error('no network'); });
    const calls = [];
    s.searchKind = async args => {
        calls.push(args.kind);
        return { items: [], errors: [], hasMore: false, exhausted: [], totals: {}, hidden: 0, duplicates: 0, missingKeys: [], ...byKind[args.kind] };
    };
    return { s, calls };
}
const item = (key) => ({ key });

test('alsoKinds runs one search per kind and interleaves the results', async () => {
    const { s, calls } = fake({
        image: { items: [item('i1'), item('i2')], hasMore: false, exhausted: ['pexels'] },
        texture: { items: [item('t1'), item('t2')], hasMore: true, exhausted: ['pexels'], errors: [{ source: 'x', message: 'bad' }] },
    });
    const r = await s.search({ kind: 'image', query: 'wood', alsoKinds: ['texture'] });
    assert.deepEqual(calls.sort(), ['image', 'texture']);
    assert.deepEqual(r.items.map(a => a.key), ['i1', 't1', 'i2', 't2']);
    assert.equal(r.hasMore, true);
    assert.equal(r.errors.length, 1);
});

test('without alsoKinds the result is the plain search', async () => {
    const { s, calls } = fake({ image: { items: [item('i1')] } });
    const r = await s.search({ kind: 'image', query: 'wood' });
    assert.deepEqual(calls, ['image']);
    assert.deepEqual(r.items.map(a => a.key), ['i1']);
});

// GIFs inside Image: on All, a GIF-only site is asked too; its Image half is unsupported, its GIF half shows.
test('a site that offers only a merged kind still returns that kind', async () => {
    const { s } = fake({ image: { unsupported: 'GIPHY offers no images.' }, gif: { items: [item('g1')], hasMore: true } });
    const r = await s.search({ kind: 'image', site: 'giphy', alsoKinds: ['gif'] });
    assert.deepEqual([r.items.map(a => a.key), r.unsupported, r.hasMore], [['g1'], undefined, true]);
});

test('merged search keeps totals and exhaustion for sites supporting only one kind', async () => {
    const { s } = fake({
        image: { totals: { photos: 5, both: 3 }, exhausted: ['photos', 'both'] },
        gif: { totals: { gifs: 7, both: 2 }, exhausted: ['gifs'], hasMore: true },
    });
    const result = await s.search({ kind: 'image', alsoKinds: ['gif'] });
    assert.deepEqual(result.totals, { photos: 5, both: 5, gifs: 7 });
    assert.deepEqual(result.exhausted.sort(), ['gifs', 'photos']);
});

test('a filtered search returns what the filters hid, in the order of the sites', async () => {
    const s = new Searcher(tempSettings({}), async () => { throw new Error('no network'); });
    const video = (key, height, extra) => ({ key, kind: 'video', source: key[0], width: height * 2, height, ...extra });
    const answers = { a: [video('a1', 720), video('a2', 2160), video('same', 720), video('both', 2160)], b: [video('b1', 720), video('same', 720), video('both', 720)] };
    s.sourcesFor = () => ['a', 'b'];
    s.searchOne = async n => ({ items: answers[n], hasMore: false });
    const r = await s.search({ kind: 'video', filters: { minQuality: '4k' } });
    assert.deepEqual(r.items.map(a => a.key), ['a2', 'both']);
    assert.deepEqual(r.hiddenItems.map(a => a.key), ['a1', 'b1', 'same']);
});

test('music sorted out under Sound is not hidden by the filters', async () => {
    const s = new Searcher(tempSettings({}), async () => { throw new Error('no network'); });
    s.sourcesFor = () => ['a'];
    s.searchOne = async () => ({ items: [{ key: 'song', kind: 'audio', category: 'music' }], hasMore: false });
    const r = await s.search({ kind: 'audio' });
    assert.deepEqual([r.items, r.hiddenItems, r.hidden], [[], [], 0]);
});

test('merged kinds list a hidden item once, and never one another kind shows', async () => {
    const { s } = fake({ image: { items: [item('shown')], hiddenItems: [item('h1'), item('h2')] }, texture: { hiddenItems: [item('h1'), item('shown'), item('h3')] } });
    const r = await s.search({ kind: 'image', alsoKinds: ['texture'] });
    assert.deepEqual(r.hiddenItems.map(a => a.key), ['h1', 'h2', 'h3']);
});
