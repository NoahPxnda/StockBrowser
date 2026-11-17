const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { groupFiles, seriesKey } = require('../plugin/core/foldergroups');
const { stripProfile } = require('../plugin/core/organize');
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

const seasonRows = g => g.seasons.map(s => `${s.group}|${s.title}|${s.files.length}`);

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

test('profile names are stripped from paths sent to AI', () => {
    assert.equal(stripProfile('C:\\Users\\Noah\\Videos\\Anime'), '~\\Videos\\Anime');
    assert.equal(stripProfile('/home/noah/stock/jojo'), '~/stock/jojo');
    assert.equal(stripProfile('Anime/Users guide'), 'Anime/Users guide');
});


test('six-media policy uses descriptive evidence in separate validated durable groups', async () => {
    const fs = require('node:fs');
    const { tempDir } = require('./helpers');
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const { Tags } = require('../plugin/core/tags');
    const { proposeOrganization } = require('../plugin/core/organize');
    const policies = { music: 'artist/franchise and album/source collection', sfx: 'use/action', video: 'subject/franchise and role', image: 'subject/use', texture: 'material/surface', gif: 'subject/reaction/use' };
    const labels = ['Instrumental', 'Impacts', 'Nature clips', 'Landscapes', 'Stone surfaces', 'Surprised reactions'];
    const dir = tempDir();
    const settings = { get: key => key === 'libraryDir' ? dir : {} };
    const tags = new Tags(settings);
    const downloads = Object.keys(policies).flatMap((division, i) => [0, 1].map(n => ({ key: `sample:${i}:${n}`, source: 'sample', kind: i < 2 ? 'audio' : division === 'texture' ? 'image' : division, category: division, title: `file${i * 2 + n}`, localFile: path.join(dir, `file${i * 2 + n}`), duration: 3 })));
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json'), downloads: () => downloads, tags });
    for (const asset of downloads) {
        tags.setAi(asset.key, ['Rain', 'Fire'], { by: 'local', sig: 'x' });
        tags.remove(asset.key, 'Fire');
        tags.add(asset.key, labels[Number(asset.key.split(':')[1])]);
    }
    org.refresh([], settings, [], () => {});
    const tagsBefore = fs.readFileSync(tags.file, 'utf8');
    const input = org.proposalInput('all');
    let calls = 0;
    const proposals = await proposeOrganization({ ask: async text => {
        if (!text.startsWith('Suggest organization changes')) return '{"relations":[]}';
        const listed = JSON.parse(text.slice(text.indexOf('{"files":')));
        const division = listed.files[0].division;
        assert.ok(text.includes(policies[division]), division);
        assert.match(text, /Descriptive tags cannot establish album, franchise, person or edition identity/);
        assert.match(text, /two opened folder levels/);
        assert.match(text, /Do not force single-file collections/);
        assert.equal(listed.files.length, 2);
        assert.ok(listed.files.every(file => file.duration === 3 && file.tags.includes(labels[calls]) && !file.tags.includes('Fire') && !file.album && !file.artist));
        if (division === 'image') assert.match(text, /The user fixed these by hand/);
        const label = labels[calls++];
        return JSON.stringify({ proposals: [{ name: label, evidence: listed.files.map(file => file.id), create: [{ token: 'new0', kind: 'group', division, role: 'set', label }], changes: listed.files.map(file => ({ kind: 'placement', id: file.id, field: 'groupId', before: null, after: 'new0' })) }] });
    } }, input, { examples: [{ division: 'image', before: 'Pictures', after: 'Landscapes' }] });
    assert.equal(calls, 6);
    assert.equal(proposals.length, 6);
    const candidate = org.candidate(input, proposals, proposals.map(p => ({ id: p.id })), { mode: 'organize' });
    org.commitCandidate(input, candidate.state);
    org.refresh([], settings, [], () => {});
    const reopened = new LibraryOrganization({ file: org.store.file, downloads: () => downloads, tags });
    reopened.refresh([], settings, [], () => {});
    const state = reopened.current().state;
    assert.equal(state.groups.length, 6);
    for (const placement of state.placements) {
        const group = state.groups.find(g => g.id === placement.groupId.value);
        const asset = state.assets.find(a => a.key === placement.assetKey);
        assert.equal(group.division, asset.division);
        assert.ok(!group.parent?.value);
    }
    assert.equal(fs.readFileSync(tags.file, 'utf8'), tagsBefore);
});

test('ai.js turns DeepSeek thinking off for no-thinking asks, retrying without it when refused', async () => {
    const seen = [];
    const make = (model, fail) => {
        const c = new AiClient({ id: 'deepseek', model, apiKey: 'k', label: 'DeepSeek' }, { Anthropic: class {}, OpenAI: class {} });
        c.client = { chat: { completions: { create: async b => { seen.push(b); if (fail && 'thinking' in b) { const e = new Error('Unknown parameter: thinking'); e.status = 400; throw e; } return { choices: [{ message: { content: 'ok' } }] }; } } } };
        return c;
    };
    await make('deepseek-flash').ask('q', null, 100, { effort: 'none' });
    assert.deepEqual(seen[0].thinking, { type: 'disabled' });
    seen.length = 0;
    await make('deepseek-flash').ask('q', null, 100);
    assert.equal('thinking' in seen[0], false);
    seen.length = 0;
    assert.equal(await make('deepseek-old', true).ask('q', null, 100, { effort: 'none' }), 'ok');
    assert.deepEqual(seen.map(b => 'thinking' in b), [true, false]);
    // OpenAI/Gemini unchanged by the no-thinking ask
    assert.equal(new AiClient({ id: 'openai', model: 'gpt-5-mini', apiKey: 'k' }, { Anthropic: class {}, OpenAI: class {} }).effortParams('none'), null);
});
