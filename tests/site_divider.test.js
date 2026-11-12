const test = require('node:test');
const assert = require('node:assert/strict');
const { splitByAll } = require('../plugin/core/sitesplit');

test('splitByAll keeps order and separates sites that are not in All', () => {
    assert.deepEqual(splitByAll(['pexels', 'youtube', 'jamendo'], []), { inAll: ['pexels', 'youtube', 'jamendo'], others: [] });
    assert.deepEqual(splitByAll(['pexels', 'youtube', 'jamendo'], ['youtube']), { inAll: ['pexels', 'jamendo'], others: ['youtube'] });
    assert.deepEqual(splitByAll(['pexels', 'youtube'], ['pexels', 'youtube']), { inAll: [], others: ['pexels', 'youtube'] });
});
