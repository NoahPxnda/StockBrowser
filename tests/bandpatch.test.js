const test = require('node:test');
const assert = require('node:assert/strict');
const { patchPlan } = require('../plugin/core/bandpatch');

const prev = new Map([['a', '1'], ['b', '2']]);
const bands = (...pairs) => pairs.map(([key, sig]) => ({ key, sig }));

test('only changed, new and missing bands are touched', () => {
    assert.deepEqual(patchPlan(prev, bands(['a', '1'], ['b', '2'])), { build: [], keep: ['a', 'b'], drop: [] });
    assert.deepEqual(patchPlan(prev, bands(['a', '1'], ['b', '3'])), { build: ['b'], keep: ['a'], drop: [] });
    assert.deepEqual(patchPlan(prev, bands(['a', '1'], ['b', '2'], ['c', '1'])), { build: ['c'], keep: ['a', 'b'], drop: [] });
    assert.deepEqual(patchPlan(prev, bands(['a', '1'])), { build: [], keep: ['a'], drop: ['b'] });
});

test('a reorder keeps the nodes', () => {
    assert.deepEqual(patchPlan(prev, bands(['b', '2'], ['a', '1'])), { build: [], keep: ['b', 'a'], drop: [] });
});
