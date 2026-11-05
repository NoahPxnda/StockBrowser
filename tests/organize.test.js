const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { groupFiles, seriesKey } = require('../plugin/core/foldergroups');
const { askShows, askAlbums, askPacks, planOrganize, applyProposal, removeFromOverrides, moveInOverrides, stripProfile } = require('../plugin/core/organize');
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
    const r = await askShows(reply('Sure! {"shows":[{"name":"**JoJo**","series":[1,3,9]}],"clips":{"c1":{"show":"JoJo","kind":"clip"},"c2":"JoJo","c7":"X"}}'), [{ title: 'a', count: 1 }, { title: 'b', count: 1 }, { title: 'c', count: 1 }], [{ name: 'clip' }, { name: 'no kind' }]);
    assert.deepEqual(r, { shows: [{ name: 'JoJo', aliases: [], members: [0, 2], seasons: {}, franchise: null, tag: '' }], clips: { 0: 'JoJo' }, kinds: { 0: 'clip' }, guess: {}, seasons: {}, unsure: 1 });
    const sn = await askShows(reply('{"shows":[{"name":"JoJo","series":[1,2],"seasons":{"2":{"number":5,"title":"Stone Ocean"},"1":{"number":0},"9":{"number":3}}}]}'), [{ title: 'a', count: 1 }, { title: 'Stone Ocean', count: 1 }], []);
    assert.deepEqual(sn.shows[0].seasons, { 1: { n: 5, title: 'Stone Ocean' } }, 'the AI gives the season number and subtitle; invalid ones are dropped');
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

test('the AI may say what kind of video each one is', async () => {
    const reply = text => ({ ask: async () => text });
    const r = await askShows(reply('{"shows":[],"clips":{"c1":{"show":"JoJo","kind":"OVA"},"c2":{"show":"JoJo","kind":"unsure"}}}'), [], [{ name: 'a' }, { name: 'b' }]);
    assert.deepEqual(r.clips, { 0: 'JoJo' }, 'an unsure video is not guessed to be a clip: it stays ungrouped');
    assert.deepEqual(r.kinds, { 0: 'ova' });
    assert.equal(r.unsure, 1);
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
    let prompt = '';
    await askShows({ ask: async t => { prompt = t; return '{}'; } }, [{ title: 'x', count: 1, folder: 'C:\\Users\\Noah\\Videos' }], [{ name: 'c', folder: '/Users/noah/Movies' }]);
    assert.ok(!/Noah|noah/.test(prompt));
});

test('one franchise over 100+ loose videos is ONE proposal, also when the AI spells it differently per batch', async () => {
    const clips = Array.from({ length: 100 }, (_, i) => ({ path: `/lib/JoJo ${i}.mp4`, name: `JoJo ${i}`, folder: '' }));
    const prompts = [];
    let call = 0;
    const client = { ask: async text => {
        prompts.push(text);
        const n = text.split('\n').filter(l => /^c\d+\./.test(l)).length;
        const name = call++ === 0 ? "JoJo's Bizarre Adventure" : 'JoJos Bizarre Adventure';
        return JSON.stringify({ shows: [], clips: Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i + 1}`, { show: name, kind: 'episode' }])) });
    } };
    const { proposals } = await planOrganize(client, { series: [], clips, tracks: [], sounds: [] }, { scope: 'video' });
    assert.equal(prompts.length, 2, '100 videos go in two batches of 60');
    assert.match(prompts[1], /JoJo's Bizarre Adventure/, 'later batches are told the names already used');
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0].count, 100);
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

test('chunk 29b: guesses are marked, skipped files counted, themes keep their files, MusicBrainz check flags albums', async () => {
    const client = { ask: async t => /sound effect/.test(t)
        ? '{"packs":{},"themes":{"1":"Footsteps","2":"Footsteps","3":"Footsteps"}}'
        : /a track may already carry/.test(t) ? '{"1":{"album":"Real","artist":"A","sure":true},"2":{"album":"Real","artist":"A","sure":true},"3":{"album":"Real","artist":"A","sure":true},"4":{"album":"Made up","artist":"B","sure":false},"5":{"album":"Made up","artist":"B","sure":false},"6":{"album":"Made up","artist":"B","sure":false}}'
            : '{"clips":{"c1":{"show":"S","kind":"clip","sure":false},"c2":{"show":"S","kind":"clip","sure":false},"c3":{"show":"S","kind":"clip","sure":false}}}' };
    const clips = Array.from({ length: 12 }, (_, i) => ({ path: `/v/${i}.mp4`, name: `v${i}` }));
    const input = { series: [], clips, tracks: ['a', 'b', 'c', 'd', 'e', 'f'].map(n => ({ path: `/m/${n}.mp3`, name: n })), sounds: [1, 2, 3].map(n => ({ path: `/s/F${n}.wav`, name: `f${n}` })) };
    const r = await planOrganize(client, input, { batch: 6, maxBatches: 1, checkAlbum: async name => name === 'Real' });
    assert.equal(r.skipped, 6, '12 clips, one batch of 6 asked');
    const show = r.proposals.find(p => p.type === 'show');
    assert.equal(show.low, true, 'all guessed -> low');
    const [real, fake] = ['Real', 'Made up'].map(n => r.proposals.find(p => p.name === n));
    assert.deepEqual([real.checked, real.low, fake.checked, fake.low], [true, false, false, true]);
    assert.deepEqual(r.themeFiles, { Footsteps: ['/s/f1.wav', '/s/f2.wav', '/s/f3.wav'] });
});

test('"Move to..." renames only answers that exist and keeps the artist', () => {
    const over = { shows: { k1: 'A' }, clips: { '/a': 'A' }, kinds: { '/a': 'ova' }, albums: { '/t': { album: 'A', artist: 'X' } }, packs: {} };
    const out = moveInOverrides(over, { showKeys: ['k1', 'zz'], paths: ['/a', '/t', '/nope'] }, 'B');
    assert.deepEqual(out.shows, { k1: 'B' });
    assert.deepEqual(out.clips, { '/a': 'B' });
    assert.deepEqual(out.kinds, { '/a': 'ova' });
    assert.deepEqual(out.albums, { '/t': { album: 'B', artist: 'X' } });
});

test('Organize sends identical entries once and, on a repeat run, only files it has not asked about', async () => {
    const { planOrganize } = require('../plugin/core/organize');
    const asks = [];
    const client = { ask: async text => { asks.push(text); return '{"clips":{"c1":{"show":"JoJo","kind":"clip","sure":true},"c2":{"show":"JoJo","kind":"clip","sure":true}}}'; } };
    const clip = (name, p) => ({ path: p, name, folder: 'Clips' });
    const input = { series: [], tracks: [], sounds: [], clips: [clip('JoJo op', 'C:/a/1.mp4'), clip('JoJo op', 'C:/b/2.mp4'), clip('Other', 'C:/c/3.mp4')] };
    const r = await planOrganize(client, input, { scope: 'video' });
    assert.equal((asks[0].match(/"JoJo op"/g) || []).length, 1, 'the same name is sent once');
    assert.equal(r.proposals[0].clips.length, 3, 'every file gets the answer');
    assert.deepEqual(r.asked.sort(), ['c:/a/1.mp4', 'c:/b/2.mp4', 'c:/c/3.mp4']);
    asks.length = 0;
    await planOrganize(client, input, { scope: 'video', asked: new Set(r.asked) });
    assert.equal(asks.length, 0, 'nothing new: no question');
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

test('own instructions replace the default rules; a video the AI left out joins its franchise by name; the plan lists a tree per type', async () => {
    const prompts = [];
    const client = { ask: async t => { prompts.push(t); return '{"clips":{"c1":{"show":"JoJo\'s Bizarre Adventure","kind":"episode"},"c2":{"show":"JoJo\'s Bizarre Adventure","kind":"episode"},"c3":{"show":"JoJo\'s Bizarre Adventure","kind":"clip"}}}'; } };
    const names = ['JoJo ep 1', 'JoJo ep 2', 'JoJo clip', "JoJo's Bizarre Adventure Part 6 - 21 (episode)", 'Other thing'];
    const clips = names.map((n, i) => ({ path: `/v/${i}.mp4`, name: n, folder: '' }));
    const { proposals } = await planOrganize(client, { series: [], clips, tracks: [], sounds: [] }, { scope: 'video', rules: { videos: 'MY RULE' } });
    assert.match(prompts[0], /^MY RULE/);
    assert.ok(!/video editor/.test(prompts[0]));
    const jojo = proposals.find(p => /JoJo/.test(p.name));
    assert.ok(jojo.clips.some(c => c.path === '/v/3.mp4' && c.kind === 'episode'), 'left out but named after the franchise: joined by name');
    assert.ok(!jojo.clips.some(c => c.path === '/v/4.mp4'), 'unrelated video stays out');
    assert.deepEqual(jojo.tree.map(s => s.label).sort(), ['Clips', 'Episodes']);
});

test('abbreviated folders join the franchise by alias; numbered files are episodes, not clips', async () => {
    const reply = '{"shows":[{"name":"JoJo\'s Bizarre Adventure","aliases":["JJBA","JoJo"],"series":[1]}],"clips":{"c1":{"show":"JoJo\'s Bizarre Adventure","kind":"clip"}}}';
    const client = { ask: async () => reply };
    const series = [
        { title: "JoJo's Bizarre Adventure S1", count: 5, keys: ['k1'], folder: '/a' },
        { title: 'JJBA Stone Ocean', count: 12, keys: ['k2'], folder: '/b' },
        { title: 'JoJo Part 6', count: 12, keys: ['k3'], folder: '/c' },
        { title: 'Unrelated Show', count: 9, keys: ['k4'], folder: '/d' },
    ];
    const clips = [
        { path: '/v/0.mp4', name: 'JoJo - 07', folder: '' },
        { path: '/v/1.mp4', name: 'JJBA Opening 1', folder: '' },
        { path: '/v/2.mp4', name: 'JJBA random file', folder: '' },
    ];
    const { proposals } = await planOrganize(client, { series, clips, tracks: [], sounds: [] }, { scope: 'video' });
    const p = proposals.find(x => /JoJo/.test(x.name));
    assert.deepEqual([...p.shows].sort(), ['k1', 'k2', 'k3'], 'JJBA / JoJo folders found by alias');
    assert.equal(p.clips.find(c => c.path === '/v/0.mp4').kind, 'episode', 'AI said clip, name says episode');
    assert.equal(p.clips.find(c => c.path === '/v/1.mp4').kind, 'clip', 'an opening is a clip');
    assert.ok(!p.clips.some(c => c.path === '/v/2.mp4'), 'no clear kind: left out, not guessed to be a clip');
});

test('a folder of episodes, a sound pack and an album are ONE line each; a "mixed" folder is asked file by file', async () => {
    const { stemOf } = require('../plugin/core/organize');
    assert.equal(stemOf('[SubsPlease] Jujutsu Kaisen - 05 (1080p) [ABCD].mkv'), 'jujutsu kaisen');
    assert.equal(stemOf('Jujutsu Kaisen S01E12 1080p WEB x264'), 'jujutsu kaisen');
    const prompts = [];
    const lines = t => t.split('\n').filter(l => /^c?\d+\. /.test(l));
    const client = { ask: async t => {
        prompts.push(t);
        if (/sound effect/.test(t)) return '{"packs":{"1":"Sci-fi UI Kit"}}';
        if (/a track may already carry/.test(t)) return '{"1":{"album":"Persona 5 OST","artist":"Shoji Meguro"}}';
        const clips = {};
        const mixed = [];
        lines(t).forEach(l => {
            const k = l.split('.')[0];
            if (/24 files/.test(l)) clips[k] = { show: 'Jujutsu Kaisen', kind: 'episode' };
            else if (/files like/.test(l)) mixed.push(k);
            else if (/"YT [13]"/.test(l)) clips[k] = { show: 'Jujutsu Kaisen', kind: 'clip' };
        });
        return JSON.stringify({ shows: [], clips, mixed });
    } };
    const input = {
        series: [], albums: [],
        clips: [
            ...Array.from({ length: 24 }, (_, i) => ({ path: `/v/JJK/[Subs] Jujutsu Kaisen - ${i + 1} (1080p).mkv`, name: `[Subs] Jujutsu Kaisen - ${i + 1} (1080p)`, folder: 'JJK' })),
            ...[1, 2, 3].map(n => ({ path: `/v/Down/${n}.mp4`, name: `YT ${n}`, folder: 'Down' })),
        ],
        tracks: Array.from({ length: 12 }, (_, i) => ({ path: `/m/P5/${i}.mp3`, name: `Track ${i}`, title: `Song ${i}`, artist: 'Shoji Meguro', folder: 'P5' })),
        sounds: Array.from({ length: 40 }, (_, i) => ({ path: `/s/UI/beep_${i}.wav`, name: `beep_${i}`, folder: 'UI' })),
    };
    const r = await planOrganize(client, input, {});
    assert.ok((prompts.join('\n').match(/Jujutsu Kaisen - /g) || []).length <= 5, 'the 24 episodes go as one line with a few samples');
    assert.equal(r.proposals.find(p => p.type === 'album').count, 12, 'one answer covers the 12 tracks of the folder');
    assert.equal(r.proposals.find(p => p.type === 'pack').count, 40);
    const show = r.proposals.find(p => p.type === 'show');
    assert.equal(show.clips.filter(c => c.kind === 'episode').length, 24);
    assert.deepEqual(show.clips.filter(c => c.kind === 'clip').map(c => c.path).sort(), ['/v/down/1.mp4', '/v/down/3.mp4'], 'the mixed folder, asked file by file');
    assert.equal(prompts.length, 4, 'videos, second video round, music, sounds');
    assert.equal(r.asked.length, 24 + 3 + 12 + 40);
});

test('episode folders the AI files as "series" or skips still join the show its Extras went to; an old Ungroup does not hide them', async () => {
    const ep = (s, n) => ({ path: `/v/Grp Show S${s}/[Grp] Show - S0${s}E${n}.mkv`, name: `[Grp] Show - S0${s}E${n}`, folder: `[Grp] Show S${s}` });
    const input = {
        series: [], albums: [], tracks: [], sounds: [],
        clips: [
            ...Array.from({ length: 12 }, (_, i) => ep(1, i + 1)),
            ...Array.from({ length: 12 }, (_, i) => ep(2, i + 1)),
            ...[1, 2].map(n => ({ path: `/v/Grp Show S2/Extras/[Grp] Show - S02 NCOP ${n}.mkv`, name: `[Grp] Show - S02 NCOP ${n}`, folder: '[Grp] Show S2/Extras' })),
            { path: '/v/Dump/Show Season 9 Episode 1.mp4', name: 'Show Season 9 Episode 1', folder: 'Dump' },
            { path: '/v/Dump/Other edit.mp4', name: 'Other edit', folder: 'Dump' },
        ],
    };
    // The AI files the S1 folder line under "series" and leaves the S2 folder line out; it answers the extras and the dump folder.
    const client = { ask: async t => {
        const k = re => (t.split('\n').find(l => re.test(l)) || '').split('.')[0];
        return JSON.stringify({
            shows: [{ name: 'Great Show', series: [k(/S01E/)] }],
            clips: { [k(/NCOP/)]: { show: 'Great Show', kind: 'clip' }, [k(/Other edit/)]: { show: 'Other Thing', kind: 'clip' } },
        });
    } };
    const r = await planOrganize(client, input, { scope: 'video' });
    const show = r.proposals.find(p => p.name === 'Great Show');
    const kinds = Object.fromEntries(show.clips.map(c => [c.path, c.kind]));
    assert.equal(kinds['/v/grp show s1/[grp] show - s01e5.mkv'], 'episode', 'a folder line listed under "series" is read as episodes');
    assert.equal(kinds['/v/grp show s2/[grp] show - s02e5.mkv'], 'episode', 'the skipped folder above the show\'s Extras joins it');
    assert.equal(show.clips.length, 26);
    assert.ok(!kinds['/v/dump/show season 9 episode 1.mp4'], 'a folder with videos of several shows is no evidence');
    // Files ungrouped earlier and now placed by Organize show in the group again.
    const files = [1, 2, 3].map(n => vid(`Dump/[Grp] Show - S01E${n}.mkv`));
    const over = applyProposal({ shows: {}, clips: {}, kinds: {}, albums: {}, packs: {}, single: Object.fromEntries(files.map(f => [f.path.toLowerCase(), true])) },
        { shows: [], clips: files.map(f => ({ path: f.path.toLowerCase(), kind: 'episode' })), tracks: [], sounds: [] }, 'Great Show');
    assert.deepEqual(over.single, {}, 'placing a file again ends its Ungroup');
    const old = { clips: over.clips, kinds: over.kinds, single: Object.fromEntries(files.map(f => [f.path.toLowerCase(), true])) };
    assert.equal(groupFiles(files, auto, null, old).member.size, 3, 'settings saved before this fix: the later answer wins');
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

test('askShows reads the per-line season; the review tree lists seasons, not one "Episodes" row', async () => {
    const clips = [{ name: 'Show - 01', folder: 'Dump', same: [{ name: 'Show - 01', folder: 'Dump' }] }];
    const client = { ask: async () => '{"shows":[],"clips":{"c1":{"show":"Show","kind":"episode","season":3,"seasonTitle":"Third"}}}' };
    const r = await askShows(client, [], clips);
    assert.deepEqual(r.seasons, { 0: { n: 3, title: 'Third' } });
    const input = { series: [], albums: [], tracks: [], sounds: [], clips: [1, 2, 3].map(n => ({ path: path.join(top, `Dump/Show - 0${n}.mkv`), name: `Show - 0${n}`, folder: 'Dump', top })) };
    const ai = { ask: async () => '{"shows":[],"clips":{"c1":{"show":"Show","kind":"episode","season":3,"seasonTitle":"Third"}}}' };
    const plan = await planOrganize(ai, input, { scope: 'video' });
    assert.deepEqual(plan.proposals[0].tree.map(t => `${t.label}|${t.count}`), ['Season 3: Third|3']);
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
test('chunk 43: catch-all names ("Misc", "Unsorted videos", "No franchise") are no answer; "The Others" is a real title', async () => {
    const { isCatchAll } = require('../plugin/core/organize');
    const reply = text => ({ ask: async () => text });
    for (const n of ['Misc', 'Unsorted videos', 'No franchise', 'Other', 'unknown tracks']) assert.ok(isCatchAll(n), n);
    for (const n of ['The Others', 'Other World', 'Random Encounters OST']) assert.ok(!isCatchAll(n), n);
    const clips = ['a', 'b', 'c'].map(n => ({ name: `vid ${n}`, folder: 'x' }));
    const r = await askShows(reply('{"clips":{"c1":{"show":"Misc","kind":"clip"},"c2":{"show":"Unsorted videos","kind":"episode"},"c3":{"show":"The Others","kind":"movie"}}}'), [], clips);
    assert.deepEqual(r.clips, { 2: 'The Others' });
    assert.equal(r.unsure, 2, 'files under a catch-all count as unsure');
    const packs = await askPacks(reply('{"packs":{"1":"Misc","2":"Misc","3":"Misc"}}'), [{ name: 'a' }, { name: 'b' }, { name: 'c' }]);
    assert.deepEqual({ ...packs }, {});
    const albums = await askAlbums(reply('{"1":{"album":"No album"}}'), [{ name: 'x' }]);
    assert.deepEqual(albums, {});
});

test('chunk 43: files asked before are counted as alreadyAsked; reask brings them back', async () => {
    const client = { ask: async () => '{"clips":{"c1":{"show":"Naruto","kind":"episode"}}}' };
    const input = { series: [], tracks: [], sounds: [], clips: [1, 2, 3].map(i => ({ path: `C:/n/Naruto - 0${i}.mkv`, name: `Naruto - 0${i}`, folder: 'n' })) };
    const asked = new Set(input.clips.map(c => c.path.toLowerCase()));
    const none = await planOrganize(client, input, { scope: 'video', asked });
    assert.equal(none.alreadyAsked, 3);
    assert.equal(none.proposals.length, 0);
    const again = await planOrganize(client, input, { scope: 'video', asked, reask: new Set(asked) });
    assert.equal(again.alreadyAsked, 0);
    assert.equal(again.proposals.length, 1);
});

test('chunk 43: a clip joined by the name keeps its name and says why', async () => {
    const client = { ask: async () => '{"shows":[{"name":"Naruto","series":[1,2]}]}' };
    const input = {
        series: [{ title: 'Naruto', count: 5, keys: ['k1'], folder: 'a' }, { title: 'Naruto Shippuden', count: 5, keys: ['k2'], folder: 'b' }],
        tracks: [], sounds: [],
        clips: [{ path: 'C:/x/Naruto OVA 1.mkv', name: 'Naruto OVA 1', folder: 'x', top: 'C:/x' }],
    };
    const r = await planOrganize(client, input, { scope: 'video' });
    const p = r.proposals[0];
    const c = p.clips.find(x => x.path === 'c:/x/naruto ova 1.mkv');
    assert.equal(c.name, 'Naruto OVA 1');
    assert.equal(c.by, 'name');
    assert.equal(p.why.name, 1);
    assert.equal(p.why.ai, 2);
    assert.equal(p.why.kinds.ova, 1);
    assert.ok(p.tree.some(t => t.label === 'OVAs and specials' && t.items.includes('Naruto OVA 1')));
});

test('chunk 43: refinePlan renames, merges, moves, splits and drops; bad ops are skipped with a reason', () => {
    const { refinePlan, finish } = require('../plugin/core/organize');
    const empty = () => ({ series: [], clips: [], tracks: [], sounds: [], soundNames: {}, albumList: [], shows: [], seasons: [], paths: [] });
    const show = (id, name, clipNames) => finish({ ...empty(), id, type: 'show', name, clips: clipNames.map(n => ({ path: `c:/${id}/${n}.mkv`, name: n, kind: /ova/i.test(n) ? 'ova' : 'episode', by: 'ai' })) });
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

test('organize: the AI sets franchise and tag; a 1-album soundtrack of a known video franchise is kept; hand entries stay', async () => {
    const client = { ask: async t => /Albums:/.test(t)
        ? JSON.stringify({ franchises: [{ name: 'JoJo', tag: 'JOJO', albums: [1] }] })
        : JSON.stringify({ shows: [{ name: 'JoJo', franchise: true, tag: 'JOJO', series: [1] }] }) };
    const mk = (title, n) => ({ title, artist: 'X', paths: [`/m/${n}-a.mp3`, `/m/${n}-b.mp3`] });
    const input = { series: [{ title: 'JoJo', count: 5, keys: ['/v/jojo|jojo'], folder: '/v/jojo' }, { title: 'Trigun', count: 3, keys: ['/v/t|trigun'], folder: '/v/t' }], clips: [], tracks: [], sounds: [], albums: [mk('Stone Ocean OST', 1)] };
    const { proposals } = await planOrganize(client, input, { scope: 'all' });
    const show = proposals.find(p => p.type === 'show');
    const fr = proposals.find(p => p.type === 'franchise');
    assert.ok(show, 'the show is proposed');
    assert.equal(show.franchise, true);
    assert.equal(show.tag, 'JOJO');
    assert.ok(fr && fr.linked, 'one linked album is enough');
    const over = applyProposal({ shows: {}, clips: {}, kinds: {}, albums: {}, packs: {} }, show);
    assert.deepEqual(over.groupMeta.jojo, { name: 'JoJo', type: 'franchise', tag: 'JOJO' });
    const mine = { shows: {}, clips: {}, kinds: {}, albums: {}, packs: {}, groupMeta: { jojo: { name: 'JoJo', type: 'group', mine: true } } };
    applyProposal(mine, show);
    assert.equal(mine.groupMeta.jojo.type, 'group', 'a hand answer is never overwritten');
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

test('chunk 51: tagged albums are regrouped and filed in an existing franchise; validation; left; loose tagged tracks', async () => {
    const { askAlbumSet } = require('../plugin/core/organize');
    const mk = (title, n, extra = {}) => ({ title, artist: 'X', top: '/m', folder: `f${n}`, franchise: '', paths: [`/m/${n}-a.mp3`, `/m/${n}-b.mp3`, `/m/${n}-c.mp3`],
        samples: ['a', 'b'], tracks: ['a', 'b', 'c'].map(k => ({ path: `/m/${n}-${k}.mp3`, name: k, title: k, artist: 'X' })), ...extra });
    const asks = [];
    const answer = { albums: { 2: { same: 3, disc: 1 }, 1: { title: 'Cover', artist: 'X' }, 4: 'mixed' }, franchises: [{ name: 'Persona', albums: [2, 3, 5, 6] }] };
    const client = { ask: async t => { asks.push(t); return /a track may already carry/.test(t) ? '{"1":{"album":"Split A","artist":"X"}}' : JSON.stringify(answer); } };
    // sorted by title: Cover(1) Disc A(2) Disc B(3) Mix(4) Old(5, already in Persona) Zed(6, set by you)
    const albums = [mk('Disc A', 1), mk('Disc B', 2), mk('Cover', 3), mk('Mix', 4), mk('Old', 5, { franchise: 'Persona' }), mk('Zed', 6, { mine: true })];
    const input = { series: [], clips: [], sounds: [], tracks: [], albums, franchises: ['Persona'] };
    const r = await planOrganize(client, input, { scope: 'music', asked: new Set(['/m/1-a.mp3']) });
    const regroup = r.proposals.find(p => p.type === 'album' && p.name === 'Disc B');
    assert.ok(regroup && regroup.regroup && regroup.count === 6, 'the two disc albums become one');
    assert.deepEqual(r.proposals.find(p => p.type === 'franchise').albums, 3, 'existing franchise: only new albums listed (not Old)');
    assert.ok(r.proposals.find(p => p.type === 'franchise').existing);
    assert.ok(!r.proposals.some(p => p.name === 'Cover'), 'an echo rename is dropped');
    assert.ok(r.proposals.some(p => p.name === 'Split A'), 'a mixed album goes track by track');
    assert.equal(r.left.albumsChecked, 6);
    assert.equal(r.left.albumsMine, 1);
    assert.equal(r.left.albumsKept, 2); // Cover (echo) stays; Old is only a member
    // Validation: cross-top same dropped, chain resolved, catch-all dropped.
    const a = [{ ...mk('A', 1), top: '/x' }, mk('B', 2), mk('C', 3), mk('D', 4)];
    const c2 = { ask: async () => JSON.stringify({ albums: { 1: { same: 2 }, 2: { same: 3 }, 3: { same: 4 }, 4: { title: 'Misc' } } }) };
    const s = await askAlbumSet(c2, a);
    assert.deepEqual(s.regroups.map(g => g.members), [[1, 2, 3]], 'A->B is dropped (other top folder), B->C->D chain merges');
    // Loose tagged track is sent with its tag.
    const t = [];
    await planOrganize({ ask: async x => { t.push(x); return '{}'; } }, { series: [], clips: [], sounds: [], albums: [], tracks: [{ path: '/m/x.mp3', name: 'x', title: 'X', folder: 'f', hasAlbum: true, album: 'Tagged' }] }, { scope: 'music' });
    assert.ok(t.some(x => /\[album tag: Tagged\]/.test(x)));
    // A re-run with everything asked before still asks about the albums.
    asks.length = 0;
    await planOrganize(client, input, { scope: 'music', asked: new Set(albums.flatMap(x => x.paths)) });
    assert.ok(asks.some(x => /Albums:/.test(x)));
    // Applying the regroup makes one album of the two folder albums.
    const over = applyProposal({ shows: {}, clips: {}, kinds: {}, albums: {}, packs: {} }, regroup);
    const files = albums.slice(0, 2).flatMap((al, i) => ['a', 'b', 'c'].map(k => ({ ...aud(`f${i + 1}/${k}.mp3`), path: al.paths[['a', 'b', 'c'].indexOf(k)] })));
    const g = groupFiles(files.map(f => ({ ...f, top: '/m' })), () => 'music', null, over).groups.filter(x => x.type === 'album');
    assert.equal(g.length, 1);
});

test('chunk 52: franchise sections are validated, shown in the review tree, and written without overwriting hand answers', async () => {
    const { askAlbumSet } = require('../plugin/core/organize');
    const mk = (title, n, extra = {}) => ({ title, artist: 'X', top: '/m', folder: `f${n}`, franchise: '', paths: [`/m/${n}-a.mp3`, `/m/${n}-b.mp3`],
        samples: ['a'], tracks: ['a', 'b'].map(k => ({ path: `/m/${n}-${k}.mp3`, name: k, title: k, artist: 'X' })), ...extra });
    const albums = [mk('A1', 1), mk('A2', 2), mk('A3', 3), mk('A4', 4), mk('A5', 5, { franchise: 'JoJo', section: 'Show' }), mk('A6', 6)];
    const ask = f => ({ ask: async () => JSON.stringify({ franchises: [f] }) });
    const franchise = { name: 'JoJo', albums: [1, 2, 3, 4], sections: [
        { name: 'Show', albums: [1, 2, 99] }, { name: 'Misc', albums: [3] }, { name: 'Games', albums: [3, 4, 6] }, { name: 'show', albums: [4] }, { name: 'Empty', albums: [] }] };
    const f = (await askAlbumSet(ask(franchise), albums)).franchises[0];
    assert.deepEqual(f.sections, ['Show', 'Games'], 'catch-all, duplicate name and empty section dropped');
    assert.deepEqual(f.sectionOf, { 0: 'Show', 1: 'Show', 2: 'Games', 3: 'Games', 5: 'Games' }, 'out-of-range ignored, first section wins, a section-only album joins');
    assert.deepEqual(f.members.sort(), [0, 1, 2, 3, 5]);
    const one = await askAlbumSet(ask({ name: 'JoJo', albums: [1, 2], sections: [{ name: 'Show', albums: [1, 2] }] }), albums);
    assert.deepEqual(one.franchises[0].sections, [], 'a single section is no section');
    const same = await askAlbumSet(ask({ name: 'JoJo', albums: [1], sections: [{ name: 'Show', albums: [1, 5] }, { name: 'Games', albums: [2] }] }), albums);
    assert.deepEqual(same.franchises[0].members.sort(), [0, 1], 'A5 is already in Show: unchanged');
    const mv = await askAlbumSet(ask({ name: 'JoJo', albums: [1], sections: [{ name: 'Show', albums: [1] }, { name: 'Games', albums: [5] }] }), albums);
    assert.ok(mv.franchises[0].members.includes(4), 'A5 moves to Games: kept in the proposal');
    const input = { series: [], clips: [], sounds: [], tracks: [], albums, franchises: [] };
    const r = await planOrganize(ask(franchise), input, { scope: 'music' });
    const p = r.proposals.find(x => x.type === 'franchise');
    assert.deepEqual(Object.keys(p.lines), ['Show', 'Games'], 'the review tree rows are the sections');
    assert.deepEqual(p.tree.map(t => t.label), ['Show', 'Games']);
    const over = { shows: {}, clips: {}, kinds: {}, albums: {}, packs: {}, mine: { '/m/1-a.mp3': true }, sections: { '/m/1-a.mp3': 'Mine' } };
    applyProposal(over, p);
    assert.equal(over.sections['/m/1-a.mp3'], 'Mine', 'a hand section is never overwritten');
    assert.equal(over.sections['/m/2-a.mp3'], 'Show');
    assert.equal(over.sections['/m/3-b.mp3'], 'Games');
    assert.deepEqual(over.groupMeta.jojo.sections, ['Show', 'Games']);
});
