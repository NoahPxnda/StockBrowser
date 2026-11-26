const test = require('node:test');
const assert = require('node:assert/strict');
const { pendingNote, SOFT_BUDGET_MS } = require('../plugin/core/searchwait');

const labels = { met: 'The Met', openverse: 'Openverse', nasa: 'NASA', a: 'A', b: 'B' };
const base = { site: 'all', pending: ['met'], elapsedMs: SOFT_BUDGET_MS, labels };

test('nothing before the budget', () => assert.equal(pendingNote({ ...base, elapsedMs: SOFT_BUDGET_MS - 1 }), ''));
test('single-site and library tabs never show it', () => {
    assert.equal(pendingNote({ ...base, site: 'met', elapsedMs: 20000 }), '');
    assert.equal(pendingNote({ ...base, site: 'library', elapsedMs: 20000 }), '');
});
test('nothing when no site is pending', () => assert.equal(pendingNote({ ...base, pending: [] }), ''));
test('names one pending site', () => assert.equal(pendingNote(base), 'Still searching: The Met'));
test('three names then "and N more"', () => {
    assert.equal(pendingNote({ ...base, pending: ['met', 'openverse', 'nasa', 'a', 'b'] }), 'Still searching: The Met, Openverse, NASA and 2 more');
});
test('unknown site falls back to its id', () => assert.equal(pendingNote({ ...base, pending: ['zzz'] }), 'Still searching: zzz'));
