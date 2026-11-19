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
    const settings = { file: path.join(dir, 'settings.json'), get: key => key === 'libraryDir' ? dir : {} };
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
    assert.deepEqual(new AiClient({ id: 'openai', model: 'gpt-5-mini', apiKey: 'k' }, { Anthropic: class {}, OpenAI: class {} }).effortParams('none'), { reasoning_effort: 'minimal' });
});

// ---- Chunk 204: AI for leftovers ----
const { proposalInput: baseInput, leftoverInput } = require('../plugin/core/organizationproposals');
const { proposeLeftovers, LEFTOVERS } = require('../plugin/core/organize');
const { createOrganizeRun } = require('../plugin/core/organizerun');

// Folder grouping (201) already ran: high, medium and manual groups plus loose files in two divisions.
function leftoverFixture(extra = () => {}) {
    const d = (value, origin = 'source') => ({ value, origin });
    const ev = level => d({ evidence: { level, reasons: [level === 'high' ? 'album-tag' : 'folder-name'] } });
    const state = { groups: [], sections: [], assets: [], placements: [], exclusions: [], pending: [] };
    const inventory = new Map();
    const group = (id, division, label, level, extra = {}) => state.groups.push({ id, division, role: 'set', label: d(label), metadata: ev(level), ...extra });
    const add = (division, folder, name, groupId, origin = 'source') => {
        const key = `k${state.assets.length}`;
        state.assets.push({ key, source: 'local', kind: division === 'video' ? 'video' : 'audio', division, path: `C:/Users/Me/Media/${folder}/${name}` });
        state.placements.push({ assetKey: key, groupId: d(groupId, origin) });
        inventory.set(key, { title: name });
        return key;
    };
    group('dr1', 'music', 'Danganronpa 1 OST', 'high');
    group('dr2', 'music', 'Danganronpa 2 OST', 'medium');
    group('dr3', 'music', 'Danganronpa V3 OST', 'medium');
    group('mine', 'music', 'My picks', 'medium', { label: d('My picks', 'manual') });
    state.groups.push({ id: 'jojo', division: 'video', role: 'umbrella', label: d('JoJo'), metadata: ev('high') });
    group('s1', 'video', 'Season 1', 'high', { parent: d('jojo') });
    for (let i = 1; i <= 3; i++) add('music', 'Danganronpa 1 OST', `0${i} Theme.mp3`, 'dr1');
    for (let i = 1; i <= 2; i++) add('music', 'Danganronpa 2 OST', `0${i} Box.mp3`, 'dr2');
    for (let i = 1; i <= 2; i++) add('music', 'Danganronpa V3 OST', `0${i} Trial.mp3`, 'dr3');
    for (let i = 1; i <= 2; i++) add('music', 'Picks', `pick ${i}.mp3`, 'mine', 'manual');
    for (let i = 1; i <= 2; i++) add('music', 'Misc', `untitled ${i}.mp3`, null);
    for (let i = 1; i <= 3; i++) add('video', 'JoJo/Season 1', `JoJo - S01E0${i}.mkv`, 's1');
    for (let i = 1; i <= 3; i++) add('video', 'clips', `Cooking pasta part ${i}.mp4`, null);
    extra({ group, add, d, state, inventory });
    const doc = { revision: 1, state };
    return { doc, inventory, input: () => leftoverInput(baseInput(doc, inventory, 'all')) };
}

// Counts requests and prompt bytes; answers per division with the reply the test supplies.
function countingClient(reply = () => ({ proposals: [] })) {
    const c = { conn: { id: 'deepseek' }, calls: 0, bytes: 0, prompts: [], ask: async (text, image, tokens, opts = {}) => {
        c.calls++; c.bytes += Buffer.byteLength(text, 'utf8'); c.prompts.push(text);
        opts.onResponse?.({ finish: 'complete' });
        return JSON.stringify(reply(text));
    } };
    return c;
}
const tokenFor = (prompt, label) => (prompt.match(new RegExp(`"token":"(\\w+)"[^\\n]*${label}`)) || prompt.match(new RegExp(`\\["(\\w+)","${label}"`)) || [])[1];
const divisionOfPrompt = text => /division: (\w+)/.exec(text)?.[1];

function leftoverRun(f, reply) {
    const commits = [], snapshots = [];
    const stub = countingClient(reply);
    const organization = {
        proposalInput: (scope, target, mode) => { assert.equal(mode, 'leftovers'); return f.input(); },
        candidate: (input, proposals, picks, options) => require('../plugin/core/organizationproposals').candidate(input, proposals, picks, options),
        commitCandidate: (input, state, origin) => { commits.push({ state, origin, snapshotFirst: snapshots.length > 0 }); return { revision: 2, state }; },
        runSnapshot: id => { snapshots.push(id); },
    };
    const values = { aiProvider: 'stub', aiModels: { stub: 'm' } };
    const settings = { get: k => values[k], update: v => Object.assign(values, v) };
    const run = createOrganizeRun({ settings, organization, ai: { AiClient: function () { return stub; }, connection: () => ({}) } });
    return { run, stub, commits, snapshots, values };
}

test('leftovers: one request per division, and high or manual groups never appear in a summary', async () => {
    const f = leftoverFixture();
    const input = f.input();
    assert.ok(input.files.every(file => !['dr1', 'mine', 's1'].includes(file.groupId)), 'high and manual members are not leftovers');
    const stub = countingClient();
    const result = await proposeLeftovers(stub, input, {});
    assert.equal(stub.calls, 2, 'music and video, one request each');
    assert.equal(result.coverage.calls, 2);
    for (const prompt of stub.prompts) {
        assert.ok(Buffer.byteLength(prompt) <= LEFTOVERS.MAX_PROMPT_BYTES);
        const summaries = prompt.slice(prompt.indexOf('Undecided items:'), prompt.lastIndexOf('Other groups:'));
        assert.ok(!/Danganronpa 1 OST|My picks|Season 1|S01E0/.test(summaries), 'no high or manual group in the summaries');
        assert.ok(!/Users[\\/]Me/.test(prompt), 'no user name in folders');
    }
    assert.match(stub.prompts.find(p => divisionOfPrompt(p) === 'music'), /Danganronpa 1 OST/, 'names list keeps every album for franchises');
});

test('leftovers: a franchise over two albums applies with Needs a look; Undo snapshot comes first', async () => {
    const f = leftoverFixture();
    const { run, stub, commits, snapshots } = leftoverRun(f, text => divisionOfPrompt(text) !== 'music' ? { proposals: [] }
        : { proposals: [{ type: 'franchise', sets: [tokenFor(text, 'Danganronpa 2 OST'), tokenFor(text, 'Danganronpa V3 OST')], label: 'Danganronpa' }] });
    const estimate = await run.start({ mode: 'leftovers', estimate: true });
    assert.equal(estimate.requests, 2);
    assert.ok(estimate.tokens >= 2 * 2500, 'expected output is part of the estimate');
    assert.equal(stub.calls, 0, 'estimating sends nothing');
    const result = await run.start({ mode: 'leftovers' });
    assert.equal(stub.calls, 2);
    assert.equal(result.requests, 2);
    assert.equal(commits.length, 1);
    assert.equal(commits[0].origin, 'ai');
    assert.ok(commits[0].snapshotFirst && snapshots.length === 1, 'run snapshot is taken before the commit');
    const state = commits[0].state;
    const umbrella = state.groups.find(g => g.role === 'umbrella' && g.label.value === 'Danganronpa');
    assert.ok(umbrella, 'franchise created');
    assert.deepEqual(umbrella.metadata.value.evidence, { level: 'medium', reasons: ['ai-franchise'] });
    assert.deepEqual(state.groups.filter(g => g.parent?.value === umbrella.id).map(g => g.id).sort(), ['dr2', 'dr3']);
    const before = f.doc.state;
    for (const id of ['dr1', 'mine', 's1', 'jojo']) assert.deepEqual(state.groups.find(g => g.id === id), before.groups.find(g => g.id === id), `${id} unchanged`);
    assert.deepEqual(state.placements, before.placements, 'no file moved');
    const { REASON } = require('../plugin/core/needslook');
    assert.ok(REASON.ai, 'the ai reason has plain words');
});

test('leftovers: an unsure proposal leaves files ungrouped; a sure one groups them', async () => {
    const reply = unsure => text => divisionOfPrompt(text) !== 'video' ? { proposals: [] }
        : { proposals: [{ type: 'set', items: [tokenFor(text, 'clips')], label: 'Cooking pasta', ...(unsure ? { unsure: true } : {}) }] };
    const a = leftoverRun(leftoverFixture(), reply(true));
    const r = await a.run.start({ mode: 'leftovers' });
    assert.equal(a.commits.length, 0, 'nothing to commit');
    assert.equal(r.applied, 0);
    const b = leftoverRun(leftoverFixture(), reply(false));
    await b.run.start({ mode: 'leftovers' });
    const state = b.commits[0].state;
    const set = state.groups.find(g => g.label.value === 'Cooking pasta');
    assert.ok(set && set.metadata.value.evidence.level === 'medium');
    assert.equal(state.placements.filter(p => p.groupId.value === set.id).length, 3);
});

test('leftovers: a reply touching a manual group is rejected', async () => {
    const f = leftoverFixture();
    const { run, commits } = leftoverRun(f, text => divisionOfPrompt(text) !== 'music' ? { proposals: [] } : { proposals: [
        { type: 'franchise', sets: [tokenFor(text, 'Danganronpa 2 OST'), tokenFor(text, 'My picks')], label: 'Danganronpa' },
        { type: 'join', items: [tokenFor(text, 'Misc')], into: tokenFor(text, 'My picks') },
    ] });
    const r = await run.start({ mode: 'leftovers' });
    assert.equal(commits.length, 0);
    assert.equal(r.applied, 0);
});

test('leftovers: the monthly budget stops the run before any request', async () => {
    const { run, stub, values } = leftoverRun(leftoverFixture());
    Object.assign(values, { aiBudgetK: 1, aiSpend: { month: require('../plugin/core/aispend').monthOf(), input: 5000, output: 0, calls: 1 } });
    await assert.rejects(run.start({ mode: 'leftovers' }), /budget/);
    assert.equal(stub.calls, 0);
});

// Follow-up: franchises may hold tagged (high) albums and fan works whose names do not share the franchise name.
const fnaf = () => leftoverFixture(({ group, add, d }) => {
    group('f1', 'music', 'FNAF 1 Soundtrack', 'high');
    group('f2', 'music', 'FNAF 2 Soundtrack', 'high');
    group('joy', 'music', 'The Joy of Creation OST', 'medium');
    group('candy', 'music', 'Candy Tunes', 'high', { label: d('Candy Tunes', 'manual') });
    for (const [id, folder] of [['f1', 'FNAF 1'], ['f2', 'FNAF 2'], ['joy', 'Joy'], ['candy', 'Candy']]) for (let i = 1; i <= 2; i++) add('music', folder, `0${i} ${folder}.mp3`, id);
});
const franchiseReply = labels => text => divisionOfPrompt(text) !== 'music' ? { proposals: [] }
    : { proposals: [{ type: 'franchise', sets: labels.map(l => tokenFor(text, l)), label: "Five Nights at Freddy's" }] };

test('leftovers: a franchise parents tagged albums and a fan game with no shared name, and needs a look', async () => {
    const f = fnaf();
    const { run, commits, snapshots } = leftoverRun(f, franchiseReply(['FNAF 1 Soundtrack', 'FNAF 2 Soundtrack', 'The Joy of Creation OST']));
    await run.start({ mode: 'leftovers' });
    assert.equal(commits.length, 1);
    assert.equal(commits[0].origin, 'ai');
    assert.ok(commits[0].snapshotFirst && snapshots.length === 1);
    const state = commits[0].state;
    const top = state.groups.find(g => g.role === 'umbrella' && g.label.value === "Five Nights at Freddy's");
    assert.deepEqual(state.groups.filter(g => g.parent?.value === top.id).map(g => g.id).sort(), ['f1', 'f2', 'joy']);
    assert.deepEqual(top.metadata.value.evidence, { level: 'medium', reasons: ['ai-franchise'] });
    assert.ok(top.label.origin !== 'manual' && !top.metadata.value.reviewed, 'shows Needs a look');
    assert.deepEqual(state.placements, f.doc.state.placements, 'album memberships unchanged');
    for (const id of ['f1', 'f2', 'joy']) {
        const { parent, ...rest } = state.groups.find(g => g.id === id);
        const { parent: none, ...was } = f.doc.state.groups.find(g => g.id === id);
        assert.deepEqual(rest, was, `${id}: only the parent link changed`);
    }
    assert.ok(require('../plugin/core/needslook').REASON['ai-franchise']);
});

test('leftovers: a manual album is never re-parented into a franchise', async () => {
    const f = fnaf();
    const { run, commits } = leftoverRun(f, franchiseReply(['FNAF 1 Soundtrack', 'FNAF 2 Soundtrack', 'Candy Tunes']));
    await run.start({ mode: 'leftovers' });
    const state = commits[0].state;
    assert.equal(state.groups.find(g => g.id === 'candy').parent, undefined);
    assert.equal(state.groups.filter(g => g.parent?.value && ['f1', 'f2'].includes(g.id)).length, 2);
});

test('leftovers: a one-child franchise is rejected', async () => {
    const { run, commits } = leftoverRun(fnaf(), franchiseReply(['FNAF 1 Soundtrack']));
    await run.start({ mode: 'leftovers' });
    assert.equal(commits.length, 0);
});

test('leftovers: adding an album to an existing source franchise flags that franchise for a look', async () => {
    const f = leftoverFixture(({ d, state }) => {
        state.groups.push({ id: 'dru', division: 'music', role: 'umbrella', label: d('Danganronpa'), metadata: d({ evidence: { level: 'high', reasons: ['parent-folder'] } }) });
        state.groups.find(g => g.id === 'dr1').parent = d('dru');
    });
    const { run, commits } = leftoverRun(f, (text => divisionOfPrompt(text) !== 'music' ? { proposals: [] }
        : { proposals: [{ type: 'franchise', sets: [tokenFor(text, 'Danganronpa 2 OST')], label: 'Danganronpa' }] }));
    await run.start({ mode: 'leftovers' });
    const state = commits[0].state;
    assert.equal(state.groups.find(g => g.id === 'dr2').parent.value, 'dru');
    assert.equal(state.groups.filter(g => g.role === 'umbrella' && g.division === 'music').length, 1, 'no twin franchise');
    assert.deepEqual(state.groups.find(g => g.id === 'dru').metadata.value.evidence, { level: 'medium', reasons: ['ai-franchise'] });
});

// Fan games with unrelated names: folder and artist hints travel with the names list.
const edens = () => leftoverFixture(({ group, add, inventory }) => {
    group('peg', 'music', "Project: Eden's Garden OST", 'high');
    for (let i = 1; i <= 2; i++) inventory.get(add('music', 'Danganronpa fan games/Eden', `0${i} Eden.mp3`, 'peg')).author = 'Team Eden';
    for (const key of ['k0', 'k1', 'k2']) inventory.get(key).author = 'Masafumi Takada';
});

test('leftovers: names carry folder and artist hints only when present', () => {
    const names = new Map(edens().input().setNames.map(n => [n.id, n]));
    assert.equal(names.get('peg').folder, 'Danganronpa fan games/Eden');
    assert.equal(names.get('peg').artist, 'Team Eden');
    assert.equal(names.get('dr1').artist, 'Masafumi Takada');
    assert.equal('artist' in names.get('dr2'), false, 'no artist tag, no hint');
    assert.equal('folder' in names.get('jojo'), false, 'an umbrella has no files of its own');
    assert.ok([...names.values()].every(n => !/Users|Me\//.test(n.folder || '')), 'no user name');
});

test("leftovers: a fan game with an unrelated name joins its franchise (Project: Eden's Garden)", async () => {
    const f = edens();
    let prompt = '';
    const { run, commits } = leftoverRun(f, text => { if (divisionOfPrompt(text) !== 'music') return { proposals: [] }; prompt = text;
        return { proposals: [{ type: 'franchise', sets: ['Danganronpa 1 OST', 'Danganronpa 2 OST', "Project: Eden's Garden OST"].map(l => tokenFor(text, l)), label: 'Danganronpa' }] }; });
    await run.start({ mode: 'leftovers' });
    assert.match(prompt, /Danganronpa fan games\/Eden/);
    assert.match(prompt, /Project: Eden's Garden/);
    const state = commits[0].state;
    const top = state.groups.find(g => g.role === 'umbrella' && g.label.value === 'Danganronpa');
    assert.deepEqual(state.groups.filter(g => g.parent?.value === top.id).map(g => g.id).sort(), ['dr1', 'dr2', 'peg']);
    assert.deepEqual(top.metadata.value.evidence, { level: 'medium', reasons: ['ai-franchise'] });
});

test('leftovers: a row the store rejects (a YouTube sound kept as video in Sound effects) is skipped, not fatal', async () => {
    const f = leftoverFixture(({ add, state }) => { for (const n of ['boom 1.mp4', 'boom 2.mp4']) { const key = add('sfx', 'yt', n, null); Object.assign(state.assets.find(a => a.key === key), { kind: 'video', source: 'youtube' }); } });
    const stub = countingClient(text => ({ proposals: divisionOfPrompt(text) === 'sfx' ? [{ type: 'set', items: [tokenFor(text, 'Media/yt')], label: 'Booms' }] : [] }));
    const result = await proposeLeftovers(stub, f.input(), {});
    assert.equal(stub.calls, 3, 'the other divisions still run');
    assert.equal(result.coverage.skippedWhy.invalid, 1);
});

// Chunk 207: franchise rows tolerate bad tokens and fold a folder umbrella into a section.
const umbrellaFixture = () => leftoverFixture(({ group, add, d, state }) => {
    state.groups.push({ id: 'eden', division: 'music', role: 'umbrella', label: d("Project: Eden's Garden"), metadata: d({ evidence: { level: 'high', reasons: ['parent-folder'] } }) });
    for (const id of ['ch1', 'ch2']) { group(id, 'music', `Eden ${id}`, 'high', { parent: d('eden') }); for (let i = 1; i <= 2; i++) add('music', `Eden/${id}`, `0${i} ${id}.mp3`, id); }
});
const danganReply = (labels, extra = []) => text => divisionOfPrompt(text) !== 'music' ? { proposals: [] }
    : { proposals: [{ type: 'franchise', sets: [...labels.map(l => tokenFor(text, l)), ...extra], label: 'Danganronpa' }] };

test("leftovers: a source umbrella inside a franchise folds into a section named after it and goes away", async () => {
    const f = umbrellaFixture(), { run, commits } = leftoverRun(f, danganReply(['Danganronpa 1 OST', 'Danganronpa 2 OST', "Project: Eden's Garden"]));
    await run.start({ mode: 'leftovers' });
    const state = commits[0].state;
    const top = state.groups.find(g => g.role === 'umbrella' && g.label.value === 'Danganronpa');
    assert.deepEqual(state.groups.filter(g => g.parent?.value === top.id).map(g => g.id).sort(), ['ch1', 'ch2', 'dr1', 'dr2']);
    const section = state.sections.find(s => s.groupId === top.id);
    assert.equal(section.label.value, "Project: Eden's Garden");
    for (const id of ['ch1', 'ch2']) assert.equal(state.groups.find(g => g.id === id).section.value, section.id);
    assert.equal(state.groups.some(g => g.id === 'eden'), false, 'the emptied umbrella is removed');
    const org = require('../plugin/core/organization');
    assert.doesNotThrow(() => { org.validateState(structuredClone(state)); org.enforceOrigin(f.doc.state, state, 'ai'); }, 'the real store accepts it');
    assert.deepEqual(top.metadata.value.evidence, { level: 'medium', reasons: ['ai-franchise'] });
});

test('leftovers: a hand-made umbrella is skipped alone and the rest of the franchise still applies', async () => {
    const f = umbrellaFixture(); f.doc.state.groups.find(g => g.id === 'eden').label = { value: "Project: Eden's Garden", origin: 'manual' };
    const { run, commits } = leftoverRun(f, danganReply(['Danganronpa 1 OST', 'Danganronpa 2 OST', "Project: Eden's Garden"]));
    await run.start({ mode: 'leftovers' });
    const state = commits[0].state;
    assert.ok(state.groups.some(g => g.id === 'eden'));
    assert.deepEqual(state.groups.filter(g => g.parent?.value && !['ch1', 'ch2', 's1'].includes(g.id)).map(g => g.id).sort(), ['dr1', 'dr2']);
});

test('leftovers: one bad token among three good ones still gives three members', async () => {
    const { run, commits } = leftoverRun(leftoverFixture(), danganReply(['Danganronpa 1 OST', 'Danganronpa 2 OST', 'Danganronpa V3 OST'], ['Z99']));
    await run.start({ mode: 'leftovers' });
    const state = commits[0].state, top = state.groups.find(g => g.role === 'umbrella' && g.label.value === 'Danganronpa');
    assert.equal(state.groups.filter(g => g.parent?.value === top.id).length, 3);
});

test('leftovers: a Windows folder hint keeps its last two levels', () => {
    const f = leftoverFixture(({ add, group }) => { group('fn3', 'music', 'FNaF 3', 'high'); add('music', 'FNAF/3 FNaF 3', '01.mp3', 'fn3'); });
    f.doc.state.assets.find(a => a.path.includes('3 FNaF 3')).path = 'C:\\Users\\Me\\Media\\FNAF\\3 FNaF 3\\01.mp3';
    assert.equal(f.input().setNames.find(n => n.id === 'fn3').folder, 'FNAF/3 FNaF 3');
});

test('leftovers: skipped rows are counted and traced by reason, without paths', async () => {
    const events = [];
    const stub = countingClient(text => divisionOfPrompt(text) !== 'music' ? { proposals: [] } : { proposals: [
        { type: 'franchise', sets: ['Z98', 'Z99'], label: 'Ghost' },
        { type: 'set', items: [tokenFor(text, 'Misc')], label: 'Misc picks', unsure: true } ] });
    const result = await proposeLeftovers(stub, leftoverFixture().input(), { trace: (event, fields) => events.push([event, fields]) });
    assert.equal(result.coverage.reasons.unsure, 1);
    assert.equal(result.coverage.reasons['bad-token'], 1);
    const skips = events.filter(e => e[0] === 'organize.skip').map(e => e[1]);
    assert.deepEqual(skips.map(s => [s.division, s.why, s.name]).sort(), [['music', 'bad-token', 'ghost'], ['music', 'unsure', 'misc-picks']]);
    assert.ok(!/Users|Media/.test(JSON.stringify(events)));
});

test('leftovers: a section row puts sets of an existing franchise under a new divider', async () => {
    const f = leftoverFixture(({ group, add, d, state }) => {
        state.groups.push({ id: 'dru', division: 'music', role: 'umbrella', label: d('Danganronpa'), metadata: d({ evidence: { level: 'high', reasons: ['parent-folder'] } }) });
        for (const id of ['dr1', 'dr2']) state.groups.find(g => g.id === id).parent = d('dru');
    });
    const { run, commits } = leftoverRun(f, text => divisionOfPrompt(text) !== 'music' ? { proposals: [] }
        : { proposals: [{ type: 'section', sets: [tokenFor(text, 'Danganronpa 2 OST')], label: 'Sequels', under: /\["(S\d+)","Danganronpa","umbrella"/.exec(text)?.[1] }] });
    await run.start({ mode: 'leftovers' });
    const state = commits[0].state, section = state.sections.find(s => s.label.value === 'Sequels');
    assert.equal(section.groupId, 'dru');
    assert.equal(state.groups.find(g => g.id === 'dr2').section.value, section.id);
    assert.equal(state.groups.find(g => g.id === 'dr1').section, undefined);
});
