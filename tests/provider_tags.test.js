const test = require('node:test');
const assert = require('node:assert');
const { Tags, shownOf } = require('../plugin/core/tags');
const { siteTags } = require('../plugin/core/tagnames');
const { tempSettings } = require('./helpers');

test('copying site tags is off by default; copied tags are cleaned', () => {
    assert.equal(tempSettings().get('copySiteTags'), false);
    const r = siteTags({ tags: 'ocean, waves, 4k, forest' });
    assert.deepEqual(r, ['Forest', 'Ocean'], 'vocabulary names, aliases merged, noise dropped');
});

const names = list => list.map(t => `${t.name}${t.ai ? '*' : ''}`);

test('site tags: removed stays removed, own untouched', () => {
    const tags = new Tags(tempSettings());
    tags.setSite('k', ['Ocean']);
    tags.add('k', 'Ocean waves');
    tags.remove('k', 'Ocean');
    tags.setSite('k', ['Ocean']);
    assert.deepEqual(names(tags.shown('k')), ['Ocean waves']);
    assert.deepEqual(tags.entry('k').own, ['Ocean waves']);
});

test('shownOf merges ai and site with no source text', () => {
    assert.deepEqual(names(shownOf({ ai: ['Rain'], site: ['rain', 'Ocean'] })), ['Rain*', 'Ocean*']);
});
