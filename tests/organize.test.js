const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { groupFiles, seriesKey } = require('../plugin/core/foldergroups');
const { askShows, askAlbums, askPacks } = require('../plugin/core/organize');
const { AiClient } = require('../plugin/core/ai');
const { coverCandidates } = require('../plugin/core/covers');

const top = path.resolve('/lib');
const vid = rel => ({ path: path.join(top, rel), top, kind: 'video', name: path.basename(rel), rel });
const aud = rel => ({ path: path.join(top, rel), top, kind: 'audio', name: path.basename(rel), rel });
const auto = () => 'auto';

const jojo = [
    ...['a', 'b', 'c'].map(n => vid(`JoJo/Season 1/JoJo - S01E0${n === 'a' ? 1 : n === 'b' ? 2 : 3}.mkv`)),
    ...['a', 'b'].map(n => vid(`JoJo's Bizarre Adventure Part 6/Season 1/Stone Ocean - 0${n === 'a' ? 1 : 2}.mkv`)),
    ...['a', 'b'].map(n => vid(`JoJo's Bizarre Adventure/Season 1/Ep 0${n === 'a' ? 1 : 2}.mkv`)),
];

test('series folders of the same show name are one card; others stay apart', () => {
    const { groups } = groupFiles(jojo, auto);
    const series = groups.filter(g => g.type === 'series');
    assert.equal(series.length, 2, 'Part 6 and the plain name join, "JoJo" stays alone');
    const merged = series.find(s => s.seasons.length === 2);
    assert.ok(merged.seasons.every(s => /Season 1 · /.test(s.title)), 'clashing season numbers say which folder they are from');
});

test('what the AI said (names only) joins the rest into one show', () => {
    const base = groupFiles(jojo, auto).groups.filter(g => g.type === 'series');
    const shows = {};
    for (const s of base) for (const k of (s.parts || [seriesKey(s)])) shows[k] = 'JoJo\'s Bizarre Adventure';
    const { groups } = groupFiles(jojo, auto, null, { shows });
    const series = groups.filter(g => g.type === 'series');
    assert.equal(series.length, 1);
    assert.equal(series[0].seasons.length, 3);
    assert.equal(series[0].title, 'JoJo\'s Bizarre Adventure');
});

test('loose clips of a show land in its own "Clips" season, last; numbered episodes never do', () => {
    const files = [...jojo, vid("JoJo's Bizarre Adventure - best fights.mp4"), vid('youtube/Stone Ocean JoJo opening.mp4'), vid('Cooking pasta.mp4')];
    const { groups, member } = groupFiles(files, auto);
    const clipFile = files.find(f => /best fights/.test(f.name));
    const season = member.get(clipFile.path);
    assert.ok(season && season.clip && season.title === 'Clips');
    assert.equal(season.series.seasons[season.series.seasons.length - 1], season, 'Clips come after the numbered seasons');
    assert.ok(!member.has(files.find(f => /pasta/.test(f.name)).path), 'unrelated videos stay loose');
    assert.ok(groups.filter(g => g.type === 'series').every(g => g.files.length));
});

test('a clip the AI named for a show with no folder gets a card with just "Clips"', () => {
    const f = vid('x/Some Show scene.mp4');
    const { groups } = groupFiles([f], auto, null, { clips: { [f.path.toLowerCase()]: 'Some Show' } });
    const s = groups.find(g => g.type === 'series');
    assert.equal(s.title, 'Some Show');
    assert.deepEqual(s.seasons.map(x => x.title), ['Clips']);
});

test('sound effects the AI put in a pack form a pack card (two or more)', () => {
    const files = ['a', 'b', 'c'].map(n => aud(`sfx/${n}.wav`));
    const packs = { [files[0].path.toLowerCase()]: 'Sci-fi UI', [files[1].path.toLowerCase()]: 'Sci-fi UI', [files[2].path.toLowerCase()]: 'Lonely' };
    const { groups, member } = groupFiles(files, () => 'sound', null, { packs });
    const pack = groups.filter(g => g.type === 'pack');
    assert.equal(pack.length, 1);
    assert.equal(pack[0].files.length, 2);
    assert.ok(!member.has(files[2].path));
});

test('the AI answers are read as names only, and numbers outside the list are ignored', async () => {
    const reply = text => ({ ask: async () => text });
    const r = await askShows(reply('Sure! {"shows":[{"name":"**JoJo**","series":[1,3,9]}],"clips":{"c1":"JoJo","c7":"X"}}'), [{ title: 'a', count: 1 }, { title: 'b', count: 1 }, { title: 'c', count: 1 }], [{ name: 'clip' }]);
    assert.deepEqual(r, { shows: [{ name: 'JoJo', members: [0, 2] }], clips: { 0: 'JoJo' }, kinds: {} });
    assert.deepEqual(await askAlbums(reply('{"1":{"album":"Kill Command","artist":"FamilyJules"},"5":{"album":"x"}}'), [{ name: 'a' }]), { 0: { album: 'Kill Command', artist: 'FamilyJules' } });
    assert.deepEqual(await askPacks(reply('{"1":"UI","2":"UI","3":""}'), [{ name: 'a' }, { name: 'b' }, { name: 'c' }]), { 0: 'UI', 1: 'UI' });
});

test('music tagging sends the file\'s own artist, album, year and genre, not just its name', async () => {
    let prompt = '';
    const c = Object.create(AiClient.prototype);
    c.ask = async text => { prompt = text; return '{"1":["Soundtrack"]}'; };
    await c.tagSounds([{ key: 'k', title: 'Kill Command', artist: 'FamilyJules', album: 'Danganronpa 2', year: '2020', genre: 'Rock' }], [{ name: 'Soundtrack' }], true);
    assert.match(prompt, /artist: FamilyJules, album: Danganronpa 2, year: 2020, genre: Rock/);
});

test('cover choices also come from iTunes and Deezer, also when MusicBrainz is busy', async () => {
    const fetchFn = async url => {
        if (/musicbrainz/.test(url)) return { ok: false };
        if (/itunes/.test(url)) return { ok: true, json: async () => ({ results: [{ collectionName: 'Danganronpa 2 OST', artistName: 'Masafumi Takada', artworkUrl100: 'https://is1-ssl.mzstatic.com/a/100x100bb.jpg', releaseDate: '2012-01-01' }] }) };
        return { ok: true, json: async () => ({ data: [{ title: 'Danganronpa 2', artist: { name: 'X' }, cover_medium: 'https://cdn-images.dzcdn.net/m.jpg', cover_xl: 'https://cdn-images.dzcdn.net/x.jpg' }] }) };
    };
    const list = await coverCandidates({ album: 'Danganronpa 2' }, { fetchFn });
    assert.equal(list.length, 2);
    assert.match(list[0].url, /600x600bb/);
});

test('a franchise holds Episodes, then OVA & Movies, then Clips; an OVA is never filed as a clip', () => {
    const ova = vid('Anime/JoJo OVA 2 - Part 1.mkv');
    const clip = vid('YT/JoJo best moments [abcdefghijk].mp4');
    const movie = vid('Anime/jojo the movie.mkv');
    const files = [...jojo, ova, clip, movie];
    const names = { };
    for (const s of groupFiles(jojo, auto).groups.filter(g => g.type === 'series')) for (const k of (s.parts || [seriesKey(s)])) names[k] = 'JoJo';
    const over = { shows: names, clips: { [clip.path.toLowerCase()]: 'JoJo', [movie.path.toLowerCase()]: 'JoJo' }, kinds: { [movie.path.toLowerCase()]: 'movie' } };
    const { groups, member } = groupFiles(files, auto, null, over);
    const series = groups.filter(g => g.type === 'series');
    assert.equal(series.length, 1);
    assert.deepEqual([...new Set(series[0].seasons.map(x => x.group))], ['Episodes', 'OVA & Movies', 'Clips']);
    assert.equal(member.get(ova.path).group, 'OVA & Movies', 'the OVA name alone is enough');
    assert.equal(member.get(movie.path).group, 'OVA & Movies');
    assert.equal(member.get(clip.path).group, 'Clips');
});

test('the AI may say what kind of video each one is', async () => {
    const reply = text => ({ ask: async () => text });
    const r = await askShows(reply('{"shows":[],"clips":{"c1":{"show":"JoJo","kind":"OVA"},"c2":{"show":"JoJo","kind":"nonsense"}}}'), [], [{ name: 'a' }, { name: 'b' }]);
    assert.deepEqual(r.clips, { 0: 'JoJo', 1: 'JoJo' });
    assert.deepEqual(r.kinds, { 0: 'ova' });
});

test('Dragon Ball and Dragon Ball Z are one franchise; a show under 3 videos gets no folder', () => {
    const ep = (d, n) => vid(`${d}/${d} - S01E0${n}.mkv`);
    const files = [ep('Dragon Ball', 1), ep('Dragon Ball', 2), ep('Dragon Ball Z', 1), ep('Dragon Ball Z', 2), ep('Tiny Show', 1), ep('Tiny Show', 2)];
    const { groups, member } = groupFiles(files, auto);
    assert.deepEqual(groups.filter(g => g.type === 'series').map(g => [g.title, g.files.length]), [['Dragon Ball', 4]]);
    assert.ok(!member.has(files[4].path), 'the two Tiny Show videos stay single');
});
