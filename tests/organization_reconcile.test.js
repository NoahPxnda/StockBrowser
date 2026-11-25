const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const { OrganizationStore } = require('../plugin/core/organizationstore');
const { resolveGroupCover, setGroupCover } = require('../plugin/core/groupcover');

function fixture() {
    const dir = tempDir();
    const asset = name => ({ key: `folders:${name}`, path: path.join(dir, name), top: dir, name, kind: 'audio', category: 'music' });
    const first = asset('one.mp3');
    const second = asset('two.mp3');
    const input = files => ({ inventory: files, groups: [{ type: 'album', kind: 'audio', title: 'Album', artist: '', dir, top: dir, files }] });
    return { dir, first, second, input, store: new OrganizationStore(path.join(dir, 'organization.json')) };
}

test('reconcile keeps accepted decisions, stable IDs, missing files and undo while adding discoveries', () => {
    const f = fixture();
    const initial = f.store.reconcile(f.input([f.first]));
    const edited = structuredClone(initial.state);
    edited.groups[0].label = { value: 'Renamed', origin: 'manual' };
    edited.placements[0].groupId = { value: null, origin: 'manual' };
    edited.exclusions.push({ assetKey: f.first.key, kind: 'ungrouped', decision: { value: true, origin: 'manual' } });
    f.store.commit(0, edited, 'manual');
    const next = f.store.reconcile(f.input([f.first, f.second]));
    assert.equal(next.state.groups[0].id, initial.state.groups[0].id);
    assert.equal(next.state.groups[0].label.value, 'Renamed');
    assert.equal(next.state.placements[0].groupId.value, null);
    assert.equal(next.state.exclusions.length, 1);
    assert.equal(next.state.placements[1].groupId.value, initial.state.groups[0].id);
    assert.deepEqual(next.migration.original, initial.migration.original);
    let writes = 0;
    const write = f.store.write.bind(f.store);
    f.store.write = doc => { writes++; return write(doc); };
    assert.deepEqual(f.store.reconcile(f.input([f.first, f.second])), next);
    assert.equal(writes, 0);
    assert.deepEqual(f.store.reconcile({ inventory: [], groups: [] }), next);
    const undone = f.store.undo(next.revision);
    assert.equal(undone.state.groups[0].label.value, 'Album');
    assert.equal(undone.state.assets.length, 2);
    assert.equal(undone.state.placements[1].groupId.value, initial.state.groups[0].id);
});

test('removed mapped groups stay removed and pending absent assets resolve safely', () => {
    const f = fixture();
    const input = f.input([f.first]);
    input.groupOverrides = { albums: { [f.second.path.toLowerCase()]: { album: 'Album' } } };
    const initial = f.store.migrate(input);
    const removed = structuredClone(initial.state);
    removed.groups = [];
    removed.placements[0].groupId = { value: null, origin: 'manual' };
    f.store.commit(0, removed, 'manual');
    const next = f.store.reconcile({ ...f.input([f.first, f.second]), groupOverrides: input.groupOverrides });
    assert.equal(next.state.groups.length, 0);
    assert.equal(next.state.placements[1].groupId.value, null);
    assert.equal(next.state.pending.length, 0);
    assert.equal(next.undo.groups.length, 1);
    assert.equal(next.undo.placements[1].groupId.value, initial.state.groups[0].id);
});

test('cover lookup scopes mappings and clear preserves shared images with a stable tombstone', async () => {
    const dir = tempDir();
    const cover = path.join(dir, 'shared.png');
    fs.writeFileSync(cover, 'cover');
    const group = { id: 'stable', division: 'music', firstAlbumId: 'album' };
    const migration = { groupIds: { 'video:wrong': 'stable', 'music:old': 'stable' } };
    assert.equal(resolveGroupCover(group, { wrong: 'wrong', old: cover }, migration), cover);
    assert.equal(resolveGroupCover(group, { album: cover }, migration), cover);
    assert.equal(resolveGroupCover(group, { stable: null, old: cover, album: cover }, migration), null);
    let covers = { stable: cover, old: cover };
    await setGroupCover(group, 'clear', null, { settings: { get: () => covers, update: update => { covers = update.coverOverrides; } }, folderCover: async () => null });
    assert.equal(covers.stable, null);
    assert.equal(fs.existsSync(cover), true);
    assert.equal(resolveGroupCover(group, covers, migration), null);
});

test('reconcile re-places undecided files into stored source albums that ended up empty', () => {
    const f = fixture(), third = { ...f.first, key: 'folders:three.mp3', path: path.join(f.dir, 'three.mp3'), name: 'three.mp3' };
    const files = [f.first, f.second, third];
    const initial = f.store.reconcile(f.input(files));
    const gid = initial.state.groups[0].id;
    const edited = structuredClone(initial.state);
    const place = (key, groupId) => { edited.placements.find(p => p.assetKey === key).groupId = groupId; };
    place(f.first.key, { value: null, origin: 'source' });
    place(f.second.key, { value: null, origin: 'manual' });
    place(third.key, { value: null, origin: 'source' });
    edited.exclusions.push({ assetKey: third.key, kind: 'ungrouped', decision: { value: true, origin: 'source' } });
    f.store.write({ ...initial, revision: initial.revision + 1, state: edited });
    const next = f.store.reconcile(f.input(files));
    const group = key => next.state.placements.find(p => p.assetKey === key).groupId.value;
    assert.equal(group(f.first.key), gid);
    assert.equal(group(f.second.key), null);
    assert.equal(group(third.key), null);
});
