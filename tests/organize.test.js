const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { groupFiles, seriesKey } = require('../plugin/core/foldergroups');
const { mapLines, askAlbums, askPacks, planOrganize, fixAlbums, cleanList, applyProposal, removeFromOverrides, moveInOverrides, stripProfile } = require('../plugin/core/organize');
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
    const merged = series.find(s => s.seasons.length === 1 && s.files.length === 4);
    assert.ok(merged && merged.seasons[0].title === 'Season 1', 'the same season number in two folders is one season');
});

test('what the AI said (names only) joins the rest into one show', () => {
    const base = groupFiles(jojo, auto).groups.filter(g => g.type === 'series');
    const shows = {};
    for (const s of base) for (const k of (s.parts || [seriesKey(s)])) shows[k] = 'JoJo\'s Bizarre Adventure';
    const { groups } = groupFiles(jojo, auto, null, { shows });
    const series = groups.filter(g => g.type === 'series');
    assert.equal(series.length, 1);
    assert.equal(series[0].seasons.length, 1, "all three Season 1 folders are one season");
    assert.equal(series[0].files.length, 7);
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
    assert.deepEqual(await askAlbums(reply('{"1":{"album":"Kill Command","artist":"FamilyJules"},"5":{"album":"x"}}'), [{ name: 'a' }]), { 0: { album: 'Kill Command', artist: 'FamilyJules', guess: false } });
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

test('Dragon Ball and Dragon Ball Z are one franchise; a show under 3 videos gets no folder', () => {
    const ep = (d, n) => vid(`${d}/${d} - S01E0${n}.mkv`);
    const files = [ep('Dragon Ball', 1), ep('Dragon Ball', 2), ep('Dragon Ball Z', 1), ep('Dragon Ball Z', 2), ep('Tiny Show', 1), ep('Tiny Show', 2)];
    const { groups, member } = groupFiles(files, auto);
    assert.deepEqual(groups.filter(g => g.type === 'series').map(g => [g.title, g.files.length]), [['Dragon Ball', 4]]);
    assert.ok(!member.has(files[4].path), 'the two Tiny Show videos stay single');
});

test('the user-profile part of a path is not sent to the AI', async () => {
    assert.equal(stripProfile('C:\\Users\\Noah\\Videos\\Anime'), '~\\Videos\\Anime');
    assert.equal(stripProfile('/home/noah/stock/jojo'), '~/stock/jojo');
    assert.equal(stripProfile('Anime/Users guide'), 'Anime/Users guide');
    const { lines } = mapLines({ series: [{ title: 'x', count: 1, folder: 'C:\\Users\\Noah\\Videos', keys: ['k'] }], clips: [{ path: '/p', name: 'c', folder: '/Users/noah/Movies' }], albums: [], tracks: [], sounds: [] });
    const prompt = lines.map(l => l.text).join(' ');
    assert.ok(!/Noah|noah/.test(prompt));
});

test('a plan changes nothing; applying writes only what was ticked, under the name the user chose', async () => {
    const client = { ask: async t => /sound effect/.test(t)
        ? '{"packs":{"1":"Kit","2":"Kit","3":"Kit","4":"Lonely"},"themes":{"5":"Footsteps","6":"Footsteps","7":"Footsteps","8":"Rare"}}'
        : '{"1":{"album":"OST","artist":"A"},"2":{"album":"OST","artist":"A"},"3":{"album":"OST","artist":"A"},"4":{"album":"Pair","artist":"A"},"5":{"album":"Pair","artist":"A"}}' };
    const input = { series: [], clips: [], tracks: ['A', 'B', 'C', 'D', 'E'].map(n => ({ path: `/m/${n}.mp3`, name: n })), sounds: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map(n => ({ path: `/s/${n}.wav`, name: n })) };
    const { proposals, themes } = await planOrganize(client, input, {});
    assert.deepEqual(proposals.map(p => [p.type, p.count]), [['album', 3], ['pack', 3]], 'an album of two tracks and a pack of one sound are dropped');
    assert.deepEqual(themes, { Footsteps: 3 }, 'themes are suggestions, not packs; a theme on fewer than 3 sounds is dropped');
    const over = { shows: {}, clips: {}, kinds: {}, albums: {}, packs: {} };
    applyProposal(over, proposals[0], 'Better name');
    assert.deepEqual(over.albums['/m/a.mp3'], { album: 'Better name', artist: 'A' });
    assert.deepEqual(over.packs, {}, 'the unticked pack is not written');
});

test('"Ungroup this" takes only that card out of the overrides', () => {
    const over = { shows: { k1: 'JoJo', k2: 'Other' }, clips: { '/a': 'JoJo', '/b': 'Other' }, kinds: { '/a': 'clip', '/b': 'ova' }, albums: {}, packs: {} };
    const out = removeFromOverrides(over, { showKeys: ['k1'], paths: ['/a'] });
    assert.deepEqual(out.shows, { k2: 'Other' });
    assert.deepEqual(out.clips, { '/b': 'Other' });
    assert.deepEqual(out.kinds, { '/b': 'ova' });
    assert.ok(over.shows.k1, 'the old object is untouched');
});

test('"Move to..." renames only answers that exist and keeps the artist', () => {
    const over = { shows: { k1: 'A' }, clips: { '/a': 'A' }, kinds: { '/a': 'ova' }, albums: { '/t': { album: 'A', artist: 'X' } }, packs: {} };
    const out = moveInOverrides(over, { showKeys: ['k1', 'zz'], paths: ['/a', '/t', '/nope'] }, 'B');
    assert.deepEqual(out.shows, { k1: 'B' });
    assert.deepEqual(out.clips, { '/a': 'B' });
    assert.deepEqual(out.kinds, { '/a': 'ova' });
    assert.deepEqual(out.albums, { '/t': { album: 'B', artist: 'X' } });
});

test('a season the AI numbered gets "Season 5: Stone Ocean"; a number in the folder name wins', () => {
    const ep = (d, n, s = 1) => vid(`${d}/${d} - S0${s}E0${n}.mkv`);
    const files = [1, 2, 3].flatMap(n => [ep('Diamond is Unbreakable', n, 4), ep('Stone Ocean', n)]);
    const keys = groupFiles(files, auto).groups.filter(g => g.type === 'series').map(seriesKey);
    assert.equal(keys.length, 2);
    const over = { shows: Object.fromEntries(keys.map(k => [k, 'JoJo'])), clips: {}, kinds: {}, seasons: { [keys.find(k => k.includes('stone ocean'))]: { n: 5, title: 'Stone Ocean' }, [keys.find(k => k.includes('diamond'))]: { n: 2, title: 'X' } } };
    const [jojo] = groupFiles(files, auto, null, over).groups.filter(g => g.type === 'series');
    assert.deepEqual(jojo.seasons.map(s => s.title), ['Season 4', 'Season 5: Stone Ocean']);
});

// ---- Chunk 39: real seasons -------------------------------------------------------------------------------------
const seasonRows = g => g.seasons.map(s => `${s.group}|${s.title}|${s.files.length}`);

test('season folders named "S1 - Subtitle" form a series with subtitles, nested batch folders and extras, without any AI', () => {
    const files = [
        ...[1, 2, 3].map(n => vid(`Grp Show/[Grp] Show S1 - Sub A/[Grp] Show - S01E0${n}.mkv`)),
        ...[1, 2, 3].map(n => vid(`Grp Show/[Grp] Show S2 - Sub B/[Grp] Show - S02E0${n}.mkv`)),
        vid('Grp Show/[Grp] Show S2 - Sub B/Extras/NCOP 01.mkv'),
        ...[5, 6, 7].map(n => vid(`Grp Show/[Grp] Show S3 - Sub C/[Other] Show Part 3 [Batch]/Show - ${n}.mkv`)),
    ];
    const { groups } = groupFiles(files, auto);
    const series = groups.filter(g => g.type === 'series');
    assert.equal(series.length, 1);
    assert.equal(series[0].title, 'Show');
    assert.deepEqual(seasonRows(series[0]), ['Episodes|Season 1: Sub A|3', 'Episodes|Season 2: Sub B|3', 'Episodes|Season 3: Sub C|3', 'Clips|Clips|1']);
});

test('a lone "Part 1" folder is not a season', () => {
    const { seasonDirsOf } = require('../plugin/core/foldergroups');
    const lone = seasonDirsOf([1, 2, 3].map(n => vid(`Show/Part 1/Show - 0${n}.mkv`)));
    assert.equal(lone.size, 0);
    const two = seasonDirsOf([vid('Show/Show Part 1/a.mkv'), vid('Show/Show Part 2/b.mkv'), vid('Show/Other Part 1/c.mkv')]);
    assert.deepEqual([...two.values()].map(x => x.num).sort(), [1, 2]); // "Other Part 1" has no sibling of its own show name
});

test('AI-placed episodes split into seasons: file number, then folder, then the AI answer, else one "Episodes" bucket', () => {
    const dump = ['S01E01', 'S01E02', 'S02E01'].map(n => vid(`Dump/Show.${n}.mkv`));
    const over = { clips: {}, kinds: {} };
    for (const f of dump) { over.clips[f.path.toLowerCase()] = 'Show'; over.kinds[f.path.toLowerCase()] = 'episode'; }
    let g = groupFiles(dump, auto, null, over).groups.find(x => x.type === 'series');
    assert.deepEqual(seasonRows(g), ['Episodes|Season 1|2', 'Episodes|Season 2|1']);
    // No numbers, two folders: one season per folder.
    const nonum = [vid('A/Arc One/intro.mkv'), vid('A/Arc One/finale.mkv'), vid('A/Arc Two/start.mkv')];
    const o2 = { clips: {}, kinds: {} };
    for (const f of nonum) { o2.clips[f.path.toLowerCase()] = 'Show'; o2.kinds[f.path.toLowerCase()] = 'episode'; }
    g = groupFiles(nonum, auto, null, o2).groups.find(x => x.type === 'series');
    assert.deepEqual(seasonRows(g).sort(), ['Episodes|Arc One|2', 'Episodes|Arc Two|1']);
    // One folder, no numbers: a bucket, and the AI's season answer is used only when files and folders give none.
    const one = [vid('B/x.mkv'), vid('B/y.mkv'), vid('B/z.mkv')];
    const o3 = { clips: {}, kinds: {}, episodeSeasons: {} };
    for (const f of one) { o3.clips[f.path.toLowerCase()] = 'Show'; o3.kinds[f.path.toLowerCase()] = 'episode'; }
    g = groupFiles(one, auto, null, o3).groups.find(x => x.type === 'series');
    assert.deepEqual(seasonRows(g), ['Episodes|Episodes|3']);
    for (const f of one) o3.episodeSeasons[f.path.toLowerCase()] = { n: 3, title: 'Third' };
    g = groupFiles(one, auto, null, o3).groups.find(x => x.type === 'series');
    assert.deepEqual(seasonRows(g), ['Episodes|Season 3: Third|3']);
});

test('episodeSeasons is written by applyProposal and removed by Ungroup / removeFromOverrides', () => {
    const over = { shows: {}, clips: {}, kinds: {}, albums: {}, packs: {} };
    applyProposal(over, { name: 'Show', shows: [], seasons: [], clips: [{ path: '/a.mkv', kind: 'episode', season: { n: 3, title: 'Third' } }], tracks: [], sounds: [] });
    assert.deepEqual(over.episodeSeasons, { '/a.mkv': { n: 3, title: 'Third' } });
    assert.deepEqual(removeFromOverrides(over, { paths: ['/a.mkv'] }).episodeSeasons, {});
    const edit = require('../plugin/core/groupedit');
    const out = edit.ungroup(over, { type: 'season', paths: ['/a.mkv'], showKeys: [] });
    assert.equal(out.episodeSeasons['/a.mkv'], undefined);
});

test('ai.js sends reasoning_effort for gpt-5-mini only, and retries without it when a 400 names it', async () => {
    const seen = [];
    const make = (id, model, fail) => {
        const c = new AiClient({ id, model, apiKey: 'k', label: id }, { Anthropic: class {}, OpenAI: class {} });
        c.client = { chat: { completions: { create: async b => { seen.push(b); if (fail && 'reasoning_effort' in b) { const e = new Error('Unknown parameter: reasoning_effort'); e.status = 400; throw e; } return { choices: [{ message: { content: 'ok' } }] }; } } } };
        return c;
    };
    seen.length = 0;
    await make('openai', 'gpt-5-mini').ask('q', null, 100, { effort: 'low' });
    assert.equal(seen[0].reasoning_effort, 'minimal');
    seen.length = 0;
    await make('openai', 'gpt-4o').ask('q', null, 100, { effort: 'low' });
    assert.equal('reasoning_effort' in seen[0], false);
    seen.length = 0;
    const r = await make('openai', 'gpt-5-nano', true).ask('q', null, 100, { effort: 'low' });
    assert.equal(r, 'ok');
    assert.deepEqual(seen.map(b => 'reasoning_effort' in b), [true, false]);
    seen.length = 0;
    await make('openai', 'gpt-5-nano', true).ask('q', null, 100, { effort: 'low' });
    assert.deepEqual(seen.map(b => 'reasoning_effort' in b), [false]); // remembered for the session
});

// ---- Chunk 43: loose stays loose, ask again, why, reply box, OSTs
test('chunk 43: refinePlan renames, merges, moves, splits and drops; bad ops are skipped with a reason', () => {
    const { refinePlan, finish } = require('../plugin/core/organize');
    const empty = () => ({ series: [], clips: [], tracks: [], sounds: [], soundNames: {}, albumList: [], shows: [], seasons: [], paths: [] });
    const show = (id, name, clipNames) => finish({ ...empty(), id, type: 'franchise', name, clips: clipNames.map(n => ({ path: `c:/${id}/${n}.mkv`, name: n, kind: /ova/i.test(n) ? 'ova' : 'episode', by: 'ai' })) });
    const make = () => [
        show('show:a', 'JoJo', ['Part 6 - 01', 'Part 6 - 02', 'Part 5 - 01']),
        show('show:b', 'Naruto', ['Naruto - 01', 'Naruto - 02', 'Naruto OVA']),
        show('show:c', 'Naruto Shippuden', ['NS - 01', 'NS - 02', 'NS - 03']),
        finish({ ...empty(), id: 'pack:p', type: 'pack', name: 'Kit', sounds: ['c:/s/a.wav', 'c:/s/b.wav', 'c:/s/c.wav'] }),
    ];

    let r = refinePlan(make(), [{ op: 'rename', id: 1, name: 'JoJos Bizarre Adventure' }]);
    assert.equal(r.proposals[0].name, 'JoJos Bizarre Adventure');
    assert.equal(r.applied, 1);

    r = refinePlan(make(), [{ op: 'merge', ids: [2, 3], name: 'Naruto' }]);
    assert.equal(r.proposals.length, 3);
    const naruto = r.proposals.find(p => p.id === 'show:b');
    assert.equal(naruto.count, 6);
    assert.equal(naruto.tree.reduce((n, t) => n + t.count, 0), 6, 'tree rebuilt over both');
    assert.ok(naruto.tree.some(t => t.label === 'OVAs and specials' && t.count === 1));

    r = refinePlan(make(), [{ op: 'move', from: 2, to: 1, match: 'ova' }]);
    assert.equal(r.proposals.find(p => p.id === 'show:a').count, 4);
    assert.equal(r.proposals.find(p => p.id === 'show:b').count, 2);

    r = refinePlan(make(), [{ op: 'split', id: 1, name: 'Stone Ocean', match: 'Part 6' }]);
    assert.equal(r.proposals[1].id, 'franchise:split:1');
    assert.equal(r.proposals[1].name, 'Stone Ocean');
    assert.equal(r.proposals[1].count, 2);
    assert.equal(r.proposals[0].count, 1);

    r = refinePlan(make(), [{ op: 'drop', id: 4 }]);
    assert.ok(!r.proposals.some(p => p.type === 'pack'));

    r = refinePlan(make(), [{ op: 'rename', id: 9, name: 'X' }, { op: 'merge', ids: [1, 4] }, { op: 'move', from: 1, to: 2, match: 'zzz' }, { op: 'split', id: 1, name: 'All', match: 'part' }]);
    assert.equal(r.applied, 0);
    assert.equal(r.skipped, 4);
    assert.match(r.reasons[0], /no group 9/);
    assert.equal(r.proposals[0].count, 3, 'a split of every item is put back');
});

test('chunk 43: OST sounds go to albums, never packs; askPacks "music" answers make an album; groupFiles shows it', async () => {
    const asks = [];
    const client = { ask: async t => {
        asks.push(t);
        if (/a track may already carry/.test(t)) return '{"1":{"album":"Celeste OST","artist":"Lena Raine"}}';
        return '{"music":{"1":{"album":"Hollow Knight OST","artist":"Christopher Larkin"}},"packs":{"1":"Should lose"}}';
    } };
    const input = { series: [], clips: [], tracks: [], sounds: [
        ...[1, 2, 3].map(i => ({ path: `C:/s/celeste/Celeste OST - 0${i} First Steps.mp3`, name: `Celeste OST - 0${i} First Steps`, folder: 'celeste' })),
        ...[1, 2, 3].map(i => ({ path: `C:/s/hk/hk ${i}.mp3`, name: `hk ${i}`, folder: 'hk' })),
    ] };
    const r = await planOrganize(client, input, { scope: 'music' });
    const packsAsk = asks.find(t => /Sound files:/.test(t));
    assert.ok(!/Celeste/.test(packsAsk), 'the OST went to the album question');
    assert.deepEqual(r.proposals.map(p => `${p.type}|${p.name}|${p.count}`).sort(), ['album|Celeste OST|3', 'album|Hollow Knight OST|3']);
    // The card: a sound-typed file with an album answer joins that album.
    const files = [1, 2, 3].map(i => aud(`Sounds/hk ${i}.mp3`));
    const over = { albums: Object.fromEntries(files.map(f => [f.path.toLowerCase(), { album: 'Hollow Knight OST', artist: 'Christopher Larkin' }])) };
    const { groups } = groupFiles(files, () => 'sound', null, over);
    assert.ok(groups.some(g => g.type === 'album' && g.title === 'Hollow Knight OST' && g.files.length === 3));
});

test('chunk 50: disc answers fold into one album with Disc rows, and the disc is saved', async () => {
    const { splitDisc } = require('../plugin/core/foldergroups');
    assert.deepEqual(splitDisc('OST Disc 2'), { name: 'OST', disc: 2 });
    assert.deepEqual(splitDisc('OST (CD 1)'), { name: 'OST', disc: 1 });
    assert.deepEqual(splitDisc('OST - Disc 2 of 3'), { name: 'OST', disc: 2 });
    for (const n of ['JoJo Part 4', 'Vol. 2', 'Disc 1']) assert.deepEqual(splitDisc(n), { name: n, disc: 0 });
    const client = { ask: async () => '{"1":{"album":"OST Disc 1","artist":"A"},"2":{"album":"OST Disc 1","artist":"A"},"3":{"album":"OST","artist":"A","disc":2},"4":{"album":"OST","artist":"A","disc":2}}' };
    const input = { series: [], clips: [], tracks: ['a', 'b', 'c', 'd'].map(n => ({ path: `/m/${n}.mp3`, name: n })), sounds: [] };
    const { proposals } = await planOrganize(client, input, { scope: 'music' });
    const albums = proposals.filter(p => p.type === 'album');
    assert.equal(albums.length, 1);
    assert.equal(albums[0].count, 4);
    assert.deepEqual(Object.keys(albums[0].lines), ['Disc 1', 'Disc 2']);
    const over = { shows: {}, clips: {}, kinds: {}, albums: {}, packs: {} };
    applyProposal(over, albums[0]);
    assert.deepEqual([over.albums['/m/a.mp3'].disc, over.albums['/m/d.mp3'].disc], [1, 2]);
});


// ---- Chunk 56: franchise list first, then sort into it ----------------------------------------------------------
const { mapOrganize, sortOrganize, askMap, askShape, askAlbumSet } = require('../plugin/core/organize');
const { showKey } = require('../plugin/core/foldergroups');

// A client that answers each question type with its own handler (a function of the prompt and its call number, or a value).
function fake(handlers = {}) {
    const calls = {};
    return { calls, ask: async t => {
        const kind = /Library lines/.test(t) ? 'map' : /FIXED list/.test(t) ? 'pick' : /holds these lines/.test(t) ? 'shape' : /sound effect/.test(t) ? 'packs' : /a track may already carry/.test(t) ? 'albums' : /Fix albums that are wrong/.test(t) ? 'fix' : 'other';
        (calls[kind] = calls[kind] || []).push(t);
        const h = handlers[kind];
        const out = typeof h === 'function' ? h(t, calls[kind].length - 1) : h;
        return typeof out === 'string' ? out : JSON.stringify(out || {});
    } };
}
const mapLinesOf = t => t.split('\n').filter(l => /^\d+\. \[/.test(l));
const nums = t => mapLinesOf(t).map(l => Number(l.split('.')[0]));
const numsWhere = (t, re) => mapLinesOf(t).filter(l => re.test(l)).map(l => Number(l.split('.')[0]));
const cids = t => t.split('\n').filter(l => /^c\d+\./.test(l)).map(l => l.split('.')[0]);
const episodes = t => ({ clips: Object.fromEntries(cids(t).map(k => [k, { kind: 'episode' }])) });
const mkAlbum = (title, n, extra = {}) => ({ title, artist: 'X', top: '/m', folder: `f${n}`, franchise: '', paths: [`/m/${n}-a.mp3`, `/m/${n}-b.mp3`], samples: ['a'], tracks: ['a', 'b'].map(k => ({ path: `/m/${n}-${k}.mp3`, name: k, title: k, artist: 'X' })), ...extra });
const empty = { series: [], clips: [], tracks: [], sounds: [], albums: [] };
const entry = (id, name, lines = []) => ({ id, name, aliases: [], tag: '', kind: 'franchise', existing: false, lines: new Set(lines) });

test('chunk 56: two sequential map calls make ONE franchise; the second is told the first name', async () => {
    const clips = Array.from({ length: 600 }, (_, i) => ({ path: `/v/JoJo clip ${i}.mp4`, name: `JoJo clip ${i}`, folder: '' }));
    const client = fake({ map: (t, n) => {
        const ls = nums(t);
        return n === 0 ? { franchises: [{ name: "JoJo's Bizarre Adventure", aliases: ['JJBA'], lines: ls }] } : { franchises: [{ name: 'JJBA', lines: ls }] };
    } });
    const map = await mapOrganize(client, { ...empty, clips }, { scope: 'video' });
    assert.equal(client.calls.map.length, 2, '600 lines: two calls of at most 500');
    assert.match(client.calls.map[1], /JoJo's Bizarre Adventure/);
    assert.equal(map.list.length, 1, 'the alias made it one franchise');
    assert.equal(map.list[0].name, "JoJo's Bizarre Adventure");
    assert.equal(map.list[0].lines.size, 600);
});

test('chunk 56: the closed pick can only answer list numbers', async () => {
    const clips = Array.from({ length: 250 }, (_, i) => ({ path: `/v/thing ${i}.mp4`, name: `Other thing ${i}`, folder: '' }));
    const client = fake({
        pick: (t, n) => Object.fromEntries(t.split('\n').filter(l => /^\d+\. \[/.test(l)).map(l => Number(l.split('.')[0])).map(k => [k, n === 0 && k === 1 ? 7 : (k % 2) + 1])),
        shape: episodes,
    });
    const map = await mapOrganize(client, { ...empty, clips }, { scope: 'video' });
    const r = await sortOrganize(map, [entry('u1', 'Alpha'), entry('u2', 'Beta')]);
    assert.equal(client.calls.pick.length, 3, '250 lines in batches of 100');
    assert.ok(r.proposals.length <= 2);
    assert.equal(r.proposals.reduce((n, p) => n + p.clips.length, 0), 249, 'number 7 is outside the list: ignored');
});

test('chunk 56: a character or theme is never a franchise: Golden Wind music joins JoJo', async () => {
    const input = { ...empty, series: [{ title: 'JoJo Part 5 Golden Wind', count: 39, keys: ['k5'], folder: '/v/JoJo' }], albums: [mkAlbum('JoJo ASBR OST', 1), mkAlbum('Golden Wind OST', 2)] };
    const client = fake({ map: t => ({ franchises: [{ name: "JoJo's Bizarre Adventure", tag: 'JOJO', lines: nums(t) }] }) });
    const { proposals } = await planOrganize(client, input, { scope: 'all' });
    assert.match(client.calls.map[0], /never a franchise of its own/);
    const f = proposals.filter(p => p.type === 'franchise');
    assert.equal(f.length, 1);
    assert.equal(f[0].name, "JoJo's Bizarre Adventure");
    assert.equal(f[0].albums, 2);
    assert.equal(f[0].series.length, 1);
    assert.ok(!proposals.some(p => /^Golden Wind$/.test(p.name)));
    const over = applyProposal({ shows: {}, clips: {}, kinds: {}, albums: {}, packs: {} }, f[0]);
    assert.equal(over.shows.k5, "JoJo's Bizarre Adventure");
    assert.equal(over.franchise['/m/1-a.mp3'], "JoJo's Bizarre Adventure");
    assert.deepEqual(over.groupMeta[showKey("JoJo's Bizarre Adventure")], { name: "JoJo's Bizarre Adventure", type: 'franchise', tag: 'JOJO' });
});

test('chunk 56: list edits: rename, removed entry stays loose, added entry placed by name without a pick', async () => {
    const naruto = [1, 2, 3].map(n => ({ path: `/v/n/Naruto Shippuden 0${n}.mkv`, name: `Naruto Shippuden 0${n}`, folder: 'n', top: '/v' }));
    const input = { ...empty, clips: naruto, series: [
        { title: 'JoJo Part 6', count: 12, keys: ['k1'], folder: '/a' }, { title: 'JoJo Part 5', count: 39, keys: ['k2'], folder: '/b' }, { title: 'Trigun', count: 26, keys: ['k3'], folder: '/c' }] };
    const client = fake({
        map: t => ({ franchises: [{ name: 'JoJo', lines: numsWhere(t, /JoJo/) }, { name: 'Trigun', lines: numsWhere(t, /Trigun/) }] }),
        shape: episodes,
    });
    const map = await mapOrganize(client, input, { scope: 'video' });
    assert.equal(map.list.length, 2);
    const r = await sortOrganize(map, [{ ...map.list[0], name: 'JoJo Renamed' }, entry('u9', 'Naruto')]);
    assert.equal(client.calls.pick, undefined, 'nothing is sent to the pick: Trigun is excluded, Naruto matched by name');
    assert.deepEqual(r.proposals.map(p => p.name).sort(), ['JoJo Renamed', 'Naruto']);
    const n = r.proposals.find(p => p.name === 'Naruto');
    assert.equal(n.clips.length, 3);
    assert.ok(n.clips.every(c => c.by === 'name' && c.kind === 'episode'));
    const over = applyProposal({ shows: {}, clips: {}, kinds: {}, albums: {}, packs: {} }, n);
    assert.equal(over.clips['/v/n/naruto shippuden 01.mkv'], 'Naruto');
    assert.equal(over.kinds['/v/n/naruto shippuden 01.mkv'], 'episode');
    assert.equal(over.groupMeta[showKey('Naruto')].type, 'group', 'one kind of loose video: a plain group');
});

test('chunk 56: shape answers are validated: seasons, kinds, sections', async () => {
    const line = text => ({ text, unit: { name: 'x', folder: '' } });
    const reply = obj => ({ ask: async () => JSON.stringify(obj) });
    const parts = { series: [line('a'), line('b')], clips: [line('c'), line('d'), line('e')], albums: [1, 2, 3, 4].map(n => line(`al${n}`)) };
    const answer = { seasons: { s1: { number: 2, title: 'Battle Tendency' }, s2: { number: 0 }, s9: { number: 3 } },
        clips: { c1: { kind: 'OVA' }, c2: { kind: 'unsure' }, c3: { kind: 'clip' } },
        sections: [{ name: 'Show', albums: ['a1', 'a2', 'a9'] }, { name: 'Misc', albums: ['a3'] }, { name: 'Games', albums: ['a3', 'a4', 'a1'] }, { name: 'show', albums: ['a4'] }] };
    const r = await askShape(reply(answer), { name: 'JoJo' }, parts);
    assert.deepEqual(r.seasons, { 0: { n: 2, title: 'Battle Tendency' } });
    assert.equal(r.clips[0].kind, 'ova');
    assert.equal(r.clips[1].kind, '', 'an unsure unit stays loose');
    assert.equal(r.clips[2].kind, 'clip');
    assert.equal(r.unsure, 1);
    assert.deepEqual(r.sections, [{ name: 'Show', albums: [0, 1] }, { name: 'Games', albums: [2, 3] }], 'catch-all and duplicate name dropped, first section wins');
    const few = await askShape(reply(answer), { name: 'JoJo' }, { ...parts, albums: parts.albums.slice(0, 3) });
    assert.deepEqual(few.sections, [], 'sections need 4 albums');
    const numbered = { series: [], clips: [{ text: 'n', unit: { name: 'Show - 07', folder: '' } }], albums: [] };
    assert.equal((await askShape(reply({ clips: { c1: { kind: 'clip' } } }), { name: 'S' }, numbered)).clips[0].kind, 'episode', 'a plain numbered file called "clip" is an episode');
});

test('chunk 56: one-part rule: one series is a group; one new album stands alone', async () => {
    const one = fake({ map: t => ({ franchises: [{ name: 'Trigun', lines: nums(t) }] }) });
    const a = await planOrganize(one, { ...empty, series: [{ title: 'Trigun', count: 26, keys: ['k'], folder: '/t' }] }, { scope: 'video' });
    assert.equal(a.proposals.length, 1);
    assert.equal(a.proposals[0].kind, 'group');
    assert.equal(a.proposals[0].franchise, false);
    const solo = fake({ map: t => ({ franchises: [{ name: 'Solo', lines: nums(t) }] }) });
    const b = await planOrganize(solo, { ...empty, albums: [mkAlbum('Solo OST', 1)] }, { scope: 'music' });
    assert.ok(!b.proposals.some(p => p.type === 'franchise'));
});

test('chunk 56: no memory of earlier runs: two runs send the same questions', async () => {
    const input = { ...empty, clips: [1, 2, 3].map(i => ({ path: `/v/Naruto - 0${i}.mkv`, name: `Naruto - 0${i}`, folder: 'n' })), tracks: [{ path: '/m/x.mp3', name: 'x', title: 'X', folder: 'f' }] };
    const total = c => Object.values(c.calls).reduce((n, l) => n + l.length, 0);
    const make = () => fake({ map: t => ({ franchises: [{ name: 'Naruto', lines: nums(t).slice(0, 1) }] }), shape: episodes });
    const c1 = make(), c2 = make();
    const r = await planOrganize(c1, input, {});
    await planOrganize(c2, input, { asked: new Set(['/v/naruto - 01.mkv', '/v/naruto - 02.mkv', '/v/naruto - 03.mkv', '/m/x.mp3']) });
    assert.equal(total(c2), total(c1));
    assert.ok(total(c1) >= 3);
    assert.deepEqual(r.asked, []);
});

test('chunk 56: an album already filed in a franchise is never moved by the map', async () => {
    const albums = [mkAlbum('A OST', 1, { franchise: 'Persona' }), mkAlbum('B OST', 2), mkAlbum('C OST', 3)];
    const client = fake({ map: t => ({ franchises: [{ name: 'Other Franchise', lines: nums(t) }] }) });
    const { proposals } = await planOrganize(client, { ...empty, albums, franchises: ['Persona'] }, { scope: 'music' });
    assert.match(client.calls.map[0], /\[franchise: Persona\]/);
    const f = proposals.find(p => p.type === 'franchise');
    assert.deepEqual(f.albumList.map(a => a.title), ['B OST', 'C OST']);
    assert.ok(!f.paths.includes('/m/1-a.mp3'));
});

test('chunk 56: seasons the AI numbers show in the tree; sections are validated and written without overwriting hand answers', async () => {
    const dump = [1, 2, 3].map(n => ({ path: path.join(top, `Dump/Show - 0${n}.mkv`), name: `Show - 0${n}`, folder: 'Dump', top }));
    const c1 = fake({ map: t => ({ franchises: [{ name: 'Show', lines: nums(t) }] }), shape: { clips: { c1: { kind: 'episode', season: 3, seasonTitle: 'Third' } } } });
    const plan = await planOrganize(c1, { ...empty, clips: dump }, { scope: 'video' });
    assert.deepEqual(plan.proposals[0].tree.map(t => `${t.label}|${t.count}`), ['Season 3: Third|3']);

    const albums = [1, 2, 3, 4, 5, 6].map(n => mkAlbum(`A${n}`, n));
    const c2 = fake({ map: t => ({ franchises: [{ name: 'JoJo', lines: nums(t) }] }), shape: { sections: [{ name: 'Show', albums: ['a1', 'a2'] }, { name: 'Games', albums: ['a3', 'a4', 'a5', 'a6'] }] } });
    const r = await planOrganize(c2, { ...empty, albums }, { scope: 'music' });
    const p = r.proposals.find(x => x.type === 'franchise');
    assert.deepEqual(Object.keys(p.lines), ['Show', 'Games'], 'the review rows are the sections');
    const over = { shows: {}, clips: {}, kinds: {}, albums: {}, packs: {}, mine: { '/m/1-a.mp3': true }, sections: { '/m/1-a.mp3': 'Mine' } };
    applyProposal(over, p);
    assert.equal(over.sections['/m/1-a.mp3'], 'Mine', 'a hand section is never overwritten');
    assert.equal(over.sections['/m/3-b.mp3'], 'Games');
    assert.deepEqual(over.groupMeta.jojo.sections, ['Show', 'Games']);
});

test('chunk 56: catch-all franchise names are no answer; guesses, themes and the MusicBrainz check still work', async () => {
    const clips = ['a', 'b', 'c'].map(n => ({ path: `/v/${n}.mp4`, name: `vid ${n}`, folder: '' }));
    const r1 = await askMap({ ask: async () => JSON.stringify({ franchises: [{ name: 'Misc', lines: [1] }, { name: 'No franchise', lines: [2] }, { name: 'The Others', lines: [3] }] }) }, clips.map((c, i) => ({ i, text: `[videos] "${c.name}"`, unit: { same: [c] } })));
    assert.deepEqual(r1.franchises.map(f => f.name), ['The Others']);
    const client = fake({
        packs: '{"packs":{},"themes":{"1":"Footsteps","2":"Footsteps","3":"Footsteps"}}',
        albums: '{"1":{"album":"Real","artist":"A","sure":true},"2":{"album":"Real","artist":"A","sure":true},"3":{"album":"Real","artist":"A","sure":true},"4":{"album":"Made up","artist":"B","sure":false},"5":{"album":"Made up","artist":"B","sure":false},"6":{"album":"Made up","artist":"B","sure":false}}',
    });
    const input = { ...empty, tracks: ['a', 'b', 'c', 'd', 'e', 'f'].map(n => ({ path: `/m/${n}.mp3`, name: n })), sounds: [1, 2, 3].map(n => ({ path: `/s/F${n}.wav`, name: `f${n}` })) };
    const r = await planOrganize(client, input, { checkAlbum: async name => name === 'Real' });
    const [real, made] = ['Real', 'Made up'].map(n => r.proposals.find(p => p.name === n));
    assert.deepEqual([real.checked, real.low, made.checked, made.low], [true, false, false, true]);
    assert.deepEqual(r.themeFiles, { Footsteps: ['/s/f1.wav', '/s/f2.wav', '/s/f3.wav'] });
});

test('chunk 56: album fixes still merge discs, drop echoes and validate chains', async () => {
    const mk = (title, n, extra = {}) => mkAlbum(title, n, { tracks: ['a', 'b', 'c'].map(k => ({ path: `/m/${n}-${k}.mp3`, name: k, title: k, artist: 'X' })), paths: ['a', 'b', 'c'].map(k => `/m/${n}-${k}.mp3`), ...extra });
    // sorted by title: Cover(1) Disc A(2) Disc B(3) Mix(4)
    const albums = [mk('Disc A', 1), mk('Disc B', 2), mk('Cover', 3), mk('Mix', 4)];
    const client = fake({ fix: { albums: { 2: { same: 3, disc: 1 }, 1: { title: 'Cover', artist: 'X' }, 4: 'mixed' } }, albums: '{"1":{"album":"Split A","artist":"X"}}' });
    const r = await fixAlbums(client, { ...empty, albums }, {});
    const regroup = r.proposals.find(p => p.type === 'album' && p.name === 'Disc B');
    assert.ok(regroup && regroup.regroup && regroup.count === 6, 'the two disc albums become one');
    assert.ok(!r.proposals.some(p => p.name === 'Cover'), 'an echo rename is dropped');
    assert.ok(r.proposals.some(p => p.name === 'Split A'), 'a mixed album goes track by track');
    assert.equal(r.left.albumsChecked, 4);
    const a = [{ ...mk('A', 1), top: '/x' }, mk('B', 2), mk('C', 3), mk('D', 4)];
    const s = await askAlbumSet({ ask: async () => JSON.stringify({ albums: { 1: { same: 2 }, 2: { same: 3 }, 3: { same: 4 }, 4: { title: 'Misc' } } }) }, a);
    assert.deepEqual(s.regroups.map(g => g.members), [[1, 2, 3]], 'A->B is dropped (other top folder), B->C->D chain merges');
    const t = [];
    await planOrganize({ ask: async x => { t.push(x); return '{}'; } }, { ...empty, tracks: [{ path: '/m/x.mp3', name: 'x', title: 'X', folder: 'f', hasAlbum: true, album: 'Tagged' }] }, { scope: 'music' });
    assert.ok(t.some(x => /\[album tag: Tagged\]/.test(x)));
});

test('chunk 57: cleanList merges same names, ignores unknown ids, drops empty names and cuts at 300; a normal run sends no album-fix prompt', async () => {
    const map = [{ id: 'a', name: 'Naruto', aliases: [], kind: 'franchise', lines: new Set([1, 2]) }, { id: 'b', name: 'Bleach', aliases: [], kind: 'franchise', lines: new Set([3]), existing: true }];
    const out = cleanList([{ id: 'a', name: 'Naruto', kind: 'group' }, { id: 'zzz', name: 'Ghost' }, { name: 'naruto', kind: 'franchise' }, { id: 'b', name: '  ', kind: 'franchise' }, { id: 'b', name: 'Bleach', removed: true }, { name: 'Misc' }, { name: 'Gintama', aliases: ['Gin'] }], map);
    assert.deepEqual(out.map(e => [e.name, e.kind]), [['Naruto', 'group'], ['Gintama', 'franchise']]);
    assert.deepEqual([...out[0].lines], [1, 2]);
    assert.equal(cleanList(Array.from({ length: 400 }, (_, i) => ({ name: 'Show ' + 'abcdefghij'[i % 10] + i })), map).length, 300);
    const t = [];
    const albums = [mkAlbum('A', 1), mkAlbum('B', 2)];
    await planOrganize({ ask: async x => { t.push(x); return '{}'; } }, { ...empty, albums }, { scope: 'music' });
    assert.ok(t.length && !t.some(x => /need fixing/.test(x)), 'album fixes only run in Fix albums');
});

test('chunk 56: the files of a mixed folder are picked one by one; albums made from a franchise line\'s tracks join it', async () => {
    const clips = [1, 2, 3, 4].map(n => ({ path: `/v/Down/${n}.mp4`, name: `file ${n}`, folder: 'Down' }));
    const series = [{ title: 'Naruto', count: 5, keys: ['kn'], folder: '/a' }, { title: 'Bleach', count: 5, keys: ['kb'], folder: '/b' }];
    const client = fake({
        map: t => ({ franchises: [{ name: 'Naruto', lines: numsWhere(t, /Naruto/) }, { name: 'Bleach', lines: numsWhere(t, /Bleach/) }], mixed: numsWhere(t, /\[videos\]/) }),
        pick: t => Object.fromEntries(t.split('\n').filter(l => /^\d+\. \[videos\]/.test(l)).map(l => [l.split('.')[0], Number(/file (\d)/.exec(l)[1]) % 2 ? 1 : 2])),
        shape: episodes,
    });
    const r = await planOrganize(client, { ...empty, clips, series }, { scope: 'video' });
    assert.equal(client.calls.pick.length, 1);
    assert.deepEqual(r.proposals.map(p => [p.name, p.clips.map(c => c.name).sort().join()]).sort(), [['Bleach', 'file 2,file 4'], ['Naruto', 'file 1,file 3']]);
    const music = fake({
        map: t => ({ franchises: [{ name: 'Persona', lines: nums(t) }] }),
        albums: '{"1":{"album":"Persona 5 OST","artist":"Meguro"}}',
    });
    const tracks = [1, 2, 3].map(n => ({ path: `/m/P5/${n}.mp3`, name: `t${n}`, title: `Song ${n}`, artist: 'Meguro', folder: 'P5' }));
    const m = await planOrganize(music, { ...empty, tracks, albums: [mkAlbum('Persona Best', 1)] }, { scope: 'music' });
    const p = m.proposals.find(x => x.type === 'franchise');
    assert.deepEqual(p.albumList.map(a => a.title).sort(), ['Persona 5 OST', 'Persona Best']);
});

test('Fix albums never asks unrelated questions for loose tracks and sounds', async () => {
    const client = fake();
    await fixAlbums(client, { ...empty, albums: [mkAlbum('A', 1), mkAlbum('B', 2)],
        tracks: [{ path: '/loose/x.mp3', name: 'x', title: 'x' }], sounds: [{ path: '/loose/y.wav', name: 'y' }] });
    assert.deepEqual(Object.keys(client.calls), ['fix']);
});

test('Fix albums cancellation prevents the mixed-album follow-up', async () => {
    const ctl = new AbortController();
    const client = fake({ fix: () => { ctl.abort(); return { albums: { 1: 'mixed' } }; } });
    await assert.rejects(fixAlbums(client, { ...empty, albums: [mkAlbum('A', 1), mkAlbum('B', 2)] }, { signal: ctl.signal }), /cancel/i);
    assert.deepEqual(Object.keys(client.calls), ['fix']);
});
