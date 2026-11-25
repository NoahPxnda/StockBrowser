'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { mixLists, quality } = require('../plugin/core/sitesplit');

const list = (site, n, extra = {}) => Array.from({ length: n }, (_, i) => ({ key: `${site}${i}`, site, ...extra }));
const bySite = (out, site) => out.filter(x => x.site === site);
const keys = out => out.map(x => x.key);

test('mixLists keeps each site\'s own order and every item (items + carry)', () => {
    const { items, carry } = mixLists([list('a', 12), list('b', 8)], '2026-11-20|video|rain');
    const all = [...items, ...carry.flat()];
    assert.strictEqual(all.length, 20);
    assert.deepStrictEqual(keys(bySite(items, 'a')), keys(list('a', 12)).slice(0, bySite(items, 'a').length));
    assert.deepStrictEqual(keys(bySite(all, 'a')).sort(), keys(list('a', 12)).sort());
});

test('the same seed gives the same order, another day another order', () => {
    const lists = [list('a', 30), list('b', 30), list('c', 30)];
    const one = mixLists(lists, '2026-11-20|video|rain').items;
    assert.deepStrictEqual(mixLists(lists, '2026-11-20|video|rain').items, one);
    assert.notDeepStrictEqual(mixLists(lists, '2026-11-21|video|rain').items, one);
});

test('empty and single lists; a single list is never capped', () => {
    assert.deepStrictEqual(mixLists([], 's').items, []);
    assert.deepStrictEqual(mixLists([[], []], 's').items, []);
    const one = mixLists([list('a', 30)], 's');
    assert.strictEqual(one.items.length, 30);
    assert.strictEqual(one.carry[0].length, 0);
});

function check(lists, label) {
    const { items, carry } = mixLists(lists, '2026-11-25|x|');
    const cap = Math.ceil(Math.max(0.25, 1 / lists.filter(l => l.length).length) * items.length);
    for (const l of lists) {
        if (!l.length) continue;
        const n = bySite(items, l[0].site).length;
        assert.ok(n <= cap, `${label}: ${l[0].site} has ${n} of ${items.length}`);
    }
    const first = items.slice(0, 12);
    for (const l of lists) assert.ok(bySite(first, l[0].site).length <= 4, `${label}: first 12 ${l[0].site}`);
    assert.strictEqual(items.length + carry.flat().length, lists.reduce((n, l) => n + l.length, 0));
    return { items, carry };
}

test('empty All video search: no source dominates', () => {
    const { carry } = check([
        list('nasa', 24, { width: 0, height: 0 }), list('archive', 24, { width: 0, height: 0 }),
        list('pexels', 24, { width: 3840, height: 2160 }), list('pixabay', 20, { width: 1920, height: 1080 }),
        list('coverr', 10),
    ], 'video');
    assert.ok(carry.length === 5);
});

test('a site with a huge page is capped and carried', () => {
    const { items, carry } = check([list('nasa', 60), list('pexels', 10), list('pixabay', 10), list('unsplash', 10)], 'big');
    assert.ok(carry[0].length > 0);
    assert.strictEqual(items.length + carry.flat().length, 90);
});

test('image and sound searches stay balanced', () => {
    check([list('nasa', 24), list('pexels', 24, { width: 4000, height: 3000 }), list('pixabay', 20), list('unsplash', 24), list('wikimedia', 24)], 'image');
    check([list('freesound', 24, { kind: 'audio' }), list('pixabay', 20, { kind: 'audio' }), list('openverse', 24, { kind: 'audio' })], 'sound');
});

test('quality ranks bigger and previewed items higher', () => {
    assert.ok(quality({ width: 3840, height: 2160 }) > quality({ width: 1920, height: 1080 }));
    assert.ok(quality({ width: 1920, height: 1080 }) > quality({}));
    assert.ok(quality({ preview: 'x' }) > quality({}));
    assert.strictEqual(quality({ kind: 'audio', duration: 3, preview: 'x' }), 0.7);
    assert.ok(quality({ width: 3840, height: 2160, preview: 'x' }) <= 1);
});
