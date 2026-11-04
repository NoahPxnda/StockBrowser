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

test('the AI can propose music franchises (titles only); fewer than 3 albums is dropped', async () => {
    const asked = [];
    const client = { ask: async t => { asked.push(t); return JSON.stringify({ franchises: [{ name: 'Persona', albums: [1, 2, 3] }, { name: 'Pair', albums: [4, 5] }] }); } };
    const mk = (title, n) => ({ title, artist: 'Meguro', paths: [`/m/${n}-a.mp3`, `/m/${n}-b.mp3`] });
    const input = { series: [], clips: [], tracks: [], sounds: [], albums: [mk('P3', 1), mk('P4', 2), mk('P5', 3), mk('X', 4), mk('Y', 5)] };
    const { proposals } = await planOrganize(client, input, { scope: 'music' });
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0].type, 'franchise');
    assert.equal(proposals[0].count, 3);
    assert.ok(!/\/m\//.test(asked[0]), 'no file paths are sent, only titles');
    const over = applyProposal({ shows: {}, clips: {}, kinds: {}, albums: {}, packs: {} }, proposals[0], 'Persona Series');
    assert.equal(Object.keys(over.franchise).length, 6);
    assert.equal(over.franchise['/m/1-a.mp3'], 'Persona Series');
});
