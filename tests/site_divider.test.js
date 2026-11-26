const test = require('node:test');
const assert = require('node:assert/strict');
const { splitByAll } = require('../plugin/core/sitesplit');

test('splitByAll keeps order and separates sites that are not in All', () => {
    assert.deepEqual(splitByAll(['pexels', 'youtube', 'jamendo'], []), { inAll: ['pexels', 'youtube', 'jamendo'], others: [] });
    assert.deepEqual(splitByAll(['pexels', 'youtube', 'jamendo'], ['youtube']), { inAll: ['pexels', 'jamendo'], others: ['youtube'] });
    assert.deepEqual(splitByAll(['pexels', 'youtube'], ['pexels', 'youtube']), { inAll: [], others: ['pexels', 'youtube'] });
});

test('interleaveLists mixes per-site pages round-robin and keeps each site\'s order', () => {
    const { interleaveLists } = require('../plugin/core/sitesplit');
    const pix = [{ key: 'p1' }, { key: 'p2' }, { key: 'p3' }];
    const uns = [{ key: 'u1' }, { key: 'u2' }];
    assert.deepEqual(interleaveLists([pix, uns]).map(i => i.key), ['p1', 'u1', 'p2', 'u2', 'p3']);
    assert.deepEqual(interleaveLists([]), []);
});
