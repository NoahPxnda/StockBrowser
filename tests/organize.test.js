const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { groupFiles, seriesKey } = require('../plugin/core/foldergroups');
const { mapLines, askAlbums, askPacks, planOrganize, applyProposal, removeFromOverrides, moveInOverrides, stripProfile } = require('../plugin/core/organize');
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
    const { lines } = mapLines({ series: [{ title: 'x', count: 1, folder: 'C:\Users\Noah\Videos', keys: ['k'] }], clips: [{ path: '/p', name: 'c', folder: '/Users/noah/Movies' }], albums: [], tracks: [], sounds: [] });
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
    assert.equal(r.proposals[1].id, 'show:split:1');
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

