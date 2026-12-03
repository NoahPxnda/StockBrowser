const test = require('node:test');
const assert = require('node:assert/strict');
const { remember, pageOf, ListCache, indexEntries } = require('../plugin/core/librarypage');

test('pageOf slices 120 per page and reports hasMore', () => {
    const list = Array.from({ length: 300 }, (_, i) => ({ key: `k${i}` }));
    const p1 = pageOf(list, 1), p3 = pageOf(list, 3);
    assert.equal(p1.items.length, 120); assert.equal(p1.hasMore, true);
    assert.equal(p3.items.length, 60); assert.equal(p3.hasMore, false);
    assert.equal(pageOf(list, undefined).items[0].key, 'k0');
});

test('remember keeps re-shown keys and never evicts the current page', () => {
    const assets = new Map();
    remember(assets, Array.from({ length: 6000 }, (_, i) => ({ key: `k${i}` })));
    remember(assets, [{ key: 'k1' }]);
    remember(assets, Array.from({ length: 1000 }, (_, i) => ({ key: `n${i}` })));
    assert.ok(assets.has('k1'));
    assert.ok(assets.has('n999'));
    assert.ok(assets.size <= 6000);
});

test('ListCache reuses the list for 30 s per key', () => {
    const cache = new ListCache(30000);
    let calls = 0;
    const make = () => { calls++; return [1]; };
    cache.get('a', make, 0); cache.get('a', make, 29000); assert.equal(calls, 1);
    cache.get('a', make, 31000); assert.equal(calls, 2);
    cache.get('b', make, 31000); assert.equal(calls, 3);
});

test('indexEntries turns the index object map into keyed rows for the site-tag backfill', () => {
    const rows = indexEntries({ a: { asset: { tags: 'x' } }, b: { asset: { tags: 'y' } } });
    assert.deepEqual(rows.map(r => r.key), ['a', 'b']);
    assert.equal(rows[0].asset.tags, 'x');
});

test('ListCache getAsync: later pages reuse an expired list, page 1 or another query rebuilds', async () => {
    const cache = new ListCache(30000);
    let calls = 0;
    const make = async () => { calls++; return [calls]; };
    const t0 = Date.now();
    await cache.getAsync('a', make, t0);
    await cache.getAsync('a', make, t0 + 31000, true); assert.equal(calls, 1);
    await cache.getAsync('a', make, t0 + 31000); assert.equal(calls, 2);
    await cache.getAsync('b', make, t0 + 31000, true); assert.equal(calls, 3);
});
