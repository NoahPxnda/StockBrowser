const test = require('node:test');
const assert = require('node:assert');
const { moodsFromTags } = require('../plugin/core/moodmap');
const { MusicInfo } = require('../plugin/core/musicinfo');
const { Tags } = require('../plugin/core/tags');
const { Tagger } = require('../plugin/core/tagger');
const folders = require('../plugin/core/sources/folders');
const fs = require('fs');
const path = require('path');
const { Library } = require('../plugin/core/library');
const { tempSettings } = require('./helpers');

const names = list => list.map(t => t.name).sort();

test('chunk 36: site tags become moods; opposites cancel; weak or unknown words give nothing', () => {
    const t = (name, weight, level = 'track') => ({ name, weight, level });
    assert.deepEqual(moodsFromTags([t('feel good', 100), t('Melancholy', 20), t('rock', 80)]).moods, ['Happy']);
    assert.deepEqual(moodsFromTags([t('happy', 50), t('sad', 45)]).moods, [], 'too close: neither');
    assert.deepEqual(moodsFromTags([t('seen live', 100), t('90s', 90)]).moods, []);
    assert.deepEqual(moodsFromTags([t('happy', 100, 'artist')]).moods, ['Happy'], 'artist tags count less but still count');
    assert.deepEqual(moodsFromTags([t('happy', 40, 'artist')]).moods, [], 'a weak artist tag is not enough');
});

test('chunk 36: Last.fm lookup asks track, album, artist once and caches', async () => {
    const urls = [];
    const fetchFn = async url => {
        urls.push(url);
        const body = /track\.gettoptags/.test(url) ? { toptags: { tag: [{ name: 'feel good', count: 100 }] } } : { toptags: { tag: [] } };
        return { ok: true, json: async () => body };
    };
    const info = new MusicInfo({ getKey: () => 'k', fetchFn });
    const a = await info.lookup({ artist: 'Artist', title: 'Bad day', album: 'Alb' });
    assert.deepEqual(a.tags.map(x => x.name), ['feel good']);
    const n = urls.length;
    await info.lookup({ artist: 'Artist', title: 'Bad day', album: 'Alb' });
    assert.equal(urls.length, n, 'second time from the cache');
    assert.equal(await info.lookup({ artist: '', title: 'Bad day' }), null, 'no artist: nothing to ask');
});

async function run({ title, tags, ai = [] }) {
    const settings = tempSettings({ aiTagging: true, aiEngine: 'provider', aiTagFolders: false });
    const root = settings.get('libraryDir');
    const file = path.join(root, 'files', 'm.bin');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'x');
    const key = 'jamendo:audio:m';
    fs.writeFileSync(require('./helpers').indexFileOf(settings), JSON.stringify({ version: 1, items: { [key]: {
        asset: { key, source: 'jamendo', kind: 'audio', id: 'm', title, tags: '', category: 'music', duration: 3 },
        files: { original: { file: path.relative(root, file), downloadedAt: '2026-10-01T00:00:00Z' } }, lastUsedAt: '2026-10-01T00:00:00Z' } } }));
    const musicInfo = { lookup: async () => (tags ? { tags, source: 'lastfm' } : null) };
    const client = { conn: { id: 'openai' }, tagSounds: async items => ({ [items[0].key]: ai }) };
    const store = new Tags(settings);
    const tagger = new Tagger({ settings, library: new Library(settings), tags: store, folderSource: folders, nativeImage: null, makeClient: () => client, musicInfo,
        localMedia: { tags: async () => ({ artist: 'Someone', title }) } });
    let r;
    while (!(r = await tagger.step()).idle) assert.ok(r.tagged, JSON.stringify(r));
    return names(store.shown(key));
}

test('chunk 36: "Bad day" that listeners call happy is Happy; "Happy days" needs the data to agree; unknown gets no mood', async () => {
    const t = (name, weight) => ({ name, weight, level: 'track' });
    assert.deepEqual(await run({ title: 'Bad day', tags: [t('happy', 100)], ai: ['Sad'] }), ['Happy']);
    assert.deepEqual(await run({ title: 'Happy days', tags: [t('cheerful', 90)] }), ['Happy']);
    assert.deepEqual(await run({ title: 'Happy days', tags: [t('melancholy', 90)] }), ['Sad'], 'data says sad: the title is overruled');
    assert.deepEqual(await run({ title: 'Happy days', tags: null, ai: ['Sad', 'Calm'] }), [], 'unknown track: no mood, no guess');
});

test('chunk 37: album lookup caches genres, year, tracks and cover; cards read it without asking', async () => {
    const urls = [];
    const fetchFn = async url => {
        urls.push(url);
        const body = /album\.getinfo/.test(url)
            ? { album: { tags: { tag: [{ name: 'seen live' }, { name: 'Ambient' }, { name: 'drone' }] }, tracks: { track: [{ name: 'One' }, { name: 'Two' }] }, image: [{ '#text': 's.png' }, { '#text': 'xl.png' }] } }
            : { 'release-groups': [{ 'first-release-date': '1998-05-01' }] };
        return { ok: true, json: async () => body };
    };
    const info = new MusicInfo({ getKey: () => 'k', fetchFn });
    info.lastfm.gap = info.mb.gap = 0;
    assert.equal(info.albumCached('Eno', 'Music for Airports'), null);
    const a = await info.albumLookup({ artist: 'Eno', album: 'Music for Airports' });
    assert.deepEqual(a.genres, ['ambient', 'drone']);
    assert.equal(a.year, 1998);
    assert.deepEqual(a.tracks, ['One', 'Two']);
    assert.equal(a.cover, 'xl.png');
    const n = urls.length;
    assert.equal(info.albumCached('eno', 'music for airports').year, 1998);
    await info.albumLookup({ artist: 'Eno', album: 'Music for Airports' });
    assert.equal(urls.length, n, 'second time from the cache');
});
