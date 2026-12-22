// Chunk 122: Coverr (video + music), Europeana, Library of Congress. Fixtures follow each site's docs.
const test = require('node:test');
const assert = require('node:assert');
const { Searcher, resolveAsset } = require('../plugin/core/search');
const { testKey } = require('../plugin/core/keytest');
const { tempSettings, fakeFetch } = require('./helpers');

const on = (patch = {}) => tempSettings({ disabledSources: [], knownSources: ['coverr', 'europeana', 'loc'], ...patch });

const COVERR_VIDEO = {
    page: 0, pages: 3, page_size: 30, total: 70,
    hits: [{
        id: 'S1Yb', title: 'Circular saw', thumbnail: 'https://storage.coverr.co/t/x', poster: 'https://storage.coverr.co/p/x', tags: ['saw', 'wood'],
        duration: 11.6, max_width: 2048, max_height: 1152,
        urls: { mp4: 'https://storage.coverr.co/videos/x?token=a', mp4_preview: 'https://storage.coverr.co/videos/x/p?token=a', mp4_download: 'https://storage.coverr.co/videos/x/d?token=a' },
    }],
};
const COVERR_AUDIO = {
    page: 0, pages: 1, page_size: 30, total: 1,
    hits: [{ id: 'a1', title: 'Sunny Day', slug: 'sunny-day', duration: 120, genres: ['pop'], moods: ['happy'], urls: { preview: 'https://storage.coverr.co/a/p.mp3', masterDownload: 'https://storage.coverr.co/a/m.mp3' } }],
};

test('Coverr video: x-api-key header, 0-based pages, variant and licence', async () => {
    const f = fakeFetch({ 'https://api.coverr.co/videos?query=saw&page=0&page_size=30&sort=popular&urls=true': COVERR_VIDEO });
    const r = await new Searcher(on({ coverrKey: 'k' }), f).search({ site: 'coverr', kind: 'video', query: 'saw', page: 1 });
    assert.equal(r.errors.length, 0);
    const [a] = r.items;
    assert.equal(a.key, 'coverr:video:S1Yb');
    assert.equal(a.variants[0].url, 'https://storage.coverr.co/videos/x/d?token=a');
    assert.equal(a.variants[0].quality, '1440p');
    assert.equal(a.license, 'Coverr licence (free to use)');
    assert.equal(r.hasMore, true);
    assert.equal(f.calls[0].opts.headers['x-api-key'], 'k');
});

test('Coverr music comes from /audios and is categorised as music', async () => {
    const f = fakeFetch({ 'https://api.coverr.co/audios?query=sun&page=0&page_size=30&sort=popular': COVERR_AUDIO });
    const r = await new Searcher(on({ coverrKey: 'k' }), f).search({ site: 'coverr', kind: 'music', query: 'sun', page: 1 });
    assert.equal(r.errors.length, 0);
    assert.equal(r.items[0].category, 'music');
    assert.equal(r.items[0].variants[0].url, 'https://storage.coverr.co/a/m.mp3');
    assert.match(r.items[0].tags, /pop/);
});

test('Coverr without a key asks for one; a 429 explains the hourly limit', async () => {
    const none = await new Searcher(on(), fakeFetch({})).search({ site: 'coverr', kind: 'video', query: 'x', page: 1 });
    assert.equal(none.errors[0].needsKey, true);
    const limited = async () => ({ ok: false, status: 429, text: async () => '' });
    const r = await new Searcher(on({ coverrKey: 'k' }), limited).search({ site: 'coverr', kind: 'video', query: 'x', page: 1 });
    assert.match(r.errors[0].message, /50 searches an hour/);
});

const EUROPEANA = {
    success: true, totalResults: 40,
    items: [
        { id: '/9200/abc', title: ['Harbour 1930'], edmPreview: ['https://api.europeana.eu/thumb/abc'], edmIsShownBy: ['https://media.example.eu/abc.mp4'], rights: ['http://creativecommons.org/publicdomain/mark/1.0/'], dcCreator: ['Film Archive'], guid: 'https://www.europeana.eu/item/9200/abc' },
        { id: '/9200/page', title: ['Only a web page'], edmIsShownBy: ['https://media.example.eu/watch?v=1'], rights: ['http://creativecommons.org/licenses/by/4.0/'] },
    ],
};

test('Europeana: maps rights per record and drops records without a direct video file', async () => {
    const url = 'https://api.europeana.eu/record/v2/search.json?wskey=k&query=harbour&rows=30&start=1&media=true&reusability=open&qf=TYPE%3AVIDEO';
    const r = await new Searcher(on({ europeanaKey: 'k' }), fakeFetch({ [url]: EUROPEANA })).search({ site: 'europeana', kind: 'video', query: 'harbour', page: 1 });
    assert.equal(r.errors.length, 0);
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].license, 'Public domain');
    assert.equal(r.items[0].credit, false);
    assert.equal(r.items[0].variants[0].url, 'https://media.example.eu/abc.mp4');
    assert.equal(r.hasMore, true);
});

test('Europeana without a key asks for one', async () => {
    const r = await new Searcher(on(), fakeFetch({})).search({ site: 'europeana', kind: 'video', query: 'x', page: 1 });
    assert.equal(r.errors[0].needsKey, true);
});

const LOC_SEARCH = {
    results: [{ id: 'http://www.loc.gov/item/00694239/', title: 'Edison kinetoscope', image_url: ['https://tile.loc.gov/a.gif'], rights: 'No known restrictions on publication.' }],
    pagination: { total: 55, next: 'https://www.loc.gov/film-and-videos/?sp=2' },
};
const LOC_ITEM = {
    item: { rights_advisory: 'No known copyright restrictions.' },
    resources: [{ files: [[{ mimetype: 'image/jpeg', url: 'https://tile.loc.gov/x.jpg' }, { mimetype: 'video/mp4', url: 'http://tile.loc.gov/v.mp4', size: 5000 }]] }],
};

test('Library of Congress: no key, files looked up when needed, public domain mapped', async () => {
    const f = fakeFetch({
        'https://www.loc.gov/film-and-videos/?fo=json&c=30&sp=1&at=results%2Cpagination&q=edison': LOC_SEARCH,
        'https://www.loc.gov/item/00694239/?fo=json': LOC_ITEM,
    });
    const s = new Searcher(tempSettings({ disabledSources: [], knownSources: ['loc'] }), f);
    const r = await s.search({ site: 'loc', kind: 'video', query: 'edison', page: 1 });
    assert.equal(r.errors.length, 0);
    const [a] = r.items;
    assert.equal(a.key, 'loc:video:00694239');
    assert.equal(a.lazy, true);
    assert.equal(r.hasMore, true);
    const full = await resolveAsset(a, f);
    assert.equal(full.variants[0].url, 'https://tile.loc.gov/v.mp4');
    assert.equal(full.license, 'Public domain');
});

test('Library of Congress starts switched off; the new sites are listed', () => {
    const { applyNewSourceDefaults, sourceInfo } = require('../plugin/core/search');
    const s = tempSettings({ disabledSources: [], knownSources: [] });
    applyNewSourceDefaults(s);
    assert.ok(s.get('disabledSources').includes('loc'));
    assert.ok(!s.get('disabledSources').includes('coverr'));
    const info = Object.fromEntries(sourceInfo().map(x => [x.name, x]));
    assert.equal(info.coverr.keySetting, 'coverrKey');
    assert.deepEqual(info.coverr.kinds, ['video', 'music']);
    assert.equal(info.europeana.needsKey, true);
    assert.equal(info.loc.needsKey, false);
});

test('key tests: Coverr sends the header, Europeana puts the key in the address', async () => {
    const f = fakeFetch({ 'https://api.coverr.co/videos?page_size=1': {}, 'https://api.europeana.eu/record/v2/search.json?query=film&rows=1&wskey=k': {} });
    assert.equal((await testKey('coverr', 'k', f)).ok, true);
    assert.equal(f.calls[0].opts.headers['x-api-key'], 'k');
    assert.equal((await testKey('europeana', 'k', f)).ok, true);
});

test('Library of Congress: only a clear public domain statement counts as public domain', async () => {
    const rights = async text => {
        const f = fakeFetch({
            'https://www.loc.gov/film-and-videos/?fo=json&c=30&sp=1&at=results%2Cpagination&q=edison': { ...LOC_SEARCH, results: [{ ...LOC_SEARCH.results[0], rights: '' }] },
            'https://www.loc.gov/item/00694239/?fo=json': { ...LOC_ITEM, item: { rights_advisory: text } },
        });
        const r = await new Searcher(tempSettings({ disabledSources: [], knownSources: ['loc'] }), f).search({ site: 'loc', kind: 'video', query: 'edison', page: 1 });
        assert.equal(r.items[0].rightsUnknown, true, 'unknown until the item page is read');
        const a = await resolveAsset(r.items[0], f);
        return [a.license === 'Public domain', !!a.rightsUnknown];
    };
    assert.deepEqual(await rights('This film is in the public domain.'), [true, false]);
    for (const text of ['This film is not in the public domain.', 'Some items may not be in the public domain.', "It isn't in the public domain."])
        assert.deepEqual(await rights(text), [false, true], text);
});
