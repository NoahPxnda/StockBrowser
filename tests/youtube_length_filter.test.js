const test = require('node:test');
const assert = require('node:assert');
const { tooLongForSound } = require('../plugin/core/search');

const list = [
    { key: 'a', source: 'youtube', duration: 600 },
    { key: 'b', source: 'youtube', duration: 3600 },
    { key: 'c', source: 'youtube' },
    { key: 'd', source: 'freesound', duration: 7200 },
];
test('long YouTube results stay out of Sound and Music', () => {
    assert.deepStrictEqual(tooLongForSound(list, 'music', 30).map(a => a.key), ['a', 'c', 'd']);
    assert.deepStrictEqual(tooLongForSound(list, 'audio', 30).map(a => a.key), ['a', 'c', 'd']);
});
test('Videos tab and "no limit" keep everything; default is 30 minutes', () => {
    assert.strictEqual(tooLongForSound(list, 'video', 30).length, 4);
    assert.strictEqual(tooLongForSound(list, 'music', 0).length, 4);
    assert.strictEqual(tooLongForSound(list, 'music').length, 3);
});
