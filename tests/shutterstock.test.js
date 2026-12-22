// Shutterstock (paid): search parsing, licence call, one licence per item, key test.
const test = require('node:test');
const assert = require('node:assert');
const shutterstock = require('../plugin/core/sources/shutterstock');
const { Library } = require('../plugin/core/library');
const { Searcher } = require('../plugin/core/search');
const { testKey } = require('../plugin/core/keytest');
const { tempSettings, fakeFetch } = require('./helpers');

const ROW = {
    id: '991', description: 'Red barn', image_type: 'photo', contributor: { id: '77' },
    assets: { preview: { url: 'https://ip.shutterstock.com/p.jpg', width: 450, height: 300 }, small_thumb: { url: 'https://ip.shutterstock.com/s.jpg' }, preview_1000: { url: 'https://ip.shutterstock.com/p1000.jpg' } },
};
const SEARCH = 'https://api.shutterstock.com/v2/images/search';
const LICENSE = 'https://api.shutterstock.com/v2/images/licenses';
const FILE = 'https://download.shutterstock.com/huge.jpg';

test('search returns paid results with watermarked previews and no download url', async () => {
    const f = fakeFetch({ [`${SEARCH}?query=barn&page=1&per_page=30&sort=popular&safe=true&view=minimal`]: { total_count: 90, data: [ROW] } });
    const s = new Searcher(tempSettings({ shutterstockKey: 'tok', disabledSources: [], knownSources: ['shutterstock'] }), f);
    const r = await s.search({ site: 'shutterstock', kind: 'image', query: 'barn', page: 1 });
    assert.equal(r.errors.length, 0);
    const [a] = r.items;
    assert.equal(a.paid, true);
    assert.equal(a.preview, 'https://ip.shutterstock.com/p.jpg');
    assert.equal(a.variants[0].url, undefined);
    assert.equal(r.hasMore, true);
    assert.equal(f.calls[0].opts.headers.Authorization, 'Bearer tok');
});

test('without a token the site asks for one', async () => {
    const s = new Searcher(tempSettings({ disabledSources: [], knownSources: ['shutterstock'] }), fakeFetch({}));
    const r = await s.search({ site: 'shutterstock', kind: 'image', query: 'x', page: 1 });
    assert.equal(r.errors[0].needsKey, true);
});

test('a download licenses once; the second time the library copy is used', async () => {
    const settings = tempSettings({ shutterstockKey: 'tok' });
    const f = fakeFetch({ [LICENSE]: () => ({ data: [{ image_id: '991', download: { url: FILE } }] }), [FILE]: Buffer.from('JPEGDATA') });
    const lib = new Library(settings, f);
    const a = shutterstock.asset(ROW);
    const opts = { licenseDownload: x => shutterstock.license(x, { key: 'tok', fetchFn: f, settings }) };
    const first = await lib.ensure(a, opts);
    assert.equal(first.reused, false);
    const second = await lib.ensure(a, opts);
    assert.equal(second.reused, true);
    assert.equal(f.count(LICENSE), 1);
    assert.equal(JSON.parse(f.calls.find(c => c.url === LICENSE).opts.body).images[0].image_id, '991');
});

test('a refused licence charges nothing and downloads nothing', async () => {
    const settings = tempSettings({ shutterstockKey: 'tok' });
    const f = fakeFetch({});
    f.calls.length = 0;
    const lib = new Library(settings, f);
    const opts = { licenseDownload: x => shutterstock.license(x, { key: 'tok', fetchFn: f, settings }) };
    await assert.rejects(lib.ensure(shutterstock.asset(ROW), opts), /Nothing was charged/);
    assert.equal(lib.presentFiles(lib.readIndex().items['shutterstock:image:991']).length, 0);
});

test('an unclear answer to a purchase never says nothing was charged', async () => {
    const answer = (status, json) => async () => ({ ok: status < 400, status, json });
    const buy = fetchFn => shutterstock.license(shutterstock.asset(ROW), { key: 'tok', fetchFn, settings: tempSettings({ shutterstockKey: 'tok' }) });
    const cut = async () => { throw new SyntaxError('Unexpected end of JSON input'); };
    for (const fetchFn of [answer(502, cut), answer(200, cut), answer(200, async () => ({ data: [{}] }))])
        await assert.rejects(buy(fetchFn), e => /may have been bought/.test(e.message) && !/Nothing was charged/.test(e.message));
    await assert.rejects(buy(answer(200, async () => ({ data: [{ error: 'No credits' }] }))), /No credits\)\. Nothing was charged/);
});

test('key test uses the free subscriptions call', async () => {
    const ok = fakeFetch({ 'https://api.shutterstock.com/v2/user/subscriptions': { data: [] } });
    assert.equal((await testKey('shutterstock', 'tok', ok)).ok, true);
    assert.equal((await testKey('shutterstock', 'bad', fakeFetch({}))).ok, false);
});
