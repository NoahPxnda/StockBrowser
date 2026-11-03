const test = require('node:test');
const assert = require('node:assert');
const { TvInfo, cleanShowName } = require('../plugin/core/tvinfo');
const { Assistant } = require('../plugin/core/assistant');
const { tempDir } = require('./helpers');

const SHOW = {
    id: 1, name: 'Attack on Titan', url: 'https://www.tvmaze.com/shows/1', summary: '<p>Giants.</p>', premiered: '2013-04-07', image: { medium: 'x.jpg' },
    _embedded: { episodes: [
        { season: 1, number: 1, name: 'To You, in 2000 Years', airdate: '2013-04-07', summary: '<p>The wall is breached by a <b>colossal</b> titan.</p>', url: 'u1' },
        { season: 2, number: 5, name: 'Warrior', airdate: '2017-05-06', summary: '<p>Reiner and Bertholdt reveal the truth about their past.</p>', url: 'u2' },
    ] },
};

function fakeFetch(map) {
    const calls = [];
    const fn = async url => {
        calls.push(url);
        const q = decodeURIComponent(url.split('q=')[1].split('&')[0]);
        const hit = map[q];
        return hit ? { ok: true, status: 200, json: async () => hit } : { ok: false, status: 404, json: async () => ({}) };
    };
    fn.calls = calls;
    return fn;
}

test('folder names are cleaned to a show name', () => {
    assert.equal(cleanShowName('[SubsPlease] Attack on Titan (2013) S02 1080p BluRay x265'), 'Attack on Titan');
    assert.equal(cleanShowName('Breaking.Bad.Complete.720p'), 'Breaking Bad');
});

test('an episode gets its title and summary; the answer is kept on disk (one request per show)', async () => {
    const dir = tempDir();
    const f = fakeFetch({ 'Attack on Titan': SHOW });
    const tv = new TvInfo({ cacheDir: () => dir, fetchFn: f });
    const show = await tv.show('[Group] Attack on Titan S2');
    const ep = TvInfo.episode(show, 2, 5);
    assert.equal(ep.name, 'Warrior');
    assert.equal(ep.summary, 'Reiner and Bertholdt reveal the truth about their past.');
    await new TvInfo({ cacheDir: () => dir, fetchFn: f }).show('Attack on Titan');
    assert.equal(f.calls.length, 1, 'second time from the disk cache');
});

test('the AI only names the show when the folder name finds nothing; offline asks again later', async () => {
    const dir = tempDir();
    const f = fakeFetch({ 'Attack on Titan': SHOW });
    const tv = new TvInfo({ cacheDir: () => dir, fetchFn: f });
    const show = await tv.show('Shingeki no Kyojin', { suggest: async () => 'Attack on Titan' });
    assert.equal(show.name, 'Attack on Titan');
    const off = new TvInfo({ cacheDir: () => tempDir(), fetchFn: async () => { throw new Error('offline'); } });
    assert.equal(await off.show('Anything'), null);
    assert.equal(off.read('Anything'), undefined, 'nothing remembered while offline');
});

test('a plain-words description finds the episode, and the assistant tool is read-only', async () => {
    const dir = tempDir();
    const tv = new TvInfo({ cacheDir: () => dir, fetchFn: fakeFetch({ 'Attack on Titan': SHOW }) });
    await tv.show('Attack on Titan');
    const hits = tv.search('the episode where the colossal titan breaches the wall');
    assert.equal(hits[0].number, 1);
    const a = new Assistant({ library: { list: () => [], collections: () => [] }, tags: { shown: () => [] }, settings: { get: () => [] }, sources: () => [], tv });
    const proposals = [];
    const r = a.run('find_episode', { description: 'Reiner reveals the truth' }, proposals);
    assert.equal(r.episodes[0].name, 'Warrior');
    assert.equal(proposals.length, 0, 'nothing to confirm: it only looks');
});
