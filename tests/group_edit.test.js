const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { tempSettings, tempDir } = require('./helpers');

function make(root, rels) {
    for (const rel of rels) {
        const file = path.join(root, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'x');
    }
}
const search = (settings, kind) => folders.search({ query: '', kind, page: 1, perPage: 100, groups: true }, { settings });
const titles = r => r.items.map(i => i.title).sort();
function musicLib(names) {
    const lib = path.join(tempDir(), 'Music');
    make(lib, names.flatMap(n => [`${n}/01.mp3`, `${n}/02.mp3`]));
    return { lib, settings: tempSettings({ localFolders: [lib], folderTypes: { [lib]: 'music' } }) };
}
const JOJO = ["JoJo's Bizarre Adventure Part 1 OST", "JoJo's Bizarre Adventure Part 2 OST", "JoJo's Bizarre Adventure Stone Ocean OST"];

async function editable(t, type, rels) {
    const lib = path.join(tempDir(), type);
    make(lib, rels);
    const settings = tempSettings({ localFolders: [lib], folderTypes: { [lib]: type } });
    const org = new LibraryOrganization({ file: path.join(settings.get('libraryDir'), 'organization.json') });
    folders.setOrganization(org);
    t.after(() => folders.setOrganization(null));
    const kind = type === 'music' ? 'audio' : 'video';
    const refresh = () => search(settings, kind);
    await refresh();
    return { lib, settings, org, refresh };
}

test('manual tools create, rename, merge, move and ungroup through the persisted model', async t => {
    const f = await editable(t, 'music', ['Album A/01.mp3', 'Album A/02.mp3', 'Album B/01.mp3', 'Album B/02.mp3']);
    const original = f.org.doc.state.assets.map(a => [a.path, fs.readFileSync(a.path, 'utf8')]);
    const keys = f.org.doc.state.assets.map(a => a.key);
    const edit = change => f.org.edit({ ...change, expectedRevision: f.org.doc.revision });
    edit({ action: 'create', keys: keys.slice(0, 2), label: 'Personal group' });
    let group = f.org.doc.state.groups.find(g => g.label.value === 'Personal group');
    const id = group.id;
    edit({ action: 'rename', keys: [id], label: 'My album' });
    edit({ action: 'move', keys: keys.slice(2), targetId: id });
    const other = f.org.doc.state.groups.find(g => g.id !== id && g.role === 'set');
    edit({ action: 'merge', keys: [other.id], targetId: id });
    assert.ok(!f.org.doc.state.groups.some(g => g.id === other.id));
    const opened = await folders.openGroup((await f.refresh()).items.find(i => i.group?.id === id).key, { settings: f.settings });
    assert.equal(opened.title, 'My album');
    assert.equal(opened.items.length, 4);
    const restarted = new LibraryOrganization({ file: f.org.store.file });
    assert.equal(restarted.current().state.groups.find(g => g.id === id).label.value, 'My album');
    const before = structuredClone(f.org.doc.state);
    edit({ action: 'ungroup', keys: [id] });
    assert.ok(f.org.doc.state.placements.every(p => p.groupId.value !== id));
    f.org.undo(f.org.doc.revision);
    assert.deepEqual(f.org.doc.state, before);
    assert.deepEqual(f.settings.get('groupOverrides'), {}, 'manual tools never write the retired overrides');
    assert.deepEqual(original.map(([file]) => [file, fs.readFileSync(file, 'utf8')]), original);
});

test('manual video kind changes and moves use stable IDs without rewriting overrides', async t => {
    const f = await editable(t, 'video', ['Bebop/Season 1/Bebop S01E01.mkv', 'Bebop/Season 1/Bebop S01E02.mkv']);
    const keys = f.org.doc.state.assets.map(a => a.key);
    f.org.videos(keys, 'Personal show', 'clip', false, f.org.doc.revision);
    const show = f.org.doc.state.groups.find(g => g.label.value === 'Personal show');
    assert.ok(show);
    assert.ok(keys.every(key => f.org.doc.state.assets.find(a => a.key === key).legacy.value.kinds === 'clip'));
    const list = await f.refresh();
    assert.ok(list.items.some(i => i.group?.id === show.id));
    assert.deepEqual(f.settings.get('groupOverrides'), {});
});

test('manual sections and disc dividers survive refresh through the current tools', async t => {
    const f = await editable(t, 'music', ['Album/CD 1/01.mp3', 'Album/CD 1/02.mp3', 'Album/CD 2/01.mp3']);
    const album = f.org.doc.state.groups.find(g => g.role === 'set');
    const keys = f.org.doc.state.assets.map(a => a.key);
    f.org.editSections({ action: 'create', groupId: album.id, label: 'Bonus', expectedRevision: f.org.doc.revision });
    const section = f.org.doc.state.sections.find(s => s.groupId === album.id);
    f.org.editSections({ action: 'assign', groupId: album.id, keys: [keys[1]], destinationId: section.id, expectedRevision: f.org.doc.revision });
    f.org.divider(keys[1], 'Personal divider', f.org.doc.revision);
    await f.refresh();
    let opened = await folders.openGroup(album.id, { settings: f.settings });
    assert.equal(opened.items.find(i => i.key === keys[1]).section, 'Bonus');
    assert.equal(opened.items.find(i => i.key === keys[1]).divider, 'Personal divider');
    f.org.editSections({ action: 'rename', groupId: album.id, sectionId: section.id, label: 'Extras', expectedRevision: f.org.doc.revision });
    await f.refresh();
    opened = await folders.openGroup(album.id, { settings: f.settings });
    assert.equal(opened.items.find(i => i.key === keys[1]).section, 'Extras');
    f.org.editSections({ action: 'remove', groupId: album.id, sectionId: section.id, expectedRevision: f.org.doc.revision });
    assert.ok(!f.org.doc.state.sections.some(s => s.id === section.id));
    assert.deepEqual(f.settings.get('groupOverrides'), {});
});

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

test('music franchise: things that only share "The Best of" are not a franchise', async () => {
    const { settings } = musicLib(['The Best of Queen', 'The Best of ABBA', 'The Best of Bach']);
    assert.equal((await search(settings, 'audio')).items.filter(i => i.playlist.folder === 'franchise').length, 0);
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
