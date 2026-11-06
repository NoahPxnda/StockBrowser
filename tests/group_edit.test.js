const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const folders = require('../plugin/core/sources/folders');
const edit = require('../plugin/core/groupedit');
const { planOrganize, applyProposal } = require('../plugin/core/organize');
const { tempSettings, tempDir } = require('./helpers');

function make(root, rels) {
    for (const rel of rels) {
        const f = path.join(root, rel);
        fs.mkdirSync(path.dirname(f), { recursive: true });
        fs.writeFileSync(f, 'x');
    }
}
const search = (settings, kind) => folders.search({ query: '', kind, page: 1, perPage: 100, groups: true }, { settings });
const titles = r => r.items.map(i => i.title).sort();
// Applies a hand edit the way main.js does and searches again.
const change = (settings, fn) => settings.update({ groupOverrides: fn(settings.get('groupOverrides') || {}) });

function videoLib() {
    const root = tempDir();
    const lib = path.join(root, 'Video');
    make(lib, [
        ...[1, 2, 3].map(n => `Bebop/Season 1/Bebop S01E0${n}.mkv`),
        ...[1, 2].map(n => `Bebop/Season 2/Bebop S02E0${n}.mkv`),
        ...[1, 2, 3].map(n => `Trigun/Season 1/Trigun S01E0${n}.mkv`),
    ]);
    return { lib, settings: tempSettings({ localFolders: [lib], folderTypes: { [lib]: 'video' } }) };
}

test('rename and merge: your name wins over the folder, and the same name is one group', async () => {
    const { settings } = videoLib();
    let r = await search(settings, 'video');
    assert.deepEqual(titles(r), ['Bebop', 'Trigun']);
    const bebop = r.items.find(i => i.title === 'Bebop');
    change(settings, o => edit.rename(o, folders.editTargets(bebop.key), 'Cowboy Bebop'));
    r = await search(settings, 'video');
    assert.deepEqual(titles(r), ['Cowboy Bebop', 'Trigun'], 'renamed from its own card');
    const trigun = r.items.find(i => i.title === 'Trigun');
    change(settings, o => edit.rename(o, folders.editTargets(trigun.key), 'Cowboy Bebop'));
    r = await search(settings, 'video');
    assert.deepEqual(titles(r), ['Cowboy Bebop'], 'merged into the other group');
    assert.equal(r.items[0].playlist.count, 2, 'both Season 1s are one season (same number), plus Season 2');
    assert.equal(r.items[0].group.mine, true);
    assert.equal(r.items[0].group.ai, false, 'hand edits are not "Grouped by AI"');
});

test('ungroup: a folder-made series becomes single files, other groups stay', async () => {
    const { settings } = videoLib();
    let r = await search(settings, 'video');
    const trigun = r.items.find(i => i.title === 'Trigun');
    change(settings, o => edit.ungroup(o, folders.editTargets(trigun.key)));
    r = await search(settings, 'video');
    assert.deepEqual(titles(r).filter(t => t === 'Bebop'), ['Bebop']);
    assert.equal(r.items.filter(i => i.playlist).length, 1, 'only Bebop is still a group');
    assert.equal(r.items.filter(i => /Trigun/.test(i.title)).length, 3, 'the three Trigun videos show as single files');
});

test('move and make: a video goes to another franchise and can be a clip, an OVA or an episode', async () => {
    const { settings } = videoLib();
    let r = await search(settings, 'video');
    const bebop = r.items.find(i => i.title === 'Bebop');
    const open = await folders.openGroup(bebop.key, { settings });
    const season2 = open.items.find(i => /Season 2/.test(i.title));
    // Season 2's videos move to Trigun as OVAs.
    change(settings, o => edit.placeVideos(o, (t => t.paths.map(p => ({ path: p })))(folders.editTargets(season2.key, { whole: false })), 'Trigun', 'ova'));
    r = await search(settings, 'video');
    const trigun = await folders.openGroup(r.items.find(i => i.title === 'Trigun').key, { settings });
    assert.deepEqual(trigun.items.map(i => i.section), ['Episodes', 'OVA & Movies']);
    assert.equal((await folders.openGroup(r.items.find(i => i.title === 'Bebop').key, { settings })).items.length, 1, 'Bebop keeps Season 1');
    // One of Trigun's episodes becomes a clip: it moves to the Clips sub-group of the same show.
    const ep = await folders.openGroup(trigun.items[0].key, { settings });
    const file = folders.fileTargets([ep.items[0].key]);
    assert.equal(file[0].show, 'Trigun');
    change(settings, o => edit.setKind(o, file, 'clip'));
    r = await search(settings, 'video');
    const after = await folders.openGroup(r.items.find(i => i.title === 'Trigun').key, { settings });
    assert.deepEqual(after.items.map(i => i.section), ['Episodes', 'OVA & Movies', 'Clips']);
    assert.throws(() => edit.setKind({}, [{ path: '/x.mkv', show: '' }], 'clip'), /franchise first/);
});

function musicLib(names) {
    const root = tempDir();
    const lib = path.join(root, 'Music');
    make(lib, names.flatMap(n => [`${n}/01.mp3`, `${n}/02.mp3`]));
    return { lib, settings: tempSettings({ localFolders: [lib], folderTypes: { [lib]: 'music' } }) };
}
const JOJO = ["JoJo's Bizarre Adventure Part 1 OST", "JoJo's Bizarre Adventure Part 2 OST", "JoJo's Bizarre Adventure Stone Ocean OST"];

test('music franchise: three albums with the same start make one card with the albums inside', async () => {
    const { settings } = musicLib([...JOJO, 'Some Other Album']);
    const r = await search(settings, 'audio');
    assert.deepEqual(titles(r), ["JoJo's Bizarre Adventure", 'Some Other Album']);
    const card = r.items.find(i => i.playlist.folder === 'franchise');
    assert.equal(card.playlist.count, 3);
    assert.equal(card.playlist.unit, 'album');
    const open = await folders.openGroup(card.key, { settings });
    assert.deepEqual(open.items.map(i => i.title), JOJO);
    assert.ok(open.items.every(i => i.group.type === 'album'), 'each album opens like a normal album');
    assert.equal((await folders.openGroup(open.items[0].key, { settings })).items.length, 2);
    assert.equal(card.group.firstAlbumId, open.items[0].group.id, 'the franchise cover is the first album cover');
});

test('music franchise: under three albums gets no folder, unless you named it', async () => {
    const { settings } = musicLib(JOJO.slice(0, 2));
    assert.equal((await search(settings, 'audio')).items.filter(i => i.playlist.folder === 'franchise').length, 0);
    const r = await search(settings, 'audio');
    const a = r.items.find(i => i.title === JOJO[0]);
    const b = r.items.find(i => i.title === JOJO[1]);
    for (const x of [a, b]) change(settings, o => edit.setFranchise(o, folders.editTargets(x.key).paths, 'JoJo'));
    const after = await search(settings, 'audio');
    assert.deepEqual(titles(after), ['JoJo']);
    // Taking an album out keeps it out of the automatic franchise as well.
    const jojo = after.items[0];
    change(settings, o => edit.ungroup(o, folders.editTargets(jojo.key)));
    const apart = await search(settings, 'audio');
    assert.deepEqual(titles(apart), JOJO.slice(0, 2).sort());
});

test('music franchise: things that only share "The Best of" are not a franchise', async () => {
    const { settings } = musicLib(['The Best of Queen', 'The Best of ABBA', 'The Best of Bach']);
    assert.equal((await search(settings, 'audio')).items.filter(i => i.playlist.folder === 'franchise').length, 0);
});

test('rename an album from its own card (folder album), and ungroup it', async () => {
    const { settings } = musicLib(['Old Name']);
    let r = await search(settings, 'audio');
    const a = r.items[0];
    change(settings, o => edit.rename(o, folders.editTargets(a.key), 'New Name'));
    r = await search(settings, 'audio');
    assert.deepEqual(titles(r), ['New Name']);
    change(settings, o => edit.ungroup(o, folders.editTargets(r.items[0].key)));
    r = await search(settings, 'audio');
    assert.equal(r.items.filter(i => i.playlist).length, 0);
    assert.equal(r.items.length, 2, 'the two tracks are single files');
});

test('the AI can propose music franchises (titles only); a lone album is not a franchise', async () => {
    const asked = [];
    const client = { ask: async t => { asked.push(t); return JSON.stringify({ franchises: [{ name: 'Persona', lines: [1, 2, 3] }, { name: 'Pair', lines: [4, 5] }, { name: 'Solo', lines: [6] }] }); } };
    const mk = (title, n) => ({ title, artist: 'Meguro', paths: [`/m/${n}-a.mp3`, `/m/${n}-b.mp3`] });
    const input = { series: [], clips: [], tracks: [], sounds: [], albums: [mk('P3', 1), mk('P4', 2), mk('P5', 3), mk('X', 4), mk('Y', 5), mk('Z', 6)] };
    const { proposals } = await planOrganize(client, input, { scope: 'music' });
    assert.deepEqual(proposals.map(p => p.name).sort(), ['Pair', 'Persona']);
    const persona = proposals.find(p => p.name === 'Persona');
    assert.equal(persona.type, 'franchise');
    assert.equal(persona.count, 3);
    assert.ok(!/\/m\//.test(asked[0]), 'no file paths are sent, only titles');
    const over = applyProposal({ shows: {}, clips: {}, kinds: {}, albums: {}, packs: {} }, persona, 'Persona Series');
    assert.equal(Object.keys(over.franchise).length, 6);
    assert.equal(over.franchise['/m/1-a.mp3'], 'Persona Series');
});

// ---- Franchise groups vs regular groups (chunk 45)
function mixedLib() {
    const root = tempDir();
    const video = path.join(root, 'Video'), music = path.join(root, 'Music');
    make(video, [
        ...[1, 2, 3].map(n => `JoJos Bizarre Adventure/Season 1/JoJos Bizarre Adventure S01E0${n}.mkv`),
        ...[1, 2, 3].map(n => `Trigun/Season 1/Trigun S01E0${n}.mkv`),
    ]);
    make(music, ['Stone OST/01 Intro.mp3', 'Stone OST/02 Theme.mp3', 'Stone OST/03 End.mp3', 'Loose/Single Song.mp3']);
    const settings = tempSettings({ localFolders: [video, music], folderTypes: { [video]: 'video', [music]: 'music' } });
    return { settings, video, music };
}
const NAME = 'JoJos Bizarre Adventure';
const cardOf = (r, title) => r.items.find(i => i.title === title);

test('franchise: a series is a Franchise once music is linked to its name, a regular group otherwise', async () => {
    const { settings } = mixedLib();
    let v = await search(settings, 'video');
    assert.equal(cardOf(v, NAME).group.franchise, false);
    const a = await search(settings, 'audio');
    change(settings, o => edit.setFranchise(o, folders.editTargets(cardOf(a, 'Stone OST').key).paths, NAME));
    v = await search(settings, 'video');
    const jojo = cardOf(v, NAME);
    assert.equal(jojo.group.franchise, true);
    assert.equal(jojo.group.tag, NAME);
    assert.equal(jojo.group.music, 3);
    assert.equal(cardOf(v, 'Trigun').group.franchise, false);
    const au = await search(settings, 'audio');
    assert.equal(cardOf(au, 'Stone OST').group.tag, NAME, 'the album wears the franchise tag');
    // the tag filter finds the series and the album, through the tag lookup main.js wires up
    const tagsOf = k => [folders.franchiseTagOf(k)].filter(Boolean);
    const withTag = kind => folders.search({ query: '', kind, page: 1, perPage: 100, groups: true, tag: NAME }, { settings, tagsOf });
    assert.ok(titles(await withTag('video')).includes(NAME));
    assert.ok(titles(await withTag('audio')).includes('Stone OST'));
    assert.equal(folders.franchiseTagCounts().find(t => t.name === NAME).count, 6);
    assert.ok(folders.franchiseNames().includes(NAME));
});

test('franchise: hand type and tag win, and rename moves them', async () => {
    const { settings } = mixedLib();
    const a = await search(settings, 'audio');
    change(settings, o => edit.setFranchise(o, folders.editTargets(cardOf(a, 'Stone OST').key).paths, NAME));
    change(settings, o => edit.setGroupType(o, 'Trigun', 'franchise'));
    change(settings, o => edit.setGroupType(o, NAME, 'group'));
    let v = await search(settings, 'video');
    assert.equal(cardOf(v, 'Trigun').group.franchise, true);
    assert.equal(cardOf(v, NAME).group.franchise, false, 'a hand "regular group" beats the linked music');
    change(settings, o => edit.setGroupType(o, NAME, null));
    change(settings, o => edit.setFranchiseTag(o, NAME, 'JOJO'));
    v = await search(settings, 'video');
    assert.equal(cardOf(v, NAME).group.tag, 'JOJO');
    assert.equal(folders.franchiseTagOf(folders.memberKeys(cardOf(v, NAME).key)[0]), 'JOJO');
    change(settings, o => edit.setFranchiseTag(o, NAME, ''));
    assert.equal(cardOf(await search(settings, 'video'), NAME).group.tag, NAME, 'empty tag falls back to the name');
    change(settings, o => edit.setFranchiseTag(o, 'Trigun', 'TRI'));
    change(settings, o => edit.rename(o, folders.editTargets(cardOf(v, 'Trigun').key), 'Trigun Stampede'));
    const meta = settings.get('groupOverrides').groupMeta;
    assert.ok(meta['trigun stampede'] && !meta.trigun, 'the entry moved with the name');
    assert.equal(meta['trigun stampede'].tag, 'TRI');
    assert.throws(() => edit.setGroupType({}, 'X', 'nope'));
});

test('franchise: a loose song can carry the franchise tag without making a card', async () => {
    const { settings } = mixedLib();
    const a = await search(settings, 'audio');
    const song = (await folders.search({ query: 'single song', kind: 'audio', page: 1, perPage: 10, groups: true }, { settings })).items[0];
    const t = folders.fileTargets([song.key]);
    change(settings, o => edit.setFranchise(o, t.map(f => f.path.toLowerCase()), NAME));
    const r = await search(settings, 'audio');
    assert.equal(folders.franchiseTagOf(song.key), NAME);
    assert.ok(!r.items.some(i => i.playlist && i.playlist.folder === 'franchise'));
});

test('franchise: library filter keeps franchise or regular series cards', () => {
    const { applyFilters } = require('../plugin/core/filters');
    const items = [
        { title: 'F', playlist: { folder: 'series' }, group: { franchise: true } },
        { title: 'G', playlist: { folder: 'series' }, group: { franchise: false } },
        { title: 'S' },
    ];
    const pick = libShow => applyFilters(items, { libShow }).map(i => i.title);
    assert.deepEqual(pick('franchise'), ['F']);
    assert.deepEqual(pick('group'), ['G']);
    assert.deepEqual(pick('shows'), ['F', 'G']);
});

test('chunk 50: disc folders show as dividers, hand edits win, nothing nests', async () => {
    const { dividersOf } = require('../plugin/core/foldergroups');
    assert.deepEqual(dividersOf([{ disc: 1, path: 'a' }, { disc: 1, path: 'b' }]), ['', '']);
    assert.deepEqual(dividersOf([{ disc: 1, path: 'a' }, { disc: 2, path: 'B' }], { b: '' }), ['Disc 1', '']);
    const root = tempDir();
    const lib = path.join(root, 'Music');
    make(lib, ['Album/CD 1/01.mp3', 'Album/CD 1/02.mp3', 'Album/CD 2/01.mp3', 'Album/CD 2/02.mp3']);
    const settings = tempSettings({ localFolders: [lib], folderTypes: { [lib]: 'music' } });
    const r = await search(settings, 'audio');
    assert.equal(r.items.filter(i => i.playlist).length, 1, 'one album card');
    const open = async () => (await folders.openGroup(r.items.find(i => i.playlist).key, { settings })).items;
    let items = await open();
    assert.deepEqual(items.map(i => i.divider || ''), ['Disc 1', '', 'Disc 2', '']);
    change(settings, o => edit.setDivider(edit.setDivider(o, items[1].localFile, 'Bonus'), items[2].localFile, ''));
    items = await open();
    assert.deepEqual(items.map(i => i.divider || ''), ['Disc 1', 'Bonus', '', '']);
    const p = items[0].localFile.toLowerCase();
    let o = edit.rename({ albums: { [p]: { album: 'X', artist: '', disc: 2 } } }, { type: 'album', paths: [p], showKeys: [] }, 'Y');
    assert.equal(o.albums[p].disc, 2, 'rename keeps the disc');
    o = edit.ungroup(edit.setDivider(o, p, 'Z'), { type: 'album', paths: [p], showKeys: [] });
    assert.equal(o.dividers[p], undefined, 'ungroup drops the divider');
    const one = musicLib(['Single']);
    const g = (await search(one.settings, 'audio')).items.find(i => i.playlist);
    assert.ok((await folders.openGroup(g.key, { settings: one.settings })).items.every(i => !i.divider));
});

test('chunk 49: Ask AI edits use the hand-edit functions', async () => {
    const { settings } = videoLib();
    await search(settings, 'video');
    const list = await folders.groupList(settings);
    assert.deepEqual(list.filter(g => g.type === 'series').map(g => g.name).sort(), ['Bebop', 'Trigun']);
    const seasons = list.filter(g => g.type === 'season' && g.show === 'Trigun');
    assert.equal(seasons.length, 1);
    const tgt = id => folders.editTargets(id, { whole: false });
    // merge Trigun into Bebop
    const trigun = list.find(g => g.type === 'series' && g.name === 'Trigun');
    change(settings, o => edit.applyEdit(o, { action: 'merge', name: 'Bebop' }, tgt(trigun.id)));
    assert.deepEqual(titles(await search(settings, 'video')), ['Bebop']);
    assert.throws(() => edit.applyEdit({}, { action: 'ungroup' }, { type: 'season', paths: [], kinds: {} }), /whole show/);
    // join a season under another show (fresh library)
    const fresh = videoLib().settings;
    await search(fresh, 'video');
    const s1 = (await folders.groupList(fresh)).find(g => g.type === 'season' && g.show === 'Trigun');
    change(fresh, o => edit.applyEdit(o, { action: 'join', name: 'Bebop' }, folders.editTargets(s1.id, { whole: false })));
    const r = await search(fresh, 'video');
    assert.deepEqual(titles(r), ['Bebop']);
});

test('chunk 49: an album can join a franchise by name', async () => {
    const { settings } = musicLib(['Album A', 'Album B']);
    await search(settings, 'audio');
    for (const album of (await folders.groupList(settings)).filter(g => g.type === 'album')) {
        change(settings, o => edit.applyEdit(o, { action: 'join', name: 'JoJo' }, folders.editTargets(album.id, { whole: false })));
    }
    const r = await search(settings, 'audio');
    assert.deepEqual(titles(r), ['JoJo']);
});

// ---- Sections inside a music franchise (chunk 52)
function saga() {
    const root = tempDir();
    const music = path.join(root, 'Music');
    make(music, ['A OST', 'B OST', 'C OST', 'D OST'].flatMap(a => ['01 One.mp3', '02 Two.mp3', '03 Three.mp3'].map(t => `${a}/${t}`)));
    const settings = tempSettings({ localFolders: [music], folderTypes: { [music]: 'music' } });
    return { settings };
}
const pathsOf = (a, title) => folders.editTargets(cardOf(a, title).key).paths;
async function opened(settings) {
    const a = await search(settings, 'audio');
    const fr = a.items.find(i => i.playlist && i.playlist.folder === 'franchise');
    return { fr, r: await folders.openGroup(fr.key, { settings }) };
}

test('sections: a franchise opens ordered by section, unsectioned albums last; rename keeps and merge joins; hand tools', async () => {
    const { settings } = saga();
    let a = await search(settings, 'audio');
    const P = Object.fromEntries(['A OST', 'B OST', 'C OST', 'D OST'].map(t => [t, pathsOf(a, t)]));
    change(settings, o => edit.setFranchise(o, Object.values(P).flat(), 'Saga'));
    change(settings, o => edit.setSection(o, [...P['A OST'], ...P['B OST']], 'Saga', 'Show'));
    change(settings, o => edit.setSection(o, P['C OST'], 'Saga', 'Games'));
    let { fr, r } = await opened(settings);
    assert.deepEqual(r.sections, ['Show', 'Games']);
    assert.deepEqual(r.items.map(i => [i.title, i.section]), [['A OST', 'Show'], ['B OST', 'Show'], ['C OST', 'Games'], ['D OST', 'Albums']]);
    // franchise rename keeps the sections
    change(settings, o => edit.rename(o, folders.editTargets(fr.key), 'Saga 2'));
    ({ fr, r } = await opened(settings));
    assert.equal(fr.title, 'Saga 2');
    assert.deepEqual(r.sections, ['Show', 'Games']);
    // merge of two franchise names joins the order lists
    const merged = edit.rename({ groupMeta: { saga: { name: 'Saga', sections: ['Show'] }, other: { name: 'Other', sections: ['Films', 'Show'] } }, franchise: {} },
        { type: 'franchise', title: 'Other', paths: ['/x'], showKeys: [] }, 'Saga');
    assert.deepEqual(merged.groupMeta.saga.sections, ['Show', 'Films']);
    assert.ok(!merged.groupMeta.other);
    // rename section (onto an existing name merges), remove section
    const all = Object.values(P).flat();
    change(settings, o => edit.renameSection(o, 'Saga 2', all, 'Games', 'Show'));
    ({ r } = await opened(settings));
    assert.deepEqual(r.items.map(i => i.section), ['Show', 'Show', 'Show', 'Albums']);
    assert.deepEqual(r.sections, ['Show']);
    change(settings, o => edit.removeSection(o, 'Saga 2', all, 'Show'));
    ({ r } = await opened(settings));
    assert.ok(r.items.every(i => !i.section) && !r.sections.length, 'no sections left: plain franchise');
    // empty name takes an album out of its section; another franchise / ungroup clears it
    change(settings, o => edit.setSection(o, P['A OST'], 'Saga 2', 'Show'));
    change(settings, o => edit.setSection(o, P['A OST'], 'Saga 2', ''));
    assert.ok(!settings.get('groupOverrides').sections[P['A OST'][0]]);
    change(settings, o => edit.setSection(o, P['B OST'], 'Saga 2', 'Show'));
    change(settings, o => edit.setFranchise(o, P['B OST'], 'Elsewhere'));
    assert.ok(!settings.get('groupOverrides').sections[P['B OST'][0]]);
    change(settings, o => edit.setSection(o, P['C OST'], 'Saga 2', 'Show'));
    change(settings, o => edit.ungroup(o, { type: 'franchise', paths: P['C OST'], showKeys: [] }));
    assert.ok(!settings.get('groupOverrides').sections[P['C OST'][0]]);
});
