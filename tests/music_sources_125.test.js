// Chunk 125: Magnific Music (key) and SFXMint (no key, AI only). Fixtures follow each site's docs.
const test = require('node:test');
const assert = require('node:assert');
const { Searcher, sourceInfo } = require('../plugin/core/search');
const { testKey } = require('../plugin/core/keytest');
const { applyFilters } = require('../plugin/core/filters');
const { tempSettings, fakeFetch } = require('./helpers');

const on = (patch = {}) => tempSettings({ disabledSources: [], knownSources: ['magnific', 'sfxmint'], ...patch });

const MAGNIFIC = {
    count: 80,
    results: [
        { id: 7, title: 'Summer Vibes', artist: { name: 'John Doe' }, genres: [{ name: 'Pop' }], moods: [{ name: 'Happy' }], cover_url: 'https://cdn.freepik.com/c.jpg', file_url: 'https://cdn.freepik.com/m/7.mp3', preview_url: 'https://cdn.freepik.com/m/7.mp3', download_url: 'https://cdn.freepik.com/d/7.mp3', seconds: 225, is_premium: false },
        { id: 8, title: 'No file', seconds: 10 },
    ],
};

test('Magnific music: key header, free only, offset paging, credit licence', async () => {
    const f = fakeFetch({ 'https://api.magnific.com/v1/music?limit=30&offset=0&include-premium=false&q=summer': MAGNIFIC });
    const r = await new Searcher(on({ magnificKey: 'k' }), f).search({ site: 'magnific', kind: 'music', query: 'summer', page: 1 });
    assert.equal(r.errors.length, 0);
    assert.equal(r.items.length, 1);
    const [a] = r.items;
    assert.equal(a.key, 'magnific:audio:7');
    assert.equal(a.category, 'music');
    assert.equal(a.credit, true);
    assert.match(a.license, /Music by Freepik/);
    assert.equal(a.variants[0].url, 'https://cdn.freepik.com/d/7.mp3');
    assert.match(a.tags, /Pop/);
    assert.equal(r.hasMore, true);
    assert.equal(f.calls[0].opts.headers['x-magnific-api-key'], 'k');
});

test('Magnific without a key asks for one; a bad key is flagged', async () => {
    const none = await new Searcher(on(), fakeFetch({})).search({ site: 'magnific', kind: 'music', query: 'x', page: 1 });
    assert.equal(none.errors[0].needsKey, true);
    const bad = async () => ({ ok: false, status: 401, text: async () => '{"message":"Invalid API key"}' });
    const r = await new Searcher(on({ magnificKey: 'k' }), bad).search({ site: 'magnific', kind: 'music', query: 'x', page: 1 });
    assert.equal(r.errors[0].needsKey, true);
});

test('Magnific key test uses a one-result search', async () => {
    const f = fakeFetch({ 'https://api.magnific.com/v1/music?limit=1': { count: 1, results: [] } });
    assert.equal((await testKey('magnific', 'k', f)).ok, true);
});

const SFX = [{ slug: 'animal-dog-bark-08', title: 'Small Dog Barking', duration_ms: 2000, tags: ['animal', 'dog-bark'], category: 'animal', description: 'A small dog barks.', license: 'CC0', mp3_url: 'https://sfxmint.com/dl/animal-dog-bark-08.mp3', wav_url: 'https://sfxmint.com/dl/animal-dog-bark-08.wav', page_url: 'https://sfxmint.com/sounds/animal-dog-bark-08' }];

test('SFXMint: no key, CC0, MP3 only, marked AI so "hide AI" removes it', async () => {
    const f = fakeFetch({ 'https://sfxmint.com/api/v1/search?q=dog': SFX });
    const r = await new Searcher(on(), f).search({ site: 'sfxmint', kind: 'audio', query: 'dog', page: 1 });
    assert.equal(r.errors.length, 0);
    const [a] = r.items;
    assert.equal(a.key, 'sfxmint:audio:animal-dog-bark-08');
    assert.match(a.license, /^CC0/);
    assert.equal(a.duration, 2);
    assert.equal(a.ai, true);
    assert.deepEqual(a.variants.map(v => v.ext), ['mp3']);
    assert.equal(applyFilters(r.items, { hideAi: true }).length, 0);
    assert.equal(r.hasMore, false);
});

test('SFXMint daily limit is explained', async () => {
    const limited = async () => ({ ok: false, status: 429, text: async () => '' });
    const r = await new Searcher(on(), limited).search({ site: 'sfxmint', kind: 'audio', query: 'x', page: 1 });
    assert.match(r.errors[0].message, /20 searches a day/);
});

test('site list marks aiOnly sources', () => {
    const list = sourceInfo();
    assert.equal(list.find(s => s.name === 'sfxmint').aiOnly, true);
    assert.equal(!!list.find(s => s.name === 'magnific').aiOnly, false);
});
