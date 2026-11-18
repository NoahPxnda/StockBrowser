const test = require('node:test');
const assert = require('node:assert/strict');
const { tempDir } = require('./helpers');
const { parseFilm, FilmInfo } = require('../plugin/core/filminfo');

test('parseFilm needs a release year and no episode marker', () => {
    const table = [
        ['/m/Heat (1995).mkv', { title: 'Heat', year: 1995 }],
        ['/m/Heat.1995.1080p.BluRay.mkv', { title: 'Heat', year: 1995 }],
        ['/m/Heat (1995)/movie.mkv', { title: 'Heat', year: 1995 }],
        ['/m/Example S01E01 (2019).mkv', null],
        ['/m/Show 1x05 2019.mkv', null],
        ['/m/Show Episode 3 (2019).mkv', null],
        ['/m/Some clip.mkv', null],
        ['/m/Drone beach sunrise 2023.mp4', null],
        ['/m/Footage 2021/clip.mp4', null],
        ['/m/IMG_1999.mp4', null],
        ['/m/Old (1850).mkv', null],
        ['/m/Future (2999).mkv', null],
    ];
    for (const [file, want] of table) assert.deepEqual(parseFilm(file), want, file);
});

function film(handler, key = 'a'.repeat(32)) {
    const calls = [];
    const fetchFn = async (url, opts) => { calls.push({ url, opts }); const r = handler(new URL(url)); return { ok: (r.status || 200) < 400, status: r.status || 200, json: async () => r.body, headers: new Headers() }; };
    return { calls, info: new FilmInfo({ cacheDir: tempDir, fetchFn, key: () => key }) };
}
const hit = (id, title, date, poster = `/p${id}.jpg`) => ({ id, title, original_title: title, release_date: date, poster_path: poster, overview: 'Plot' });

test('lookup accepts one exact title and year, reviews ambiguity and year drift', async () => {
    const dir = tempDir();
    const f = film(u => ({ body: { results: u.searchParams.get('query') === 'Heat' ? (u.searchParams.get('primary_release_year') === '1995' ? [hit(1, 'Heat', '1995-12-15')] : []) :
        u.searchParams.get('query') === 'Dune' ? (u.searchParams.get('primary_release_year') === '2021' ? [hit(2, 'Dune', '2021-10-22')] : []) :
        u.searchParams.get('query') === 'Twin' ? [hit(3, 'Twin', '2000-01-01'), hit(4, 'Twin', '2000-02-02')] : [] } }));
    f.info.cacheDir = () => dir;
    const heat = await f.info.lookup('Heat', 1995);
    assert.equal(heat.outcome, 'found');
    assert.deepEqual(heat.film, { id: 1, title: 'Heat', originalTitle: 'Heat', year: 1995, summary: 'Plot', url: 'https://www.themoviedb.org/movie/1', poster: 'https://image.tmdb.org/t/p/w500/p1.jpg' });
    assert.equal(f.calls[0].opts.redirect, 'error');
    assert.equal((await f.info.lookup('Dune', 2020)).outcome, 'review');
    assert.equal((await f.info.lookup('Twin', 2000)).outcome, 'review');
    assert.equal((await f.info.lookup('Nothing', 2000)).outcome, 'no-match');
    assert.ok(f.calls.every(c => c.url.includes('primary_release_year=')));
    const n = f.calls.length; await f.info.lookup('Heat', 1995); assert.equal(f.calls.length, n, 'cached');
});

test('lookup reports no key, rejected key and outages truthfully, and picks the auth style', async () => {
    const none = film(() => ({ body: { results: [] } }), '');
    assert.equal((await none.info.lookup('Heat', 1995)).outcome, 'no-key'); assert.equal(none.calls.length, 0);
    for (const [status, outcome] of [[401, 'unauthorized'], [403, 'unauthorized'], [429, 'unavailable'], [503, 'unavailable']])
        assert.equal((await film(() => ({ status })).info.lookup('Heat', 1995)).outcome, outcome);
    assert.equal((await film(() => ({ body: { nope: 1 } })).info.lookup('Heat', 1995)).outcome, 'unavailable');
    const key = film(() => ({ body: { results: [] } })); await key.info.lookup('X', 2000);
    assert.match(key.calls[0].url, /api_key=a{32}/); assert.equal(key.calls[0].opts.headers.Authorization, undefined);
    const jwt = film(() => ({ body: { results: [] } }), 'aaa.bbb.ccc'); await jwt.info.lookup('X', 2000);
    assert.doesNotMatch(jwt.calls[0].url, /api_key/); assert.equal(jwt.calls[0].opts.headers.Authorization, 'Bearer aaa.bbb.ccc');
});
