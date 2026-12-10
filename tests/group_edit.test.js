const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { tempSettings, tempDir, groupByFolder } = require('./helpers');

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

async function editable(t, type, rels, { group = true } = {}) {
    const lib = path.join(tempDir(), type);
    make(lib, rels);
    const settings = tempSettings({ legacyFolderGrouping: true, localFolders: [lib], folderTypes: { [lib]: type } });
    const org = new LibraryOrganization({ file: path.join(settings.get('libraryDir'), 'organization.json') });
    folders.setOrganization(org);
    t.after(() => folders.setOrganization(null));
    const kind = type === 'music' ? 'audio' : 'video';
    const refresh = () => search(settings, kind);
    await refresh();
    if (group) groupByFolder(org, lib);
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
    edit({ action: 'move', keys: keys.slice(2, 3), targetId: id });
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

test('Library album cards can be selected to create a franchise', async t => {
    const f = await editable(t, 'music', ['Album A/01.mp3', 'Album A/02.mp3', 'Album B/01.mp3', 'Album B/02.mp3']);
    const tracks = f.org.doc.state.assets.map(({ key }) => ({ key }));
    const albums = f.org.groupItems(tracks, { division: 'music', kind: 'audio' });
    assert.deepEqual(titles({ items: albums }), ['Album A', 'Album B']);
    assert.ok(albums.every(card => card.group.stable && card.group.role === 'set' && card.group.division === 'music'));

    f.org.edit({ action: 'create', keys: albums.map(card => card.group.id), label: 'Game soundtrack', expectedRevision: f.org.doc.revision });
    const [franchise] = f.org.groupItems(tracks, { division: 'music', kind: 'audio' });
    assert.equal(franchise.group.role, 'umbrella');
    assert.ok(Number.isInteger(franchise.group.color) && franchise.group.color >= 1 && franchise.group.color <= 6);
    f.org.undo(f.org.doc.revision);
    f.org.redo(f.org.doc.revision);
    const restarted = new LibraryOrganization({ file: f.org.store.file });
    assert.equal(restarted.current().state.groups.find(group => group.id === franchise.group.id).color.value, franchise.group.color);
    await f.refresh();
    const opened = await folders.openGroup(franchise.key, { settings: f.settings });
    assert.deepEqual(titles(opened), ['Album A', 'Album B']);
    assert.ok(opened.items.every(card => card.group.role === 'set' && card.playlist.count === 2));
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

test('an album added as a disc follows the kept album with its own disc divider', async t => {
    const f = await editable(t, 'music', ['Album A/01.mp3', 'Album A/02.mp3', 'Album B/01.mp3', 'Album B/02.mp3']);
    const [a, b] = ['Album A', 'Album B'].map(name => f.org.doc.state.groups.find(g => g.label.value === name));
    await f.refresh();
    const tracks = async id => (await folders.openGroup(id, { settings: f.settings })).items;
    const kept = await tracks(a.id), added = await tracks(b.id);
    const request = { action: 'disc', keys: [b.id], targetId: a.id, members: [...kept, ...added].map(i => i.key), names: { [kept[0].key]: 'Disc 1', [added[0].key]: 'Disc 2' }, label: 'Album Complete', expectedRevision: f.org.doc.revision };
    f.org.edit({ ...request, confirmation: f.org.previewEdit(request).confirmation });
    assert.ok(!f.org.doc.state.groups.some(g => g.id === b.id));
    assert.equal(f.org.doc.state.groups.find(g => g.id === a.id).label.value, 'Album Complete');
    await f.refresh();
    const opened = await tracks(a.id);
    assert.deepEqual(opened.map(i => i.key), request.members);
    assert.deepEqual(opened.map(i => i.divider || ''), ['Disc 1', '', 'Disc 2', '']);
    assert.throws(() => f.org.edit({ ...request, keys: [a.id], expectedRevision: f.org.doc.revision }), /separate target/);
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

test('empty manual groups persist with division-aware cards and independent duplicate names', async t => {
    const f = await editable(t, 'music', ['Album/01.mp3']);
    f.org.showEmpty = true; // as in Edit library, which lists empty groups
    const edit = value => f.org.edit({ ...value, expectedRevision: f.org.doc.revision });
    for (const division of ['music', 'sfx', 'video', 'image', 'texture', 'gif']) {
        edit({ action: 'create', division, role: 'umbrella', label: 'Custom' });
        const parent = f.org.doc.state.groups.at(-1);
        assert.ok(Number.isInteger(parent.color?.value) && parent.color.value >= 1 && parent.color.value <= 6);
        edit({ action: 'create', division, role: 'set', parentId: parent.id, label: 'Custom' });
        const child = f.org.doc.state.groups.at(-1);
        assert.equal(child.parent.value, parent.id);
        assert.equal(child.color, undefined);
        const projected = f.org.project([]).byId;
        assert.equal(projected.get(parent.id).type, division === 'music' ? 'franchise' : division === 'video' ? 'series' : 'collection');
        assert.equal(projected.get(child.id).type, division === 'music' ? 'album' : division === 'video' ? 'season' : division === 'sfx' ? 'pack' : 'folder');
        assert.equal(f.org.groupItems([]).find(a => a.group.id === parent.id).playlist.count, 1);
        edit({ action: 'details', keys: [parent.id], color: 0 });
        assert.equal(f.org.doc.state.groups.find(g => g.id === parent.id).color.value, 0); // None is the user's choice and is kept
    }
    edit({ action: 'create', division: 'music', role: 'set', label: 'Custom' });
    const id = f.org.doc.state.groups.at(-1).id;
    edit({ action: 'create', division: 'music', role: 'set', label: 'Custom' });
    assert.notEqual(f.org.doc.state.groups.at(-1).id, id);
    const before = structuredClone(f.org.doc.state);
    edit({ action: 'rename', keys: [id], label: 'Renamed' });
    f.org.undo(f.org.doc.revision);
    assert.deepEqual(f.org.doc.state, before);
    await f.refresh();
    assert.equal(new LibraryOrganization({ file: f.org.store.file }).current().state.groups.length, before.groups.length);
    for (const bad of [{ division: 'bad', role: 'set' }, { division: 'image', role: 'bad' }, { division: 'image', role: 'set', parentId: id }]) {
        assert.throws(() => edit({ action: 'create', label: 'Bad', ...bad }));
    }
    assert.throws(() => edit({ action: 'move', keys: [] }));
});

test('root and child order persists, subset order retains hidden siblings, and reparent is one undo', async t => {
    const f = await editable(t, 'music', ['A/01.mp3', 'B/01.mp3', 'C/01.mp3']);
    const edit = value => f.org.edit({ ...value, expectedRevision: f.org.doc.revision });
    const ids = f.org.project([]).groups.map(g => g.id);
    edit({ action: 'reorder', division: 'music', order: [ids[2], ids[0]] });
    // Loose albums are shown by name, so the saved order is read from the document.
    const saved = f.org.doc.state.groups.filter(g => ids.includes(g.id)).sort((a, b) => a.order.value - b.order.value).map(g => g.id);
    assert.deepEqual(saved, [ids[2], ids[0], ids[1]]);
    edit({ action: 'create', division: 'music', role: 'umbrella', label: 'Parent' });
    const parent = f.org.doc.state.groups.at(-1).id;
    const before = structuredClone(f.org.doc.state);
    edit({ action: 'move', keys: [ids[0], ids[1]], targetId: parent, order: [ids[1], ids[0]] });
    assert.deepEqual(f.org.project([]).byId.get(parent).albums.map(g => g.id), [ids[1], ids[0]]);
    const reopened = new LibraryOrganization({ file: f.org.store.file });
    assert.deepEqual(reopened.current().state, f.org.doc.state);
    reopened.undo(reopened.doc.revision);
    assert.deepEqual(reopened.doc.state, before);
    f.org.current();
    edit({ action: 'move', keys: [ids[0]], targetId: parent });
    edit({ action: 'move', keys: [ids[0]], targetId: null, order: [ids[0]] });
    assert.equal(f.org.doc.state.groups.find(g => g.id === ids[0]).parent.value, null);
    assert.equal(f.org.doc.state.exclusions.some(e => e.kind === 'noUmbrella'), false);
    const bytes = fs.readFileSync(f.org.store.file, 'utf8');
    for (const order of [[ids[0], ids[0]], [parent, 'missing'], []]) assert.throws(() => edit({ action: 'reorder', division: 'music', order }));
    assert.throws(() => edit({ action: 'reorder', division: 'video', order: ids }));
    assert.throws(() => edit({ action: 'move', keys: [ids[0]], targetId: ids[0] }));
    assert.throws(() => edit({ action: 'move', keys: [parent], targetId: parent }));
    assert.throws(() => edit({ action: 'reorder', division: 'music', parentId: ids[0], order: ids }));
    assert.throws(() => f.org.edit({ action: 'reorder', division: 'music', order: ids, expectedRevision: 0 }), /library changed/);
    assert.equal(fs.readFileSync(f.org.store.file, 'utf8'), bytes);
});

test('no-op rename and move preserve revision, undo and correction examples', async t => {
    const f = await editable(t, 'music', ['Album/01.mp3']);
    const g = f.org.doc.state.groups.find(g => g.role === 'set');
    const key = f.org.doc.state.assets[0].key;
    const before = fs.readFileSync(f.org.store.file, 'utf8');
    f.org.edit({ action: 'rename', keys: [g.id], label: g.label.value, expectedRevision: f.org.doc.revision });
    f.org.edit({ action: 'move', keys: [key], targetId: g.id, expectedRevision: f.org.doc.revision });
    assert.equal(fs.readFileSync(f.org.store.file, 'utf8'), before);
});

test('empty cards respect Library division and project scope without showing filtered-out populated groups', async t => {
    const f = await editable(t, 'music', ['Album/01.mp3']);
    f.org.showEmpty = true; // as in Edit library, which lists empty groups
    const edit = value => f.org.edit({ ...value, expectedRevision: f.org.doc.revision });
    const album = f.org.doc.state.groups.find(g => g.role === 'set');
    edit({ action: 'rename', keys: [album.id], label: 'Personal album' });
    edit({ action: 'create', division: 'image', role: 'set', label: 'Empty images' });
    edit({ action: 'create', division: 'music', role: 'set', label: 'Empty music' });
    assert.deepEqual(f.org.groupItems([], { division: 'music' }).map(a => a.title), ['Empty music']);
    assert.deepEqual(f.org.groupItems([], { project: 'current' }), []);
    assert.deepEqual(f.org.groupItems([], { kind: 'image' }).map(a => a.title), ['Empty images']);
});

test('Library cards list franchises before other groups so they land on the first page', async t => {
    const f = await editable(t, 'music', ['Album/01.mp3']);
    f.org.showEmpty = true; // as in Edit library, which lists empty groups
    const edit = value => f.org.edit({ ...value, expectedRevision: f.org.doc.revision });
    edit({ action: 'create', division: 'music', role: 'set', label: 'AAA album' });
    edit({ action: 'create', division: 'music', role: 'umbrella', label: 'ZZZ franchise' });
    const titles = f.org.groupItems([], { division: 'music' }).map(a => a.title);
    assert.equal(titles[0], 'ZZZ franchise');
    assert.ok(titles.includes('AAA album'));
});

test('overview includes empty umbrellas and stable hierarchy in saved order without double-counting files', async t => {
    const f = await editable(t, 'music', ['A/01.mp3', 'B/01.mp3']);
    const edit = value => f.org.edit({ ...value, expectedRevision: f.org.doc.revision });
    const sets = f.org.doc.state.groups.filter(g => g.role === 'set');
    edit({ action: 'create', division: 'music', role: 'umbrella', label: 'Empty parent' });
    const parent = f.org.doc.state.groups.at(-1).id;
    edit({ action: 'move', keys: [sets[0].id], targetId: parent });
    edit({ action: 'reorder', division: 'music', order: [parent, sets[1].id] });
    const overview = f.org.overview();
    assert.equal(overview.organized, 2);
    assert.equal(overview.divisions.music[0].id, parent);
    assert.equal(overview.divisions.music.find(g => g.id === parent).role, 'umbrella');
    assert.equal(overview.divisions.music.find(g => g.id === sets[0].id).parentId, parent);
});

test('setting a scanned folder to Music puts its tracks in Music, not Sound', async t => {
    const f = await editable(t, 'auto', ['Loose/01.mp3', 'Loose/02.mp3', 'Loose/03.mp3'], { group: false });
    const divisions = () => new Set(f.org.doc.state.assets.map(a => a.division));
    f.settings.update({ folderTypes: { [f.lib]: 'music' } });
    await f.refresh();
    assert.deepEqual([...divisions()], ['music']);
});

test('a group emptied by taking things out of it vanishes, and so does a parent left with no groups', async t => {
    const f = await editable(t, 'music', ['A/01.mp3', 'B/01.mp3', 'B/02.mp3']);
    const edit = value => f.org.edit({ ...value, expectedRevision: f.org.doc.revision });
    const groups = () => f.org.doc.state.groups;
    const [a, b] = groups().filter(g => g.role === 'set').sort((x, y) => x.label.value.localeCompare(y.label.value));
    const aKey = f.org.doc.state.placements.find(p => p.groupId.value === a.id).assetKey;
    edit({ action: 'remove', keys: [aKey] });
    assert.ok(!groups().some(g => g.id === a.id), 'emptied album is gone');
    assert.ok(groups().some(g => g.id === b.id));
    edit({ action: 'create', division: 'music', role: 'umbrella', label: 'Parent' });
    const parent = groups().at(-1).id;
    edit({ action: 'move', keys: [b.id], targetId: parent });
    edit({ action: 'remove', keys: [b.id] });
    assert.ok(!groups().some(g => g.id === parent), 'umbrella left with no groups is gone');
    assert.ok(groups().some(g => g.id === b.id));
});

test('manual Ungrouped and root-detach choices survive AI commits and refresh', async t => {
    const f = await editable(t, 'music', ['A/01.mp3', 'B/01.mp3', 'B/02.mp3', 'C/01.mp3']);
    const edit = value => f.org.edit({ ...value, expectedRevision: f.org.doc.revision });
    const sets = f.org.doc.state.groups.filter(g => g.role === 'set').sort((x, y) => x.label.value.localeCompare(y.label.value));
    edit({ action: 'create', division: 'music', role: 'umbrella', label: 'Manual parent' });
    const parent = f.org.doc.state.groups.at(-1).id;
    edit({ action: 'move', keys: [sets[0].id, sets[2].id], targetId: parent });
    edit({ action: 'remove', keys: [sets[0].id] });
    const key = f.org.doc.state.placements.find(p => p.groupId.value === sets[1].id).assetKey;
    edit({ action: 'remove', keys: [key] });
    assert.throws(() => f.org.change(s => { s.placements.find(p => p.assetKey === key).groupId = { origin: 'ai', value: sets[1].id }; }, f.org.doc.revision, 'ai'), /protected/);
    assert.throws(() => f.org.change(s => { s.groups.find(g => g.id === sets[0].id).parent = { origin: 'ai', value: parent }; }, f.org.doc.revision, 'ai'), /protected/);
    f.org.change(s => { s.groups.find(g => g.id === sets[1].id).aliases = { origin: 'ai', value: ['Suggested alias'] }; }, f.org.doc.revision, 'ai');
    await f.refresh();
    assert.equal(f.org.doc.state.groups.find(g => g.id === sets[0].id).parent.value, null);
    assert.equal(f.org.doc.state.placements.find(p => p.assetKey === key).groupId.value, null);
    assert.equal(f.org.doc.state.groups.find(g => g.id === parent).label.value, 'Manual parent');
});

test('chunk 209: a Sounds group made by name is a collection, not a pack', async t => {
    const f = await editable(t, 'music', ['Album/01.mp3']);
    f.org.edit({ action: 'create', division: 'sfx', role: 'set', label: 'Hits', expectedRevision: f.org.doc.revision });
    const set = f.org.doc.state.groups.at(-1);
    f.org.join(set.id, 'Transitions', f.org.doc.revision);
    const parent = f.org.doc.state.groups.at(-1);
    assert.equal(parent.role, 'umbrella');
    assert.equal(parent.metadata.value.legacyType, 'collection');
    assert.equal(f.org.project([]).byId.get(parent.id).type, 'collection');
});

test('chunk 211: move members orders placements; move sectionId sets the section last; foreign section throws; ungroup drops sections', async t => {
    const f = await editable(t, 'music', ['A/01.mp3', 'A/02.mp3', 'B/01.mp3', 'C/01.mp3']);
    const edit = value => f.org.edit({ ...value, expectedRevision: f.org.doc.revision });
    const st = () => f.org.doc.state;
    const [a, b, c] = st().groups.filter(g => g.role === 'set').sort((x, y) => x.label.value.localeCompare(y.label.value));
    const own = st().placements.filter(p => p.groupId.value === a.id).map(p => p.assetKey).sort();
    const bKey = st().placements.find(p => p.groupId.value === b.id).assetKey;
    const rev = f.org.doc.revision;
    edit({ action: 'move', keys: [bKey], targetId: a.id, members: [own[0], bKey, own[1]] });
    assert.equal(f.org.doc.revision, rev + 1);
    const ordered = st().placements.filter(p => p.groupId.value === a.id).sort((x, y) => x.order.value - y.order.value).map(p => p.assetKey);
    assert.deepEqual(ordered, [own[0], bKey, own[1]]);
    edit({ action: 'create', division: 'music', role: 'umbrella', label: 'Parent' });
    const parent = st().groups.at(-1).id;
    edit({ action: 'create', division: 'music', role: 'umbrella', label: 'Other' });
    const other = st().groups.at(-1).id;
    edit({ action: 'move', keys: [a.id, c.id], targetId: parent });
    f.org.editSections({ action: 'create', groupId: parent, label: 'Disc', expectedRevision: f.org.doc.revision });
    f.org.editSections({ action: 'create', groupId: other, label: 'Foreign', expectedRevision: f.org.doc.revision });
    const sec = st().sections.find(s => s.groupId === parent).id, foreign = st().sections.find(s => s.groupId === other).id;
    edit({ action: 'move', keys: [a.id], targetId: parent, sectionId: sec });
    assert.equal(st().groups.find(g => g.id === a.id).section.value, sec);
    edit({ action: 'move', keys: [c.id], targetId: parent, sectionId: sec });
    assert.ok(st().groups.find(g => g.id === c.id).order.value > st().groups.find(g => g.id === a.id).order.value);
    assert.throws(() => edit({ action: 'move', keys: [a.id], targetId: parent, sectionId: foreign }), /library changed/);
    edit({ action: 'move', keys: [a.id], targetId: parent, sectionId: null });
    assert.equal(st().groups.find(g => g.id === a.id).section.value, null);
    edit({ action: 'ungroup', keys: [parent] });
    assert.ok(!st().sections.some(s => s.groupId === parent));
});

test('nesting a franchise turns it into one divider of the target and drops its own dividers', async t => {
    const f = await editable(t, 'music', ['A/01.mp3', 'B/01.mp3', 'C/01.mp3']);
    const edit = change => f.org.edit({ ...change, expectedRevision: f.org.doc.revision });
    const state = () => f.org.doc.state;
    const [a, b, c] = ['A', 'B', 'C'].map(n => state().groups.find(g => g.label.value === n).id);
    const franchise = (label, keys) => { edit({ action: 'create', keys, label }); return state().groups.find(g => g.label.value === label).id; };
    const target = franchise('Danganronpa', [a]), source = franchise("Eden's Garden", [b, c]);
    f.org.section(a, 'Games', f.org.doc.revision);
    f.org.section(b, 'Prologue', f.org.doc.revision);
    const before = structuredClone(state());
    edit({ action: 'nest', keys: [source], targetId: target });
    assert.ok(!state().groups.some(g => g.id === source), 'the dragged franchise is gone');
    assert.deepEqual(state().sections.map(s => [s.groupId, s.label.value]).sort(), [[target, "Eden's Garden"], [target, 'Games']]);
    const made = state().sections.find(s => s.label.value === "Eden's Garden").id;
    for (const id of [b, c]) {
        const g = state().groups.find(x => x.id === id);
        assert.deepEqual([g.parent.value, g.section.value], [target, made]);
    }
    f.org.undo(f.org.doc.revision);
    assert.deepEqual(state(), before, 'one undo restores everything');
    assert.throws(() => edit({ action: 'nest', keys: [a], targetId: target }), /franchise/i);
});

test('the built-in block of a franchise can be renamed and moved: it becomes a real divider', async t => {
    const f = await editable(t, 'music', ['Album A/01.mp3', 'Album B/01.mp3', 'Album C/01.mp3']);
    const st = () => f.org.doc.state;
    const edit = e => f.org.edit({ ...e, expectedRevision: f.org.doc.revision });
    const sections = e => f.org.editSections({ ...e, expectedRevision: f.org.doc.revision });
    const sets = st().groups.filter(g => g.role === 'set').map(g => g.id);
    edit({ action: 'create', division: 'music', role: 'umbrella', label: 'Parent' });
    const parent = st().groups.at(-1).id;
    edit({ action: 'move', keys: sets, targetId: parent });
    sections({ action: 'create', groupId: parent, label: 'Disc' });
    const disc = st().sections[0].id;
    sections({ action: 'assign', groupId: parent, keys: [sets[0]], destinationId: disc });
    const inOrder = () => [...st().sections].sort((a, b) => a.order.value - b.order.value).map(s => s.label.value);
    const sectionOf = id => st().sections.find(s => s.id === st().groups.find(g => g.id === id).section?.value)?.label.value;

    sections({ action: 'rename', groupId: parent, sectionId: '', label: 'Main' });
    assert.deepEqual(inOrder(), ['Disc', 'Main']);
    assert.deepEqual(sets.map(sectionOf), ['Disc', 'Main', 'Main']);
    assert.throws(() => sections({ action: 'rename', groupId: parent, sectionId: '', label: 'Empty' }), /changed/i);

    f.org.undo(f.org.doc.revision);
    sections({ action: 'reorderSections', groupId: parent, order: ['', disc] });
    assert.deepEqual(inOrder(), ['Albums', 'Disc']);
    assert.deepEqual(sets.map(sectionOf), ['Disc', 'Albums', 'Albums']);
});

test('a section order that ends with the built-in block adds no divider', async t => {
    const f = await editable(t, 'music', ['Album A/01.mp3', 'Album B/01.mp3']);
    const st = () => f.org.doc.state;
    const edit = e => f.org.edit({ ...e, expectedRevision: f.org.doc.revision });
    const sections = e => f.org.editSections({ ...e, expectedRevision: f.org.doc.revision });
    const sets = st().groups.filter(g => g.role === 'set').map(g => g.id);
    edit({ action: 'create', division: 'music', role: 'umbrella', label: 'Parent' });
    const parent = st().groups.at(-1).id;
    edit({ action: 'move', keys: sets, targetId: parent });
    sections({ action: 'create', groupId: parent, label: 'Disc' });
    const disc = st().sections[0].id;
    sections({ action: 'assign', groupId: parent, keys: [sets[0]], destinationId: disc });
    sections({ action: 'reorderSections', groupId: parent, order: [disc, ''] });
    assert.deepEqual(st().sections.map(s => s.label.value), ['Disc']);
});

test('combining video series keeps the chosen order and writes a divider per series', async t => {
    const f = await editable(t, 'video', ['Show A/01.mp4', 'Show A/02.mp4', 'Show B/01.mp4', 'Show B/02.mp4']);
    const [a, b] = ['Show A', 'Show B'].map(name => f.org.doc.state.groups.find(g => g.label.value === name));
    await f.refresh();
    const items = async id => (await folders.openGroup(id, { settings: f.settings })).items;
    const members = [...await items(b.id), ...await items(a.id)].map(i => i.key);
    const request = { action: 'disc', keys: [b.id], targetId: a.id, members, names: { [members[0]]: 'Show B', [members[2]]: 'Show A' }, label: 'Both shows', expectedRevision: f.org.doc.revision };
    f.org.edit({ ...request, confirmation: f.org.previewEdit(request).confirmation });
    assert.ok(!f.org.doc.state.groups.some(g => g.id === b.id));
    await f.refresh();
    assert.deepEqual((await items(a.id)).map(i => i.key), members);
    assert.deepEqual((await items(a.id)).map(i => i.divider || ''), ['Show B', '', 'Show A', '']);
    f.org.divider(members[1], 'Specials', f.org.doc.revision);
    await f.refresh();
    assert.equal((await items(a.id))[1].divider, 'Specials');
});

test('a 79 character divider name survives combining and renaming', async t => {
    const f = await editable(t, 'music', ['Album A/01.mp3', 'Album B/01.mp3']);
    const [a, b] = ['Album A', 'Album B'].map(name => f.org.doc.state.groups.find(g => g.label.value === name));
    const long = 'An extremely long album name that goes on and on until it is 79 characters long';
    await f.refresh();
    const keys = f.org.doc.state.assets.map(x => x.key);
    const request = { action: 'disc', keys: [b.id], targetId: a.id, members: keys, names: { [keys[0]]: long }, expectedRevision: f.org.doc.revision };
    f.org.edit({ ...request, confirmation: f.org.previewEdit(request).confirmation });
    await f.refresh();
    assert.equal((await folders.openGroup(a.id, { settings: f.settings })).items[0].divider, long);
    f.org.divider(keys[1], long, f.org.doc.revision);
    await f.refresh();
    assert.equal((await folders.openGroup(a.id, { settings: f.settings })).items[1].divider, long);
});
