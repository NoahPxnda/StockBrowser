const test = require('node:test');
const assert = require('node:assert');
const { similarQuery } = require('../plugin/js/similar');

const item = { title: 'Huge explosion with debris 04', aiTags: [{ name: 'explosion' }, { name: 'debris' }, { name: 'fire' }] };

test('uses up to two AI tags', () => assert.strictEqual(similarQuery(item), 'explosion debris'));
test('falls back to title words', () => assert.strictEqual(similarQuery({ title: item.title }), 'huge explosion debris'));
test('nothing usable gives an empty query', () => assert.strictEqual(similarQuery({ title: '04 12', aiTags: [] }), ''));
test('stop words are skipped', () => assert.strictEqual(similarQuery({ title: 'The sound of a stock video clip' }), 'clip'));
