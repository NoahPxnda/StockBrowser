// Chunk 160: opt-in rule, short audio with no known category shows only under Sound.
const test = require('node:test');
const assert = require('node:assert');
const { Searcher, fitsType } = require('../plugin/core/search');
const { tempSettings } = require('./helpers');

const fits = (a, kind, secs = 30) => fitsType(a, kind, secs);

test('short unlabelled audio is Sound only when the setting is on', () => {
    const a = { kind: 'audio', duration: 12 };
    assert.equal(fits(a, 'audio'), true);
    assert.equal(fits(a, 'music'), false);
});

test('threshold is strict; unknown or long duration keeps both tabs', () => {
    assert.equal(fits({ duration: 30 }, 'music'), true);
    assert.equal(fits({ duration: 29.9 }, 'music'), false);
    for (const d of [0, undefined, 600]) assert.deepEqual([fits({ duration: d }, 'audio'), fits({ duration: d }, 'music')], [true, true]);
});

test('a known category always wins', () => {
    assert.deepEqual([fits({ category: 'music', duration: 5 }, 'music'), fits({ category: 'music', duration: 5 }, 'audio')], [true, false]);
    assert.deepEqual([fits({ category: 'sfx', duration: 5 }, 'music'), fits({ category: 'sfx', duration: 5 }, 'audio')], [false, true]);
});

test('off (0 or absent) keeps today\'s behaviour', () => {
    assert.equal(fitsType({ duration: 5 }, 'music', 0), true);
    assert.equal(fitsType({ duration: 5 }, 'music'), true);
});

test('Searcher: Music hides the short unlabelled result only when on; override and measured length apply', async () => {
    const run = async (secs, { fixes = {}, known } = {}) => {
        const s = new Searcher(tempSettings({ disabledSources: [], knownSources: ['jamendo'], jamendoKey: 'k', shortAudioSoundSeconds: secs }), async () => { throw new Error('no network'); });
        s.searchOne = async () => ({ items: [{ key: 'x:audio:1', source: 'x', kind: 'audio', title: 't', duration: known === undefined ? 12 : 0 }], hasMore: false });
        s.categoryOverrides = () => fixes;
        if (known !== undefined) s.knownDuration = () => known;
        return (await s.search({ site: 'jamendo', kind: 'music', query: 'q', page: 1 })).items.length;
    };
    assert.equal(await run(30), 0);
    assert.equal(await run(0), 1);
    assert.equal(await run(30, { fixes: { 'x:audio:1': 'music' } }), 1);
    assert.equal(await run(30, { known: 5 }), 0, 'measured local length counts');
});
