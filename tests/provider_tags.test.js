const test = require('node:test');
const assert = require('node:assert');
const { Tags, shownOf } = require('../plugin/core/tags');
const { providerTags } = require('../plugin/core/titletags');
const { labelsFor } = require('../plugin/core/aivocab');
const { tempSettings } = require('./helpers');

const names = list => list.map(t => `${t.name}${t.ai ? '*' : ''}`);

test('Freesound tags map to vocabulary names, noise dropped', () => {
    const r = providerTags({ tags: 'ocean, waves, field-recording, freesound, cc0, soundsnap_user' }, labelsFor('sound'));
    assert.equal(r.filter(n => n === 'Ocean').length, 1);
    assert.ok(!r.some(n => /freesound|cc0|soundsnap/i.test(n)));
});

test('Pixabay tags: canonical spellings, no 4k/free, synonyms map', () => {
    const r = providerTags({ tags: 'trees, FOREST, nature, 4k, free' }, labelsFor('visual'));
    assert.ok(r.includes('Forest'));
    assert.ok(!r.some(n => /4k|free/i.test(n)));
    assert.deepEqual(providerTags({ tags: ['kitten'] }, labelsFor('visual')), ['Cat']);
});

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

test('tidy counts site tags toward the minimum', () => {
    const tags = new Tags(tempSettings());
    tags.setSite('a', ['Zebra crossing', 'Tripod']); tags.setSite('b', ['Zebra crossing', 'Tripod']); tags.setSite('c', ['Tripod']);
    tags.tidy(new Set(), { min: 3 });
    assert.deepEqual(tags.entry('a').site, ['Tripod']);
});

test('missingSite lists entries without a site field', () => {
    const tags = new Tags(tempSettings());
    tags.setAi('a', ['Rain'], { by: 'x' });
    tags.setSite('b', []);
    assert.deepEqual(tags.missingSite(['a', 'b', 'zzz']), ['a', 'zzz']);
});
