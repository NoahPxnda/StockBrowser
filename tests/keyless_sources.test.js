// Openverse, NASA and Internet Archive, plus duplicate merging across sites.
const test = require('node:test');
const assert = require('node:assert');
const openverse = require('../plugin/core/sources/openverse');
const nasa = require('../plugin/core/sources/nasa');
const ccmixter = require('../plugin/core/sources/ccmixter');
const archive = require('../plugin/core/sources/archive');
const { canonicalKey, licenseInfo, pickVideoVariant } = require('../plugin/core/sources/common');
const { Searcher, dedupe, SOURCES } = require('../plugin/core/search');
const { applyFilters } = require('../plugin/core/filters');
const { Library } = require('../plugin/core/library');
const path = require('path');
const { tempSettings, tempDir, fakeFetch } = require('./helpers');

// Trimmed from real responses.
const OV_FREESOUND = {
    id: 'eab8a6e2', title: 'Deep Whoosh #1', foreign_landing_url: 'https://freesound.org/people/Kinoton/sounds/351256',
    url: 'https://cdn.freesound.org/previews/351/351256_2247456-hq.mp3', creator: 'Kinoton', license: 'cc0',
    license_url: 'https://creativecommons.org/publicdomain/zero/1.0/', source: 'freesound', filetype: 'mp3', duration: 3155, tags: [{ name: 'whoosh' }],
};
const OV_JAMENDO = {
    id: 'j1', title: 'Calm Piano', foreign_landing_url: 'https://www.jamendo.com/track/1', url: 'https://prod-1.storage.jamendo.com/?trackid=1&format=mp31',
    creator: 'Someone', license: 'by-nc-sa', license_url: 'https://creativecommons.org/licenses/by-nc-sa/3.0/', source: 'jamendo', filetype: 'mp3',
    duration: 180000, genres: ['ambient'], thumbnail: 'https://api.openverse.org/v1/audio/j1/thumb/', tags: [],
};

test('license codes and URLs', () => {
    assert.deepEqual(licenseInfo('cc0'), { license: 'CC0', credit: false, nc: false });
    assert.equal(licenseInfo('pdm').license, 'Public domain');
    assert.equal(licenseInfo('http://creativecommons.org/licenses/publicdomain/').credit, false);
    assert.equal(licenseInfo('https://creativecommons.org/licenses/by-nc-sa/3.0/').nc, true);
    assert.equal(licenseInfo('https://creativecommons.org/licenses/by/4.0/').license, 'CC BY');
    assert.equal(licenseInfo('by-nc-nd').license, 'CC BY-NC-ND (no commercial use)');
    assert.equal(licenseInfo('').rightsUnknown, true);
});

test('canonical keys for links into sites we search directly', () => {
    assert.equal(canonicalKey('https://freesound.org/people/Kinoton/sounds/351256', 'audio'), 'freesound:audio:351256');
    assert.equal(canonicalKey('https://freesound.org/s/42/', 'audio'), 'freesound:audio:42');
    assert.equal(canonicalKey('https://images.nasa.gov/details/PIA14417', 'image'), 'nasa:image:PIA14417');
    assert.equal(canonicalKey('https://archive.org/details/QUOTES14', 'video'), 'archive:video:QUOTES14');
    assert.equal(canonicalKey('https://www.pexels.com/photo/blue-sky-123/', 'image'), 'pexels:image:123');
    assert.equal(canonicalKey('https://pixabay.com/photos/sky-clouds-55/', 'image'), 'pixabay:image:55');
    assert.equal(canonicalKey('https://www.flickr.com/photos/x/1', 'image'), 'flickr:image:1');
    assert.equal(canonicalKey('https://example.com/photos/x/1', 'image'), null);
});

test('openverse: a Freesound sound gets the Freesound key and waveform', () => {
    const a = openverse.audioAsset(OV_FREESOUND);
    assert.equal(a.key, 'freesound:audio:351256');
    assert.equal(a.source, 'openverse');
    assert.equal(a.duration, 3.155, 'Openverse gives milliseconds');
    assert.equal(a.thumb, 'https://cdn.freesound.org/displays/351/351256_2247456_wave_M.png');
    assert.equal(a.variants[0].quality, 'hq-mp3', 'same quality name as Freesound, so the library matches');
    const m = openverse.audioAsset(OV_JAMENDO);
    assert.equal(m.key, 'jamendo:audio:1', 'a Jamendo track found through Openverse is the same result as on Jamendo');
    assert.equal(m.category, 'music');
    assert.equal(m.nc, true);
    assert.equal(m.thumbIsArt, true);
});

test('openverse leaves out Freesound when we search Freesound directly', async () => {
    const urls = [];
    const f = async url => { urls.push(url); return { ok: true, status: 200, json: async () => ({ results: [], page_count: 0 }) }; };
    await new Searcher(tempSettings({ freesoundKey: 'K' }), f).search({ site: 'openverse', kind: 'audio', query: 'boom', page: 1 });
    assert.match(urls[0], /excluded_source=freesound/);
    assert.match(urls[0], /page_size=20/);
    urls.length = 0;
    await new Searcher(tempSettings({ freesoundKey: '' }), f).search({ site: 'openverse', kind: 'audio', query: 'boom', page: 1 });
    assert.doesNotMatch(urls[0], /excluded_source/, 'no Freesound key: Openverse is the way to get those sounds');
});

test('switched-off sites are left out of All', async () => {
    const asked = [];
    const f = async url => { asked.push(new URL(url).hostname); return { ok: true, status: 200, json: async () => ({}) }; };
    const settings = tempSettings({ freesoundKey: 'K', disabledSources: ['archive', 'freesound'] });
    const s = new Searcher(settings, f);
    await s.search({ site: 'all', kind: 'audio', query: 'boom', page: 1 });
    assert.deepEqual(asked, ['api.openverse.org']);
    assert.deepEqual(s.nativeSources(), [], 'Freesound off -> Openverse may return Freesound sounds');
});

test('duplicates across sites are merged, the site itself wins', () => {
    const fs = { key: 'freesound:audio:1', source: 'freesound' };
    const ov = { key: 'freesound:audio:1', source: 'openverse' };
    const other = { key: 'openverse:audio:x', source: 'openverse' };
    const { items, dupes } = dedupe(['freesound', 'openverse'], [[fs], [ov, other]]);
    assert.deepEqual(items.map(i => i.source), ['freesound', 'openverse']);
    assert.equal(items[0], fs);
    assert.equal(dupes, 1);
});

test('same sound via Openverse and Freesound is one library entry', async () => {
    const settings = tempSettings();
    const fetchFn = fakeFetch({ [OV_FREESOUND.url]: Buffer.from('mp3') });
    const lib = new Library(settings, fetchFn);
    await lib.ensure(openverse.audioAsset(OV_FREESOUND));
    const viaFreesound = {
        key: 'freesound:audio:351256', source: 'freesound', id: '351256', kind: 'audio', title: 'Deep Whoosh #1',
        variants: [{ quality: 'hq-mp3', url: 'https://other-url.example/x.mp3', ext: 'mp3' }],
    };
    const r = await lib.ensure(viaFreesound);
    assert.equal(r.reused, true);
    assert.equal(fetchFn.count(OV_FREESOUND.url), 1);
    assert.equal(fetchFn.count('https://other-url.example/x.mp3'), 0);
});

test('nasa: search parsing, podcasts dropped, files looked up later', async () => {
    const search = {
        collection: {
            metadata: { total_hits: 2 }, links: [{ rel: 'next' }],
            items: [{
                href: 'http://images-assets.nasa.gov/video/A B/collection.json',
                data: [{ nasa_id: 'A B', title: 'Launch', media_type: 'video', keywords: ['rocket'], center: 'KSC' }],
                links: [{ href: 'https://images-assets.nasa.gov/video/A B/A B~thumb.jpg', rel: 'preview' }],
            }],
        },
    };
    const files = ['orig', 'large', 'medium', 'small', 'preview'].map(n => `http://images-assets.nasa.gov/video/A B/A B~${n}.mp4`).concat(['http://images-assets.nasa.gov/video/A B/A B.vtt']);
    const f = async url => ({ ok: true, status: 200, json: async () => (url.includes('collection.json') ? files : search) });
    const r = await nasa.search({ query: 'launch', kind: 'video', page: 1, perPage: 30 }, { fetchFn: f });
    const a = r.items[0];
    assert.equal(a.key, 'nasa:video:A B');
    assert.equal(a.lazy, true);
    assert.equal(a.manifest, 'https://images-assets.nasa.gov/video/A%20B/collection.json');
    assert.equal(a.thumb, 'https://images-assets.nasa.gov/video/A%20B/A%20B~thumb.jpg');
    const full = await nasa.resolve(a, f);
    assert.equal(full.lazy, false);
    assert.deepEqual(full.variants.map(v => v.quality), ['original', '1080p', '720p', 'sd']);
    assert.match(full.preview, /~preview\.mp4$/);
    assert.equal(pickVideoVariant(full.variants, '1080p').quality, '1080p');
    assert.equal(pickVideoVariant(full.variants, '4k').quality, 'original');
    assert.ok(nasa.KINDS.includes('audio'), 'NASA sound is a type now');
});

test('nasa sound stays out of the All tab but is searched on its own tab', () => {
    const s = new Searcher(tempSettings({ knownSources: Object.keys(SOURCES) }), async () => ({}));
    assert.ok(!s.sourcesFor('all', 'audio').includes('nasa'));
    assert.ok(s.sourcesFor('nasa', 'audio').includes('nasa'));
    assert.ok(s.sourcesFor('all', 'video').includes('nasa'), 'only the sound type is left out');
});

const CCM = [{
    upload_id: 71229, upload_name: 'Quiet Piano', user_name: 'matthew_c_wright', user_real_name: 'Matthew', file_page_url: 'https://ccmixter.org/files/matthew_c_wright/71229',
    artist_page_url: 'https://ccmixter.org/people/matthew_c_wright', license_url: 'https://creativecommons.org/licenses/by/4.0/',
    upload_extra: { usertags: 'instrumental,calm_piano' },
    files: [{ file_format_info: { 'media-type': 'audio', 'default-ext': 'flac', ps: '3:29' }, download_url: 'https://ccmixter.org/content/m/q.flac' },
        { file_format_info: { 'media-type': 'audio', 'default-ext': 'mp3', ps: '3:29' }, download_url: 'https://ccmixter.org/content/m/q.mp3' }],
}, { upload_id: 2, upload_name: 'NC loop', user_name: 'u', license_url: 'https://creativecommons.org/licenses/by-nc/3.0/', files: [{ file_format_info: { 'media-type': 'audio', 'default-ext': 'mp3', ps: '0:10' }, download_url: 'https://ccmixter.org/content/u/n.mp3' }] },
{ upload_id: 3, upload_name: 'Zip only', user_name: 'u', license_url: 'https://creativecommons.org/licenses/by/4.0/', files: [{ file_format_info: { 'media-type': 'archive', 'default-ext': 'zip' }, download_url: 'https://ccmixter.org/content/u/z.zip' }] }];

test('ccmixter: music assets with license, mp3 preview and duration; no audio file is dropped', async () => {
    const urls = [];
    const f = async url => { urls.push(url); return { ok: true, status: 200, json: async () => CCM }; };
    const r = await ccmixter.search({ query: 'piano', page: 2, perPage: 20, maxDuration: 60, commercialOnly: false }, { fetchFn: f });
    assert.deepEqual(r.items.map(a => a.id), ['2'], 'too long and non-audio uploads are dropped');
    const all = await ccmixter.search({ query: 'piano', page: 1, perPage: 20 }, { fetchFn: f });
    const a = all.items[0];
    assert.equal(a.key, 'ccmixter:audio:71229');
    assert.equal(a.category, 'music');
    assert.equal(a.duration, 209);
    assert.equal(a.license, 'CC BY');
    assert.equal(a.credit, true);
    assert.equal(a.preview, 'https://ccmixter.org/content/m/q.mp3');
    assert.deepEqual(a.variants.map(v => v.ext), ['mp3', 'flac']);
    const com = await ccmixter.search({ query: 'x', page: 1, perPage: 20, commercialOnly: true }, { fetchFn: f });
    assert.deepEqual(com.items.map(x => x.id), ['71229'], 'commercial-only hides NC');
    assert.ok(urls.some(u => /offset=20/.test(u) && /search=piano/.test(u)));
});

test('archive: picks the main file and its renditions', async () => {
    const meta = {
        files: [
            { name: 'clip.jpg', format: 'JPEG' },
            { name: 'Ohioan.mp4', format: 'h.264', size: '253793222', length: '2442.98', width: '640', height: '480' },
            { name: 'Ohioan_512kb.mp4', format: '512Kb MPEG4', size: '90000000', length: '2442.9', width: '320', height: '240' },
            { name: 'short.mp4', format: 'h.264', size: '1000', length: '3', width: '1920', height: '1080' },
            { name: 'Ohioan.ogv', format: 'Ogg Video', size: '1', length: '2442' },
        ],
    };
    const f = async () => ({ ok: true, status: 200, json: async () => meta });
    const a = archive.asset({ identifier: 'ohio', title: 'Ohio', licenseurl: 'http://creativecommons.org/publicdomain/zero/1.0/' }, 'video');
    const full = await archive.resolve(a, f);
    // Both renditions are "sd", so only the bigger one is offered for download; the short unrelated clip is ignored.
    assert.deepEqual(full.variants.map(v => v.url.split('/').pop()), ['Ohioan.mp4']);
    assert.equal(full.duration, 2442.98);
    assert.match(full.preview, /Ohioan_512kb\.mp4$/, 'hover uses the small file, not the 250 MB one');
    assert.equal(full.license, 'CC0');
});

test('archive search only asks for openly licensed items', async () => {
    const urls = [];
    const f = async url => { urls.push(decodeURIComponent(url.replace(/\+/g, ' '))); return { ok: true, status: 200, json: async () => ({ response: { docs: [], numFound: 0 } }) }; };
    await archive.search({ query: 'ocean (waves)', kind: 'video', page: 1, perPage: 30, commercialOnly: true }, { fetchFn: f });
    assert.match(urls[0], /licenseurl:\(\*publicdomain\*\) OR licenseurl:\(\*creativecommons\.org\*\)/);
    assert.match(urls[0], /-licenseurl:\(\*-nc\*\)/);
    assert.match(urls[0], /title:\(ocean  waves\)/, 'query punctuation stripped');
});

test('commercial-use filter and unknown sizes', () => {
    const items = [
        { key: 'a', kind: 'audio', nc: true, title: '', tags: '' },
        { key: 'b', kind: 'audio', nc: false, title: '', tags: '' },
        { key: 'c', kind: 'video', lazy: true, width: 0, variants: [], title: '', tags: '' },
    ];
    assert.deepEqual(applyFilters(items, { commercialOnly: true }).map(i => i.key), ['b', 'c']);
    assert.deepEqual(applyFilters(items, { minQuality: '1080p' }).map(i => i.key), ['a', 'b', 'c'], 'size not known yet -> kept');
});

test('ccmixter: downloads and previews send the Referer the site demands', async () => {
    const referers = [];
    const f = async (url, { headers }) => { referers.push(headers.Referer); return new Response(headers.Referer ? 'abc' : '', { status: headers.Referer ? 200 : 403 }); };
    const url = 'https://ccmixter.org/content/m/q.mp3';
    const lib = new Library(tempSettings(), f);
    const { PreviewCache } = require('../plugin/core/previewcache');
    await lib.download(url, path.join(tempDir(), 'q.mp3'), {});
    assert.ok(await new PreviewCache(tempDir(), { fetchFn: f }).file('k', url));
    assert.deepEqual(referers, ['https://ccmixter.org/', 'https://ccmixter.org/']);
});

test('nasa sound: panel skips NASA in All but keeps explicit Sound and All Video and Images', () => {
    const app = require('fs').readFileSync(require.resolve('../plugin/js/app'), 'utf8');
    const state = { sources: require('../plugin/core/search').sourceInfo(), settings: {}, kind: 'audio', query: 'chirp', exhausted: [] };
    const callsFor = require('vm').runInNewContext('(' + app.match(/function callsFor\([\s\S]*?\n    }/)[0] + ')', {
        state, StockKinds: require('../plugin/core/kinds'), searchParams: () => ({}), siteOn: () => true, hasKey: () => true,
    });
    const names = site => callsFor(site, 1).calls.map(c => c.name);
    assert.ok(names('all').includes('openverse'));
    assert.ok(!names('all').includes('nasa'));
    assert.deepEqual(names('nasa'), ['nasa']);
    for (state.kind of ['video', 'image']) assert.ok(names('all').includes('nasa'));
});

test('nasa sound: per-Site All dispatch makes zero requests, explicit Sound makes one', async () => {
    const calls = [];
    const searcher = new Searcher(tempSettings({ knownSources: Object.keys(SOURCES), notInAll: [] }), async url => {
        calls.push(new URL(url));
        return { ok: true, json: async () => ({ collection: { items: [] } }) };
    });
    const args = { site: 'nasa', kind: 'audio', query: 'chirp', page: 1 };
    await searcher.search({ ...args, forAll: true });
    assert.equal(calls.length, 0);
    assert.deepEqual((await searcher.search(args)).errors, []);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].hostname, 'images-api.nasa.gov');
    assert.equal(calls[0].searchParams.get('media_type'), 'audio');
});

test('archive: a length given as "1:02:03" picks the main file and shows', async () => {
    const meta = { files: [
        { name: 'short.mp4', size: '9000', length: '300', width: '640', height: '480' },
        { name: 'long.mp4', size: '1000', length: '1:02:03', width: '640', height: '480' },
    ] };
    const f = async () => ({ ok: true, status: 200, json: async () => meta });
    const full = await archive.resolve(archive.asset({ identifier: 'x' }, 'video'), f);
    assert.equal(full.duration, 3723);
    assert.match(full.variants[0].url, /long\.mp4$/);
});

test('nasa: an address that cannot be decoded does not fail the page', async () => {
    const item = { href: 'https://images-assets.nasa.gov/image/100%/collection.json', data: [{ nasa_id: 'p', title: 'P', media_type: 'image' }], links: [] };
    const f = async () => ({ ok: true, status: 200, json: async () => ({ collection: { items: [item] } }) });
    const r = await nasa.search({ query: 'x', kind: 'image', page: 1, perPage: 30 }, { fetchFn: f });
    assert.equal(r.items[0].manifest, 'https://images-assets.nasa.gov/image/100%25/collection.json');
});

test('a refusal from a site without a key does not mention a key', async () => {
    const { getJson } = require('../plugin/core/sources/common');
    for (const status of [401, 403]) {
        const f = async () => ({ ok: false, status, text: async () => '' });
        await assert.rejects(getJson(f, 'NASA', 'https://x'), e => !e.needsKey && !/key/i.test(e.message) && /NASA refused the request/.test(e.message));
        await assert.rejects(getJson(f, 'Pexels', 'https://x'), e => e.needsKey && /rejected the API key/.test(e.message));
    }
});

test('unknown rights are marked and hidden by "commercial use only"', () => {
    const odd = openverse.audioAsset({ ...OV_JAMENDO, license: 'odd', license_url: '' }), known = openverse.audioAsset({ ...OV_JAMENDO, license: 'by', license_url: '' });
    assert.deepEqual(applyFilters([odd, known], { commercialOnly: true }), [known]);
});

test('a Sampling+ license that forbids commercial use says so', () => {
    for (const code of ['nc-sampling+', 'https://creativecommons.org/licenses/nc-sampling+/1.0/']) {
        assert.deepEqual(licenseInfo(code), { license: 'Sampling+ (no commercial use)', credit: true, nc: true });
    }
    assert.equal(licenseInfo('https://creativecommons.org/licenses/sampling+/1.0/').nc, false);
});

test('a stray % in a link is kept as written instead of throwing', () => {
    assert.equal(canonicalKey('https://archive.org/details/100%_rain', 'audio'), 'archive:audio:100%_rain');
    assert.equal(canonicalKey('https://images.nasa.gov/details/100%_sun', 'image'), 'nasa:image:100%_sun');
    assert.equal(canonicalKey('https://ids.si.edu/ids/download?id=100%_a', 'image'), 'smithsonian:image:100%_a');
    const { fileAsset } = require('../plugin/core/links');
    assert.equal(fileAsset(new URL('https://example.com/100%_rain.mp3'), 'audio').title, '100% rain');
});

test('an answer that is not JSON becomes a plain sentence', async () => {
    const { getJson, SourceError } = require('../plugin/core/sources/common');
    const f = async () => ({ ok: true, status: 200, json: async () => JSON.parse('<html>') });
    await assert.rejects(getJson(f, 'NASA', 'https://x'), e => e instanceof SourceError && e.message === 'NASA sent an answer that could not be read. Try again later.');
});
