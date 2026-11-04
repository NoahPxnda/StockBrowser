const test = require('node:test');
const assert = require('node:assert');
const { Library } = require('../plugin/core/library');
const { tempSettings } = require('./helpers');

test('project usage: markUsed remembers the project, projects() counts per project', () => {
    const lib = new Library(tempSettings());
    lib.mutate(idx => { idx.items.a = { asset: { title: 'A' }, files: {} }; idx.items.b = { asset: { title: 'B' }, files: {} }; });
    lib.markUsed('a', { id: 'p1', name: 'Film' });
    lib.markUsed('b', { id: 'p1', name: 'Film' });
    lib.markUsed('b', { id: 'p2', name: 'Trailer' });
    assert.deepStrictEqual(lib.projects().map(p => [p.id, p.name, p.count]), [['p1', 'Film', 2], ['p2', 'Trailer', 1]]);
});
