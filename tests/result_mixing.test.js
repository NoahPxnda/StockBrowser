'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { mixLists } = require('../plugin/core/sitesplit');

const list = (site, n) => Array.from({ length: n }, (_, i) => `${site}${i}`);
const bySite = (out, site) => out.filter(x => x.startsWith(site));

test('mixLists keeps each site\'s own order and every item', () => {
    const out = mixLists([list('a', 12), list('b', 8)], [1, 1], '2026-11-20|video|rain');
    assert.strictEqual(out.length, 20);
    assert.deepStrictEqual(bySite(out, 'a'), list('a', 12));
    assert.deepStrictEqual(bySite(out, 'b'), list('b', 8));
});

test('the same seed gives the same order, another day another order', () => {
    const lists = [list('a', 30), list('b', 30), list('c', 30)];
    const one = mixLists(lists, [3, 2, 1], '2026-11-20|video|rain');
    assert.deepStrictEqual(mixLists(lists, [3, 2, 1], '2026-11-20|video|rain'), one);
    assert.notDeepStrictEqual(mixLists(lists, [3, 2, 1], '2026-11-21|video|rain'), one);
});

test('weights 2:1 put 18 to 22 of the heavier site in the first 30', () => {
    for (const seed of ['a', 'b', 'c', '2026-11-20|video|rain']) {
        const out = mixLists([list('a', 60), list('b', 60)], [2, 1], seed).slice(0, 30);
        const heavy = bySite(out, 'a').length;
        assert.ok(heavy >= 18 && heavy <= 22, `${seed}: ${heavy}`);
    }
});

test('empty and single lists', () => {
    assert.deepStrictEqual(mixLists([], [], 's'), []);
    assert.deepStrictEqual(mixLists([[], []], [1, 1], 's'), []);
    assert.deepStrictEqual(mixLists([list('a', 3)], [5], 's'), ['a0', 'a1', 'a2']);
    assert.deepStrictEqual(mixLists([list('a', 2), []], [1, 4], 's'), ['a0', 'a1']);
});

test('a missing or zero weight still lets the site in', () => {
    const out = mixLists([list('a', 3), list('b', 3)], [0, undefined], 's');
    assert.strictEqual(out.length, 6);
});
