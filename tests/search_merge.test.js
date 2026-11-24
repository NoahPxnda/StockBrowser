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
