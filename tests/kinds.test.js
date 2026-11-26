const test = require('node:test');
const assert = require('node:assert/strict');
const { tabKinds, withMerged } = require('../plugin/core/kinds');

const ALL = ['video', 'image', 'illustration', 'texture', 'audio'];

test('tabKinds drops merged kinds only', () => {
    assert.deepEqual(tabKinds({}, ALL), ALL);
    assert.deepEqual(tabKinds({ textureTab: 'image' }, ALL), ['video', 'image', 'illustration', 'audio']);
    assert.deepEqual(tabKinds({ textureTab: 'image', illustrationTab: 'image' }, ALL), ['video', 'image', 'audio']);
});

test('withMerged lists the kinds an Image search covers', () => {
    assert.deepEqual(withMerged({}, 'image'), ['image']);
    assert.deepEqual(withMerged({ textureTab: 'image' }, 'image'), ['image', 'texture']);
    assert.deepEqual(withMerged({ textureTab: 'image', illustrationTab: 'image' }, 'image'), ['image', 'texture', 'illustration']);
    assert.deepEqual(withMerged({ textureTab: 'image' }, 'video'), ['video']);
});

test('GIFs can be merged into Image like Textures and Illustrations', () => {
    assert.deepEqual(tabKinds({ gifTab: 'image' }, [...ALL, 'gif']), ALL);
    assert.deepEqual(withMerged({ gifTab: 'image', illustrationTab: 'image' }, 'image'), ['image', 'illustration', 'gif']);
});
