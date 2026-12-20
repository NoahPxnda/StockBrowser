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

// Chunk 327: the AI-tag threshold counts are built once per tags revision and organization index,
// and a tag edit (this panel or another writer) is counted again, never served from the old counts.
test('AI tag eligibility: one count per revision, rebuilt after every tag edit', () => {
    const tags = new Tags(tempSettings());
    const assets = new Map();
    const map = {};
    for (let i = 0; i < 400; i++) {
        const key = `x:video:${i}`;
        assets.set(key, { key, division: i % 2 ? 'video' : 'music' });
        map[key] = i < 3 ? ['Sea'] : ['Sky'];
    }
    tags.mutate(d => { for (const [key, names] of Object.entries(map)) d.items[key] = { ai: names, own: [], removed: [] }; });
    let rebuilds = 0;
    const realEntries = assets.entries.bind(assets);
    assets[Symbol.iterator] = () => { rebuilds++; return realEntries(); };
    const sea = { name: 'Sea', ai: true };
    // Sea is on x:video:0 and :2 (music division) and :1 (video division).
    const shown = () => [...assets.keys()].filter(key => tags.eligible(key, sea, assets, 2)).length;
    assert.equal(shown(), 200, 'every music file passes (2 Sea), no video file (1 Sea)');
    assert.equal(tags.eligible('x:video:1', sea, assets, 2), false);
    assert.equal(rebuilds, 1, 'counted once for 400 lookups');
    tags.read();
    shown();
    assert.equal(rebuilds, 1, 'unchanged revision: no second count');
    tags.addMany(['x:video:4'], ['Sea']); // an own tag on a music file: a new revision, video counts unchanged
    tags.mutate(d => { d.items['x:video:7'].ai = ['Sea']; }); // a second AI Sea in video
    assert.equal(tags.eligible('x:video:1', sea, assets, 2), true, 'new counts after the edit');
    assert.equal(rebuilds, 2);
    tags.mutate(d => { d.items['x:video:7'].removed = ['sea']; }); // removed by hand: counts drop again
    assert.equal(tags.eligible('x:video:1', sea, assets, 2), false);
    assert.equal(rebuilds, 3);
});
