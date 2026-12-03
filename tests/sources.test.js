const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const pexels = require('../plugin/core/sources/pexels');
const pixabay = require('../plugin/core/sources/pixabay');
const freesound = require('../plugin/core/sources/freesound');
const { pickVideoVariant, qualityLabel } = require('../plugin/core/sources/common');
const { Searcher, interleave } = require('../plugin/core/search');
const { tempSettings, fakeFetch, tempDir } = require('./helpers');

// Trimmed copies of the documented response shapes.
const PEXELS_VIDEOS = {
    page: 1, per_page: 30, total_results: 2, next_page: 'https://api.pexels.com/videos/search?page=2',
    videos: [{
        id: 1093662, width: 1920, height: 1080, duration: 8, url: 'https://www.pexels.com/video/blue-sky-with-clouds-1093662/',
        image: 'https://images.pexels.com/videos/1093662/free-video-1093662.jpg',
        user: { name: 'Ana', url: 'https://www.pexels.com/@ana' },
        video_files: [
            { id: 1, quality: 'hd', file_type: 'video/mp4', width: 1920, height: 1080, fps: 25, link: 'https://videos.pexels.com/1080.mp4' },
            { id: 2, quality: 'sd', file_type: 'video/mp4', width: 640, height: 360, fps: 25, link: 'https://videos.pexels.com/360.mp4' },
            { id: 3, quality: 'uhd', file_type: 'video/mp4', width: 3840, height: 2160, fps: 25, link: 'https://videos.pexels.com/2160.mp4' },
            { id: 4, quality: 'hd', file_type: 'video/mp4', width: 1280, height: 720, fps: 25, link: 'https://videos.pexels.com/720.mp4' },
        ],
    }],
};

const PIXABAY_VIDEOS = {
    total: 2, totalHits: 2,
    hits: [
        {
            id: 125, pageURL: 'https://pixabay.com/videos/id-125/', tags: 'sky, clouds, blue', duration: 12, user: 'Coverr', user_id: 2,
            videos: {
                large: { url: 'https://cdn.pixabay.com/l.mp4', width: 1920, height: 1080, size: 6615235, thumbnail: 'https://cdn.pixabay.com/l.jpg' },
                medium: { url: 'https://cdn.pixabay.com/m.mp4', width: 1280, height: 720, size: 3562083, thumbnail: 'https://cdn.pixabay.com/m.jpg' },
                small: { url: 'https://cdn.pixabay.com/s.mp4', width: 960, height: 540, size: 2030736, thumbnail: 'https://cdn.pixabay.com/s.jpg' },
                tiny: { url: 'https://cdn.pixabay.com/t.mp4', width: 640, height: 360, size: 1030736, thumbnail: 'https://cdn.pixabay.com/t.jpg' },
            },
        },
        {
            id: 126, pageURL: 'https://pixabay.com/videos/id-126/', tags: 'tower', duration: 5, user: 'x', user_id: 3,
            videos: { large: { url: '', width: 0, height: 0 }, medium: { url: 'https://cdn.pixabay.com/v.mp4', width: 720, height: 1280, thumbnail: '' } },
        },
    ],
};

const FREESOUND = {
    count: 1, next: null,
    results: [{
        id: 60, name: 'whoosh_fast.wav', username: 'bob', duration: 1.4, license: 'http://creativecommons.org/publicdomain/zero/1.0/',
        previews: { 'preview-hq-mp3': 'https://cdn.freesound.org/60-hq.mp3', 'preview-lq-mp3': 'https://cdn.freesound.org/60-lq.mp3' },
        images: { waveform_m: 'https://cdn.freesound.org/60_wave_M.png', waveform_l: 'https://cdn.freesound.org/60_wave_L.png' },
        tags: ['whoosh', 'swish'], url: 'https://freesound.org/people/bob/sounds/60/', type: 'wav', filesize: 1234,
    }],
};

test('quality labels use the short side', () => {
    assert.equal(qualityLabel(1920, 1080), '1080p');
    assert.equal(qualityLabel(1080, 1920), '1080p');
    assert.equal(qualityLabel(3840, 2160), '4k');
    assert.equal(qualityLabel(640, 360), 'sd');
});

test('pexels video parsing and variant choice', () => {
    const a = pexels.videoAsset(PEXELS_VIDEOS.videos[0]);
    assert.equal(a.key, 'pexels:video:1093662');
    assert.equal(a.title, 'blue sky with clouds');
    assert.equal(a.preview, 'https://videos.pexels.com/360.mp4', 'smallest usable file for hover');
    assert.equal(pickVideoVariant(a.variants, '1080p').url, 'https://videos.pexels.com/1080.mp4');
    assert.equal(pickVideoVariant(a.variants, '720p').url, 'https://videos.pexels.com/720.mp4');
    assert.equal(pickVideoVariant(a.variants, '4k').url, 'https://videos.pexels.com/2160.mp4');
    assert.equal(pickVideoVariant(a.variants, 'best').url, 'https://videos.pexels.com/2160.mp4');
});

test('pixabay video parsing skips empty sizes and filters vertical', async () => {
    const a = pixabay.videoAsset(PIXABAY_VIDEOS.hits[0]);
    assert.equal(a.title, 'sky, clouds, blue');
    assert.equal(a.variants.length, 4);
    assert.equal(a.authorUrl, 'https://pixabay.com/users/Coverr-2/');
    assert.equal(a.thumb, 'https://cdn.pixabay.com/t.jpg'); // cards: the small still loads fast
    assert.equal(a.thumbLarge, 'https://cdn.pixabay.com/m.jpg');
    const b = pixabay.videoAsset(PIXABAY_VIDEOS.hits[1]);
    assert.equal(b.variants.length, 1);

    const fetchFn = fakeFetch({});
    const f = async url => { fetchFn.calls.push(url); return { ok: true, status: 200, json: async () => PIXABAY_VIDEOS }; };
    const res = await pixabay.search({ query: 'sky', kind: 'video', orientation: 'portrait', page: 1, perPage: 30 }, { key: 'k', fetchFn: f });
    assert.deepEqual(res.items.map(i => i.id), ['126']);
    assert.match(fetchFn.calls[0], /api\/videos\/\?key=k&page=1&per_page=30&safesearch=true&q=sky/);
});

test('freesound parsing and license', () => {
    const a = freesound.soundAsset(FREESOUND.results[0]);
    assert.equal(a.title, 'whoosh_fast');
    assert.equal(a.license, 'CC0');
    assert.equal(a.credit, false);
    assert.equal(a.preview, 'https://cdn.freesound.org/60-hq.mp3');
    assert.equal(a.variants.find(v => v.quality === 'original').auth, 'freesound-oauth');
    assert.equal(freesound.licenseInfo('https://creativecommons.org/licenses/by-nc/4.0/').credit, true);
});

test('searcher: All tab skips sites without a key quietly', async () => {
    const settings = tempSettings({ pexelsKey: 'P', pixabayKey: '' });
    const f = async url => ({ ok: true, status: 200, json: async () => (url.includes('pexels') ? PEXELS_VIDEOS : {}) });
    const s = new Searcher(settings, f);
    const r = await s.search({ site: 'all', kind: 'video', query: 'sky', page: 1 });
    assert.equal(r.items.length, 1);
    assert.equal(r.items[0].source, 'pexels');
    assert.deepEqual(r.errors, []);
    assert.deepEqual(r.missingKeys, ['Pixabay', 'Coverr', 'Europeana']);
    assert.ok(r.exhausted.includes('pixabay'));

    // Asking Pixabay directly still explains the missing key.
    const direct = await s.search({ site: 'pixabay', kind: 'video', query: 'sky', page: 1 });
    assert.equal(direct.errors[0].needsKey, true);

    const u = await s.search({ site: 'freesound', kind: 'video', query: 'sky', page: 1 });
    assert.match(u.unsupported, /Freesound offers no videos/);
});

test('searcher caches identical searches', async () => {
    const settings = tempSettings({ pexelsKey: 'P' });
    let n = 0;
    const f = async () => { n++; return { ok: true, status: 200, json: async () => PEXELS_VIDEOS }; };
    const s = new Searcher(settings, f);
    await s.search({ site: 'pexels', kind: 'video', query: 'sky', page: 1 });
    await s.search({ site: 'pexels', kind: 'video', query: 'sky', page: 1 });
    assert.equal(n, 1);
});

test('bad key gives a readable message', async () => {
    const settings = tempSettings({ pexelsKey: 'wrong' });
    const s = new Searcher(settings, async () => ({ ok: false, status: 401, json: async () => ({}) }));
    const r = await s.search({ site: 'pexels', kind: 'video', query: 'sky', page: 1 });
    assert.match(r.errors[0].message, /rejected the API key/);
});

test('pixabay bad key (plain-text 400) is reported as a key problem', async () => {
    const settings = tempSettings({ pixabayKey: 'wrong' });
    const s = new Searcher(settings, async () => ({ ok: false, status: 400, text: async () => '[ERROR 400] Invalid or missing API key', json: async () => ({}) }));
    const r = await s.search({ site: 'pixabay', kind: 'video', query: 'sky', page: 1 });
    assert.equal(r.errors[0].needsKey, true);
});

test('folder searches are never cached', async () => {
    const settings = tempSettings();
    const top = path.join(tempDir(), 'Lib');
    fs.mkdirSync(top, { recursive: true });
    fs.writeFileSync(path.join(top, 'a.mp4'), 'x');
    settings.update({ localFolders: [top], scanExclude: [] });
    const s = new Searcher(settings);
    await s.search({ site: 'folders', kind: 'video', query: '', page: 1 });
    assert.equal(s.cache.size, 0, 'folder results must not be stored in the search cache');
});

test('interleave', () => {
    assert.deepEqual(interleave([[1, 2, 3], ['a'], ['x', 'y']]), [1, 'a', 'x', 2, 'y', 3]);
});

// Feature audit 2026-11-09: sources stringify `page` straight into their query. A caller that
// omits it used to send "page=undefined" and several sites answered HTTP 400, so default it once.
test('a provider call without a page still asks for page 1', async () => {
    const urls = [];
    const fetchFn = async url => {
        urls.push(url);
        return { ok: true, status: 200, json: async () => ({ collection: { items: [], metadata: { total_hits: 0 } } }) };
    };
    const s = new Searcher(tempSettings(), fetchFn);
    await s.searchOne('nasa', { query: 'earth', kind: 'video' });
    assert.match(urls[0], /[?&]page=1(&|$)/);
    assert.ok(!urls[0].includes('undefined'), urls[0]);
});
