const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const folders = require('../plugin/core/sources/folders');
const { episodeNumber } = require('../plugin/core/groupnames');
const { LocalMedia } = require('../plugin/core/localmedia');
const { Normalizer } = require('../plugin/core/normalize');
const { groupCover, onlineCover } = require('../plugin/core/covers');
const { tempSettings, tempDir, fakeFetch } = require('./helpers');

function haveFfmpeg() {
    try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}
const touch = (...parts) => { const p = path.join(...parts); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, 'x'); return p; };
const ff = (...args) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...args]);
const find = (settings, kind, query = '', groups = true) => folders.search({ query, kind, page: 1, perPage: 100, groups }, { settings });

test('episode names', () => {
    const ep = f => episodeNumber(f).episode;
    assert.deepEqual(episodeNumber('Show.S02E05.1080p.mkv'), { season: 2, episode: 5 });
    assert.deepEqual(episodeNumber('Show 1x07.mkv'), { season: 1, episode: 7 });
    assert.equal(ep('[SubsPlease] Frieren - 05 (1080p) [ABCD1234].mkv'), 5);
    assert.equal(ep('Frieren Ep 12.mkv'), 12);
    assert.equal(ep('Folge 3 - Der Anfang.mp4'), 3);
    assert.equal(ep('Show 720p 08.mkv'), 8);
});

test('a folder marked Sound effects shows all its sounds as sound effects', async () => {
    const root = tempDir();
    const sfx = path.join(root, 'Sounds');
    touch(sfx, 'Whooshes', 'big whoosh.wav'); touch(sfx, 'epic theme.mp3'); touch(sfx, 'reference.mp4');
    const settings = tempSettings({ localFolders: [sfx], folderTypes: { [sfx]: 'sound' } });
    folders.rescan();
    const sounds = await find(settings, 'audio');
    assert.equal(sounds.items.length, 2);
    assert.ok(sounds.items.every(a => a.category === 'sfx'), 'every file is a sound effect, also "epic theme"');
    assert.equal((await find(settings, 'video')).items.length, 0, 'a video in a sound folder is not shown');
    settings.update({ folderTypes: {} });
    assert.ok((await find(settings, 'audio')).items.every(a => !a.category), 'Auto: no category, shows under both');
});

test('online album covers: looked up once, "none found" remembered', async () => {
    const cacheDir = tempDir();
    const search = 'https://musicbrainz.org/ws/2/release/?fmt=json&limit=5&query=' + encodeURIComponent('release:"Discovery" AND artist:"Daft Punk"');
    const fetchFn = fakeFetch({
        [search]: { releases: [{ id: 'r1', score: 100, title: 'Discovery', 'release-group': { id: 'rg1' } }] },
        'https://coverartarchive.org/release-group/rg1/front-250': Buffer.from('jpeg'),
        ['https://musicbrainz.org/ws/2/release/?fmt=json&limit=5&query=' + encodeURIComponent('release:"Nothing"')]: { releases: [] },
    });
    const p = await onlineCover({ album: 'Discovery', artist: 'Daft Punk' }, { fetchFn, cacheDir });
    assert.equal(fs.readFileSync(p, 'utf8'), 'jpeg', 'release has none: the release group\'s cover');
    assert.equal(await onlineCover({ album: 'Discovery', artist: 'Daft Punk' }, { fetchFn, cacheDir }), p);
    assert.equal(fetchFn.count(search), 1, 'cached');
    assert.equal(await onlineCover({ album: 'Nothing', artist: '' }, { fetchFn, cacheDir }), null);
    const calls = fetchFn.calls.length;
    assert.equal(await onlineCover({ album: 'Nothing', artist: '' }, { fetchFn, cacheDir }), null);
    assert.equal(fetchFn.calls.length, calls, '"none" is cached too');
});
