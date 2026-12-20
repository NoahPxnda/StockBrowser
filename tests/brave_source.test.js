const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { Searcher, sourceInfo, applyNewSourceDefaults } = require('../plugin/core/search');
const { Library } = require('../plugin/core/library');
const { testKey } = require('../plugin/core/keytest');
const { tempSettings, fakeFetch } = require('./helpers');

const image = {
    title: 'Mountain lake', url: 'https://photos.example/lake', source: 'photos.example',
    thumbnail: { src: 'https://thumbs.example/lake.jpg' },
    properties: { url: 'https://photos.example/lake.png', width: 2400, height: 1600 },
};
const response = results => ({ ok: true, status: 200, json: async () => ({ results }) });

test('Brave image search returns a grid-ready original that the library can download without the API key', async () => {
    assert.ok(sourceInfo().some(s => s.name === 'brave' && s.keySetting === 'braveKey'));
    const settings = tempSettings({ braveKey: 'fixture-secret', imageQuality: 'large' });
    const calls = [];
    const searcher = new Searcher(settings, async (url, opts) => { calls.push({ url, opts }); return response([image]); });
    const result = await searcher.search({ site: 'brave', kind: 'image', query: 'mountain lake', page: 1 });
    assert.deepEqual(result.errors, []);
    assert.equal(result.items.length, 1);
    assert.equal(result.hasMore, false);
    const request = new URL(calls[0].url);
    assert.equal(request.origin + request.pathname, 'https://api.search.brave.com/res/v1/images/search');
    assert.equal(request.searchParams.get('q'), 'mountain lake');
    assert.equal(request.searchParams.get('count'), '200');
    assert.equal(request.searchParams.get('safesearch'), 'strict');
    assert.equal(request.searchParams.has('offset'), false);
    assert.equal(calls[0].opts.headers['X-Subscription-Token'], 'fixture-secret');
    const item = result.items[0];
    assert.equal(item.pageUrl, image.url);
    assert.equal(item.thumb, image.thumbnail.src);
    assert.equal(item.previewLarge, image.properties.url);
    assert.equal(item.variants[0].url, image.properties.url);
    assert.equal(item.author, '');
    assert.equal(item.rightsUnknown, true);
    assert.match(item.license, /check.*rights/i);
    assert.ok(!JSON.stringify(item).includes('fixture-secret'));
    const bytes = Buffer.from('fixture image bytes');
    const download = fakeFetch({ [image.properties.url]: bytes, [image.thumbnail.src]: bytes });
    const library = new Library(settings, download);
    const saved = await library.ensure(item);
    assert.match(saved.path, /\.png$/);
    assert.deepEqual(fs.readFileSync(saved.path), bytes);
    assert.equal(download.count(image.properties.url), 1);
    assert.ok(download.calls.every(c => !JSON.stringify(c.opts.headers).includes('fixture-secret')));
    assert.equal(library.readIndex().items[item.key].asset.pageUrl, image.url);
});

test('Brave starts outside All on fresh and upgraded installs, and preserves explicit later preferences', () => {
    const fresh = tempSettings();
    assert.ok(fresh.get('notInAll').includes('brave'));
    const old = tempSettings({ notInAll: ['folders', 'coverr'], knownSources: ['coverr', 'pixabay'], disabledSources: ['pixabay'], coverrKey: 'keep-key' });
    applyNewSourceDefaults(old);
    assert.deepEqual(old.get('notInAll'), ['folders', 'coverr', 'brave']);
    assert.ok(old.get('disabledSources').includes('pixabay'));
    assert.equal(old.get('coverrKey'), 'keep-key');
    const searcher = new Searcher(old);
    assert.ok(!searcher.sourcesFor('all', 'image').includes('brave'));
    assert.deepEqual(searcher.sourcesFor('brave', 'image'), ['brave']);
    assert.deepEqual(searcher.sourcesFor('brave', 'video'), []);
    old.update({ notInAll: ['folders', 'coverr'] });
    assert.equal(applyNewSourceDefaults(old), false);
    assert.ok(searcher.sourcesFor('all', 'image').includes('brave'), 'In All can be enabled explicitly in Settings');
});

test('Brave rejects missing keys and overlong queries, stops after one batch and treats rights as unknown', async () => {
    let calls = 0;
    const settings = tempSettings();
    const searcher = new Searcher(settings, async () => { calls++; return response([image]); });
    const missing = await searcher.search({ site: 'brave', kind: 'image', query: 'lake' });
    assert.equal(missing.errors[0].needsKey, true);
    settings.update({ braveKey: 'fixture' });
    for (const query of ['x'.repeat(401), Array(51).fill('word').join(' ')]) {
        const result = await searcher.search({ site: 'brave', kind: 'image', query });
        assert.match(result.errors[0].message, /400 characters and 50 words/);
    }
    const second = await searcher.search({ site: 'brave', kind: 'image', query: 'lake', page: 2 });
    assert.deepEqual(second.items, []);
    assert.equal(second.hasMore, false);
    assert.equal(calls, 0);
    const restricted = await searcher.search({ site: 'brave', kind: 'image', query: 'lake', filters: { commercialOnly: true } });
    assert.deepEqual(restricted.items, []);
    assert.equal(restricted.hidden, 1);
    assert.equal(calls, 1);
});

test('Brave tolerates incomplete rows, rejects unsafe URLs and keeps stable image identities', async () => {
    const rows = [null, {}, { ...image, properties: null },
        { ...image, url: 'javascript:alert(1)' },
        { ...image, properties: { url: 'file:///C:/secret.jpg' } },
        { ...image, properties: { url: 'https://user:password@photos.example/a.jpg' } },
        { ...image, title: null, thumbnail: null, properties: { url: image.properties.url } }];
    const searcher = new Searcher(tempSettings({ braveKey: 'fixture' }), async () => response(rows));
    const result = await searcher.search({ site: 'brave', kind: 'image', query: 'lake' });
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].title, 'Web image');
    assert.equal(result.items[0].width, 0);
    assert.equal(result.items[0].thumb, image.properties.url);
    const other = new Searcher(searcher.settings, async () => response([image]));
    assert.equal(result.items[0].key, (await other.search({ site: 'brave', kind: 'image', query: 'different' })).items[0].key);
});

test('Brave key test uses a single image request and reports authentication and quota failures', async () => {
    let request;
    const result = await testKey('brave', ' fixture ', async (url, opts) => { request = { url, opts }; return response([]); });
    assert.equal(result.ok, true);
    assert.equal(new URL(request.url).searchParams.get('count'), '1');
    assert.equal(request.opts.headers['X-Subscription-Token'], 'fixture');
    assert.ok(!request.url.includes('fixture'));
    for (const status of [401, 429]) {
        const failed = await testKey('brave', 'fixture', async () => ({ ok: false, status, text: async () => '' }));
        assert.equal(failed.ok, false);
        assert.match(failed.message, status === 401 ? /not accepted/i : /limit/i);
    }
});
