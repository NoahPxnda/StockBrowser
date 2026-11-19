const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const folders = require('../plugin/core/sources/folders');
const { seasonNumber, episodeNumber } = require('../plugin/core/foldergroups');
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

test('season folder and episode names', () => {
    for (const [name, n] of [['Season 2', 2], ['S02', 2], ['s3 [1080p]', 3], ['Staffel 4', 4], ['2nd Season', 2], ['Show S05', 5], ['Saison 01', 1]]) assert.equal(seasonNumber(name), n, name);
    for (const name of ['Specials', 'OVA', 'S02E05 thing', 'Extras']) assert.equal(seasonNumber(name), null, name);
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

test('a music folder with 2 albums shows 2 albums with covers; tracks in tag order', { skip: !haveFfmpeg() && 'ffmpeg not installed' }, async () => {
    const root = tempDir();
    const music = path.join(root, 'Music');
    const a1 = path.join(music, 'Daft Punk', 'Discovery');
    const a2 = path.join(music, 'Homework');
    fs.mkdirSync(a1, { recursive: true }); fs.mkdirSync(a2, { recursive: true });
    const png = path.join(root, 'art.png');
    ff('-f', 'lavfi', '-i', 'color=red:s=64x64', '-frames:v', '1', png);
    // Album 1: the cover is inside the files; the tags give titles and the order (file names don't).
    for (const [file, track, title] of [['b.mp3', 1, 'One More Time'], ['a.mp3', 2, 'Aerodynamic']]) {
        ff('-f', 'lavfi', '-i', 'sine=duration=0.3', '-i', png, '-map', '0', '-map', '1', '-c:v', 'mjpeg', '-disposition:v', 'attached_pic', '-id3v2_version', '3',
            '-metadata', `title=${title}`, '-metadata', `track=${track}`, '-metadata', 'album=Discovery (Tagged)', '-metadata', 'artist=Daft Punk', path.join(a1, file));
    }
    // Album 2: no tags, a cover.jpg beside the tracks.
    ff('-f', 'lavfi', '-i', 'sine=duration=0.3', path.join(a2, '01 Revolution 909.mp3'));
    fs.copyFileSync(png, path.join(a2, 'cover.jpg'));
    touch(music, 'loose single.mp3');

    const settings = tempSettings({ localFolders: [music], folderTypes: { [music]: 'music' } });
    folders.rescan();
    const r = await find(settings, 'audio');
    const albums = r.items.filter(a => a.playlist);
    assert.equal(albums.length, 2, '2 albums');
    assert.deepEqual(r.items.filter(a => !a.playlist).map(a => a.title), ['loose single'], 'album tracks are inside their albums');
    assert.ok(albums.every(a => a.category === 'music' && a.playlist.unit === 'track'));

    const n = new Normalizer(settings);
    const lm = new LocalMedia(settings, () => n.ffmpeg(), null);
    const deps = { localMedia: lm, online: false, cacheDir: lm.cacheDir() };
    for (const a of albums) assert.ok(await groupCover(a.group, deps), `${a.title} has a cover`);

    const disc = albums.find(a => a.title === 'Discovery');
    assert.equal(disc.author, 'Daft Punk', 'artist from the folder above');
    assert.equal(folders.withTags(disc, await lm.tags(disc.group.first)).title, 'Discovery (Tagged)', 'tags win over folder names');
    const opened = await folders.openGroup(disc.key, { settings, readTags: f => lm.tags(f) });
    assert.deepEqual(opened.items.map(t => t.title), ['1. One More Time', '2. Aerodynamic']);
    assert.equal(opened.title, 'Discovery (Tagged)');

    // A search names the track: it shows by itself too.
    assert.ok((await find(settings, 'audio', 'revolution')).items.some(a => !a.playlist && /Revolution/.test(a.title)));
});

test('an anime folder with 3 season folders shows one series with 3 seasons in order', async () => {
    const root = tempDir();
    const anime = path.join(root, 'Anime');
    const show = path.join(anime, 'Frieren');
    touch(show, '3rd Season', 'Frieren - 01.mkv');
    touch(show, 'Season 1', '[Grp] Frieren - 10 (1080p).mkv');
    touch(show, 'Season 1', '[Grp] Frieren - 2 (1080p).mkv');
    touch(show, 'Season 1', '[Grp] Frieren - 1 (1080p).mkv');
    touch(show, 'S02', 'Frieren S02E01.mkv');
    touch(show, 'Specials', 'Frieren OVA.mkv');
    touch(anime, 'Some Movie.mp4');
    const settings = tempSettings({ localFolders: [anime] });
    folders.rescan();
    const r = await find(settings, 'video');
    const series = r.items.filter(a => a.playlist);
    assert.equal(series.length, 1);
    assert.equal(series[0].title, 'Frieren');
    assert.deepEqual(r.items.filter(a => !a.playlist).map(a => a.title), ['Some Movie']);
    const seasons = await folders.openGroup(series[0].key, { settings });
    assert.deepEqual(seasons.items.map(s => s.title), ['Frieren · Season 1', 'Frieren · Season 2', 'Frieren · Season 3', 'Frieren · Specials']);
    assert.deepEqual(series[0].playlist.parts, { seasons: 3, episodes: 5, extras: 1, clips: 0 }, 'counted per group: the Specials folder is not a season');
    assert.ok(seasons.items.slice(0, 3).every(s => s.show === 'Frieren' && s.section === 'Episodes' && s.playlist.unit === 'episode'));
    assert.deepEqual([seasons.items[3].section, seasons.items[3].playlist.unit], ['OVA & Movies', 'video']);
    const s1 = await folders.openGroup(seasons.items[0].key, { settings });
    assert.deepEqual(s1.items.map(e => e.title), ['[Grp] Frieren - 1 (1080p)', '[Grp] Frieren - 2 (1080p)', '[Grp] Frieren - 10 (1080p)']);
    assert.equal((await find(settings, 'video', '', false)).items.length, 7, 'outside the Folders tab: plain files');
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

test('season folders named like openings and endings get their own sub-group, near-misses stay episodes', () => {
    const { groupOf, GROUPS } = require('../plugin/core/foldergroups');
    assert.deepStrictEqual(GROUPS, ['Episodes', 'OVA & Movies', 'Openings & endings', 'Clips']);
    for (const title of ['Intro', 'OP 2', 'Outros', 'NCOP']) assert.strictEqual(groupOf({ title, number: null }), 'Openings & endings', title);
    assert.strictEqual(groupOf({ title: 'Opposites', number: null }), 'Episodes');
    assert.strictEqual(groupOf({ title: 'Season 1', number: 1 }), 'Episodes');
    assert.strictEqual(groupOf({ title: 'OVA', number: null }), 'OVA & Movies');
});

test('series: a one-file unnumbered set joins its OVA & Movies bucket; franchise albums with one label get their folder name', () => {
    const { groupFiles } = require('../plugin/core/foldergroups');
    const mk = (kind, ...parts) => { const p = path.join(path.sep, 'lib', ...parts); return { path: p, name: path.basename(p), top: path.join(path.sep, 'lib'), kind }; };
    const eps = [1, 2, 3].map(n => mk('video', 'Show', 'Season 1', `Show S01E0${n}.mkv`));
    const files = [...eps, mk('video', 'Show', 'Phantom Blood Movie', 'movie.mkv'), mk('video', 'Show', 'OVA', 'ova1.mkv')];
    const series = groupFiles(files, () => 'auto').groups.find(g => g.type === 'series');
    assert.deepEqual(series.seasons.map(x => [x.title, x.files.length]), [['Season 1', 3], ['OVA & Movies', 2]]);
    const music = [['Disc 1', '8. JoJolion'], ['Disc 2', '8. JoJolion'], ['Disc 1', '9. Other']].map(([a, b]) => mk('audio', 'JoJo', a, b, 't.mp3'));
    const hand = Object.fromEntries(music.map(f => [f.path.toLowerCase(), 'JoJo']));
    const titles = groupFiles(music, () => 'music', null, { franchise: hand }).groups.find(g => g.type === 'franchise').albums.map(a => a.title).sort();
    assert.deepEqual(titles, ['8. JoJolion (Disc 1)', '8. JoJolion (Disc 2)', '9. Other']);
});
