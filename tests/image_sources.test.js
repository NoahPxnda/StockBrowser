// Flickr, Smithsonian and Cleveland Museum of Art: parsing, licence filtering, Openverse duplicates, key tests.
const test = require('node:test');
const assert = require('node:assert');
const flickr = require('../plugin/core/sources/flickr');
const smithsonian = require('../plugin/core/sources/smithsonian');
const { cleveland } = require('../plugin/core/sources/museums');
const openverse = require('../plugin/core/sources/openverse');
const { canonicalKey } = require('../plugin/core/sources/common');
const { Searcher } = require('../plugin/core/search');
const { testKey } = require('../plugin/core/keytest');
const { usageText } = require('../plugin/core/usage');
const { tempSettings, fakeFetch } = require('./helpers');

const FLICKR_PHOTO = {
    id: '5001', owner: '12345@N01', ownername: 'Jo Photo', title: 'Harbour', license: '4', tags: 'sea boat',
    url_q: 'https://live.staticflickr.com/q.jpg', url_m: 'https://live.staticflickr.com/m.jpg', width_m: 500, height_m: 333,
    url_l: 'https://live.staticflickr.com/l.jpg', width_l: 1024, height_l: 683, url_o: 'https://live.staticflickr.com/o.jpg', width_o: 4000, height_o: 2667,
};
const SI_ROW = {
    title: 'Le Blessé',
    content: {
        descriptiveNonRepeating: {
            record_link: 'https://collection.cooperhewitt.org/objects/1', data_source: 'Cooper Hewitt',
            online_media: { media: [
                { type: 'Images', idsId: 'LOCKED-1', usage: { access: 'Usage conditions apply' }, width: 100, height: 100 },
                { type: 'Images', idsId: 'CHSDM-1', usage: { access: 'CC0' }, width: 6720, height: 4148,
                  resources: [{ label: 'High-resolution JPEG', url: 'https://ids.si.edu/ids/download?id=CHSDM-1.jpg', width: 7037, height: 4344 }] },
            ] },
        },
        freetext: { name: [{ label: 'Designer', content: 'Charles de Saint-Aubin, French, 1721–1786' }] },
        indexedStructured: { object_type: ['Print'], topic: ['Insects'] },
    },
};

test('Flickr photo: licence, credit, sizes; all-rights-reserved is dropped', () => {
    const a = flickr.asset(FLICKR_PHOTO);
    assert.equal(a.key, 'flickr:image:5001');
    assert.equal(a.license, 'CC BY');
    assert.equal(a.credit, true);
    assert.equal(a.pageUrl, 'https://www.flickr.com/photos/12345@N01/5001');
    assert.deepEqual(a.variants.map(v => v.quality), ['large', 'original']);
    assert.equal(a.tags, 'sea, boat');
    assert.equal(flickr.asset({ ...FLICKR_PHOTO, license: '0' }), null);
    const nc = flickr.asset({ ...FLICKR_PHOTO, license: '2' });
    assert.equal(nc.nc, true);
    const pd = flickr.asset({ ...FLICKR_PHOTO, license: '7' });
    assert.equal(pd.license, 'No known copyright restrictions');
    assert.equal(pd.credit, false);
    assert.match(usageText(a), /licensed under CC BY.*via Flickr/);
});

test('Flickr search asks only for reusable licences and reports key errors', async () => {
    const seen = [];
    const f = async url => { seen.push(url); return { ok: true, status: 200, json: async () => ({ stat: 'ok', photos: { page: 1, pages: 3, total: '250', photo: [FLICKR_PHOTO] } }) }; };
    const r = await flickr.search({ query: 'sea', page: 1, perPage: 30, commercialOnly: true }, { key: 'K', fetchFn: f });
    assert.equal(r.items.length, 1);
    assert.equal(r.hasMore, true);
    assert.equal(new URL(seen[0]).searchParams.get('license'), '4,5,6,7,8,9,10');
    await flickr.search({ query: 'sea', page: 1, perPage: 30 }, { key: 'K', fetchFn: f });
    assert.ok(!new URL(seen[1]).searchParams.get('license').split(',').includes('0'));
    const bad = async () => ({ ok: true, status: 200, json: async () => ({ stat: 'fail', code: 100, message: 'Invalid API Key' }) });
    await assert.rejects(flickr.search({ query: 'x', page: 1, perPage: 30 }, { key: 'K', fetchFn: bad }), e => e.needsKey === true);
    await assert.rejects(flickr.search({ query: 'x', page: 1, perPage: 30 }, { key: '', fetchFn: f }), e => e.needsKey === true);
});

test('Smithsonian: first CC0 picture only, CC0 query', async () => {
    const a = smithsonian.asset(SI_ROW);
    assert.equal(a.key, 'smithsonian:image:CHSDM-1');
    assert.equal(a.license, 'CC0');
    assert.equal(a.credit, false);
    assert.equal(a.author, 'Charles de Saint-Aubin');
    assert.equal(a.tags, 'Print, Insects');
    assert.equal(a.variants[1].url, 'https://ids.si.edu/ids/download?id=CHSDM-1.jpg');
    assert.equal(smithsonian.asset({ content: { descriptiveNonRepeating: { online_media: { media: [{ type: 'Images', idsId: 'X', usage: { access: 'Usage conditions apply' } }] } } } }), null);
    let url = '';
    const f = async u => { url = u; return { ok: true, status: 200, json: async () => ({ response: { rowCount: 100, rows: [SI_ROW] } }) }; };
    const r = await smithsonian.search({ query: 'butter"fly', page: 2, perPage: 30 }, { key: 'K', fetchFn: f });
    const q = new URL(url).searchParams;
    assert.match(q.get('q'), /^butter fly AND online_media_type:"Images" AND media_usage:"CC0"$/);
    assert.equal(q.get('start'), '30');
    assert.equal(r.hasMore, true);
});

test('Cleveland: CC0 only', async () => {
    const o = { id: 7, title: 'Cat Coffin', url: 'https://clevelandart.org/art/1917.998', share_license_status: 'CC0', creators: [{ description: 'Anon (Egyptian, 300 BCE)' }],
        images: { web: { url: 'https://cdn/w.jpg', width: '630', height: '893' }, print: { url: 'https://cdn/p.jpg', width: '2398', height: '3400' } }, type: 'Funerary Equipment' };
    const f = async () => ({ ok: true, status: 200, json: async () => ({ info: { total: 50 }, data: [o, { ...o, id: 8, share_license_status: 'Copyrighted' }, { ...o, id: 9, images: {} }] }) });
    const r = await cleveland.search({ query: 'cat', page: 1, perPage: 30 }, { fetchFn: f });
    assert.deepEqual(r.items.map(x => x.key), ['cleveland:image:7']);
    assert.equal(r.items[0].author, 'Anon');
    assert.equal(r.items[0].variants[0].url, 'https://cdn/p.jpg');
});

test('Openverse copies of Flickr and Smithsonian photos get our keys', () => {
    assert.equal(canonicalKey('https://www.flickr.com/photos/12345@N01/5001', 'image'), 'flickr:image:5001');
    assert.equal(canonicalKey('https://www.flickr.com/photos/jo/5001/in/photostream', 'image'), 'flickr:image:5001');
    assert.equal(canonicalKey('https://ids.si.edu/ids/deliveryService?id=CHSDM-1', 'image'), 'smithsonian:image:CHSDM-1');
    const ov = openverse.imageAsset({ id: 'x', title: 'Harbour', foreign_landing_url: 'https://www.flickr.com/photos/12345@N01/5001', url: 'https://live.staticflickr.com/o.jpg', license: 'by', license_url: 'https://creativecommons.org/licenses/by/2.0/', source: 'flickr' });
    assert.equal(ov.key, 'flickr:image:5001');
    const si = openverse.imageAsset({ id: 'y', title: 'Print', foreign_landing_url: 'https://www.si.edu/object/abc', url: 'https://ids.si.edu/ids/deliveryService?id=CHSDM-1', license: 'cc0', source: 'smithsonian' });
    assert.equal(si.key, 'smithsonian:image:CHSDM-1');
});

test('Searcher: the same Flickr photo from Openverse shows once', async () => {
    const s = tempSettings({ flickrKey: 'K', disabledSources: [], knownSources: ['flickr', 'smithsonian', 'cleveland', 'unsplash', 'wikimedia', 'met', 'nasa'] });
    const ovPhoto = { id: 'x', title: 'Harbour', foreign_landing_url: 'https://www.flickr.com/photos/12345@N01/5001', url: 'https://live.staticflickr.com/o.jpg', license: 'by', license_url: 'https://creativecommons.org/licenses/by/2.0/', source: 'flickr', thumbnail: 't' };
    const f = fakeFetch({});
    const fetchFn = async (url, o) => {
        if (url.startsWith('https://www.flickr.com/services/rest/')) return { ok: true, status: 200, json: async () => ({ stat: 'ok', photos: { pages: 1, total: '1', photo: [FLICKR_PHOTO] } }) };
        if (url.startsWith('https://api.openverse.org/')) return { ok: true, status: 200, json: async () => ({ result_count: 1, page_count: 1, results: [ovPhoto] }) };
        return f(url, o);
    };
    const searcher = new Searcher(s, fetchFn);
    const res = await searcher.search({ site: 'all', kind: 'image', query: 'harbour', page: 1 });
    assert.equal(res.items.filter(a => a.key === 'flickr:image:5001').length, 1);
    assert.equal(res.items.find(a => a.key === 'flickr:image:5001').source, 'flickr', 'our own result wins over the copy');
});

test('key tests: Flickr (error in the body) and Smithsonian (403)', async () => {
    const reply = (status, body) => async () => ({ ok: status === 200, status, json: async () => body, text: async () => JSON.stringify(body) });
    assert.equal((await testKey('flickr', 'k', reply(200, { stat: 'ok' }))).ok, true);
    assert.equal((await testKey('flickr', 'k', reply(200, { stat: 'fail', code: 100 }))).ok, false);
    assert.equal((await testKey('smithsonian', 'k', reply(200, {}))).ok, true);
    assert.equal((await testKey('smithsonian', 'k', reply(403, { error: { code: 'API_KEY_INVALID' } }))).ok, false);
});

// Chunk 116: Illustrations type. Sources get { kind: 'image', illustration: true } (see ASK in search.js).
const pixabay = require('../plugin/core/sources/pixabay');
const wikimedia = require('../plugin/core/sources/wikimedia');
const { kindLabel } = require('../plugin/core/search');
const recorder = body => {
    const seen = [];
    const f = async url => { seen.push(new URL(url)); return { ok: true, status: 200, json: async () => (typeof body === 'function' ? body(new URL(url)) : body) }; };
    f.seen = seen;
    return f;
};
const hit = (id, extra = {}) => ({ id, tags: 'a, b', user: 'u', user_id: 1, pageURL: 'https://pixabay.com/x', webformatURL: `https://p/${id}_640.png`, largeImageURL: `https://p/${id}_1280.png`, imageWidth: 100, imageHeight: 80, ...extra });

test('Pixabay illustrations: illustration + vector requests, interleaved, vectorURL becomes an SVG variant', async () => {
    const f = recorder(u => u.searchParams.get('image_type') === 'vector'
        ? { totalHits: 5, hits: [hit(10, { vectorURL: 'https://p/10.svg' }), hit(11)] }
        : { totalHits: 100, hits: [hit(1), hit(2)] });
    const r = await pixabay.search({ query: 'cat', kind: 'image', illustration: true, page: 1, perPage: 30 }, { key: 'K', fetchFn: f });
    assert.deepEqual(f.seen.map(u => u.searchParams.get('image_type')).sort(), ['illustration', 'vector']);
    assert.equal(f.seen[0].searchParams.get('per_page'), '15');
    assert.deepEqual(r.items.map(a => a.id), ['1', '10', '2', '11']);
    assert.equal(r.total, 105);
    assert.equal(r.hasMore, true);
    const vec = r.items[1];
    assert.ok(vec.illustration && vec.tags.includes('vector') && vec.kind === 'image');
    assert.ok(vec.variants.some(v => v.ext === 'svg'));
    assert.ok(r.items[3].variants.every(v => v.ext !== 'svg') && r.items[3].variants.some(v => v.url.endsWith('11_1280.png')));
});

test('Pixabay photos still ask for photo only', async () => {
    const f = recorder({ totalHits: 1, hits: [hit(1)] });
    await pixabay.search({ query: 'cat', kind: 'image', page: 1, perPage: 30 }, { key: 'K', fetchFn: f });
    assert.equal(f.seen.length, 1);
    assert.equal(f.seen[0].searchParams.get('image_type'), 'photo');
});

test('Openverse illustrations ask for category=illustration and keep licence fields', async () => {
    const f = recorder({ result_count: 1, page_count: 1, results: [{ id: 'o1', title: 'Fox', url: 'https://o/fox.png', thumbnail: 'https://o/t.png', license: 'by', license_url: 'https://creativecommons.org/licenses/by/4.0/', creator: 'Ann', attribution: 'Fox by Ann' }] });
    const r = await openverse.search({ query: 'fox', kind: 'image', illustration: true, page: 1, perPage: 30 }, { fetchFn: f });
    assert.equal(f.seen[0].pathname, '/v1/images/');
    assert.equal(f.seen[0].searchParams.get('category'), 'illustration');
    assert.equal(r.items[0].credit, true);
    assert.ok(r.items[0].illustration && r.items[0].license);
});

test('Wikimedia illustrations search drawings, keep SVG, keep licence text', async () => {
    const f = recorder({ query: { pages: { 1: { pageid: 1, index: 1, title: 'File:Owl.svg', imageinfo: [{ url: 'https://w/Owl.svg', thumburl: 'https://w/t.png', width: 10, height: 10, extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' }, LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0/' } } }] } } } });
    const r = await wikimedia.search({ query: 'owl', kind: 'image', illustration: true, page: 1, perPage: 30 }, { fetchFn: f });
    assert.match(f.seen[0].searchParams.get('gsrsearch'), /filetype:drawing/);
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].license, 'CC BY-SA 4.0');
    assert.ok(r.items[0].illustration);
});

test('Searcher: illustration type only asks sources that list it', async () => {
    const f = recorder({ totalHits: 0, hits: [] });
    const s = new Searcher(tempSettings({ pixabayKey: 'K' }), f);
    assert.deepEqual(s.sourcesFor('all', 'illustration').sort(), ['openverse', 'pixabay']); // Wikimedia starts switched off
    assert.deepEqual(s.sourcesFor('wikimedia', 'illustration'), []);
    s.settings.update({ knownSources: ['wikimedia'], disabledSources: [] });
    assert.deepEqual(s.sourcesFor('wikimedia', 'illustration'), ['wikimedia']);
    assert.ok(!s.sourcesFor('all', 'illustration').includes('pexels'));
    assert.equal(kindLabel('illustration'), 'no illustrations');
});

test('Flickr marks API access as paid without treating photos as paid downloads', async () => {
    const site = require('../plugin/core/search').sourceInfo().find(s => s.name === 'flickr');
    assert.equal(site.paid, true);
    const photo = flickr.asset(FLICKR_PHOTO);
    assert.ok(!photo.paid && photo.variants.every(v => !v.paid));
    await assert.rejects(flickr.search({ query: 'sea' }, { key: '' }), /Flickr Pro/);
});

test('Pixabay photos are not labelled as illustrations', async () => {
    const f = recorder({ totalHits: 2, hits: [hit(1), hit(2)] });
    const r = await pixabay.search({ query: 'cat', kind: 'image', page: 1, perPage: 30 }, { key: 'K', fetchFn: f });
    assert.deepEqual(r.items.map(a => [a.illustration, a.tags]), [[undefined, 'a, b'], [undefined, 'a, b']]);
});
