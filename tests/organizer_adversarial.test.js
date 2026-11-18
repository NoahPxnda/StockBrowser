const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./helpers');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');

const divisions = ['video', 'music', 'sfx', 'image', 'texture', 'gif'];
for (const kind of ['image', 'gif']) test(`legacy ${kind} items without a saved division can be grouped manually`, () => {
    const dir = tempDir();
    const assets = [0, 1].map(i => ({ key: `legacy:${i}`, source: 'fixture', kind, title: `Legacy ${i}` }));
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json'), downloads: () => assets });
    org.refresh([], { get: () => null }, [], () => {});
    assert.ok(org.current().state.assets.every(a => a.division === null));
    const before = structuredClone(org.current().state);
    org.edit({ action: 'create', keys: assets.map(a => a.key), label: 'Legacy images', expectedRevision: org.current().revision });
    const group = org.current().state.groups[0];
    assert.equal(group.division, kind);
    assert.ok(org.current().state.placements.every(p => p.groupId.value === group.id));
    org.undo(org.current().revision);
    assert.deepEqual(org.current().state, before);
});

function fixture() {
    const dir = tempDir(), files = [], types = {};
    for (const division of divisions) {
        const root = path.join(dir, division); fs.mkdirSync(root); types[root] = division;
        const kind = ['music', 'sfx'].includes(division) ? 'audio' : ['texture', 'gif'].includes(division) ? 'image' : division;
        for (let i = 0; i < 4; i++) {
            const name = `${division}-${i}.fixture`, file = path.join(root, name);
            fs.writeFileSync(file, `original:${name}`);
            files.push({ path: file, top: root, root, name, rel: name, kind, division });
        }
    }
    const values = { localFolders: Object.keys(types), folderTypes: types, groupOverrides: {}, coverOverrides: {} };
    const settings = { get: key => values[key] };
    const file = path.join(dir, 'organization.json');
    const makeAsset = f => ({ ...folders.asset(f, f.division === 'sfx' ? 'sound' : f.division), division: f.division });
    const open = () => {
        const org = new LibraryOrganization({ file });
        org.refresh(files, settings, [], makeAsset);
        return org;
    };
    return { file, files, open, org: open() };
}

for (const division of divisions) test(`manual ${division}: create, move, remove, merge, reload and undo preserve every file`, () => {
    const f = fixture(); let org = f.org;
    const keys = f.files.filter(a => a.division === division).map(folders.fileKey);
    const otherPlacements = org.current().state.placements.filter(p => !keys.includes(p.assetKey));
    const edit = value => org.edit({ ...value, expectedRevision: org.current().revision });
    const group = name => org.current().state.groups.find(g => g.label.value === name);
    edit({ action: 'create', keys: keys.slice(0, 3), label: 'First 日本語 🎵' }); // first keeps a file after the removals below
    const first = group('First 日本語 🎵').id;
    edit({ action: 'create', keys: keys.slice(3), label: 'Second' });
    const second = group('Second').id;
    edit({ action: 'rename', keys: [first], label: 'Renamed' });
    edit({ action: 'move', keys: [keys[0]], targetId: second });
    edit({ action: 'remove', keys: [keys[1]] });
    assert.equal(org.current().state.exclusions.some(e => e.assetKey === keys[1] && e.kind === 'ungrouped'), true);
    edit({ action: 'move', keys: [keys[1]], targetId: second });
    assert.equal(org.current().state.exclusions.some(e => e.assetKey === keys[1] && e.kind === 'ungrouped'), false);
    edit({ action: 'merge', keys: [first], targetId: second });
    edit({ action: 'create', keys: [second], label: 'Collection' });
    const parent = group('Collection').id;
    assert.equal(org.current().state.groups.find(g => g.id === second).parent.value, parent);
    const before = structuredClone(org.current().state);
    edit({ action: 'ungroup', keys: [parent] });
    assert.equal(org.current().state.groups.some(g => g.id === parent), false);
    org = f.open();
    org.undo(org.current().revision);
    assert.deepEqual(org.current().state, before);
    org = f.open();
    const final = org.current().state;
    assert.deepEqual(final.placements.filter(p => !keys.includes(p.assetKey)), otherPlacements);
    assert.equal(final.assets.length, 24);
    assert.equal(final.placements.length, 24);
    assert.equal(new Set(final.placements.map(p => p.assetKey)).size, 24);
    assert.ok(final.placements.filter(p => keys.includes(p.assetKey)).every(p => p.groupId.value === second && p.groupId.origin === 'manual'));
    for (const item of f.files) assert.equal(fs.readFileSync(item.path, 'utf8'), `original:${item.name}`);
});

test('manual invalid edit matrix leaves persisted state and Undo byte-for-byte intact', () => {
    const f = fixture(), org = f.org;
    const keys = f.files.map(folders.fileKey);
    org.edit({ action: 'create', keys: [keys[0], keys[1]], label: 'Videos', expectedRevision: org.current().revision });
    const group = org.current().state.groups[0].id;
    const invalid = [
        null, [], {}, { action: 'unknown', keys: [keys[0]] },
        { action: 'create', keys: [keys[0], keys[0]], label: 'Duplicate' },
        { action: 'create', keys: [keys[0], keys[4]], label: 'Mixed media' },
        { action: 'create', keys: [keys[0], 'missing'], label: 'Missing' },
        { action: 'create', keys: [group, keys[0]], label: 'Mixed selection' },
        { action: 'rename', keys: [group], label: '   ' },
        { action: 'move', keys: [keys[0]], targetId: 'missing' },
        { action: 'move', keys: [keys[0]], targetId: null },
        { action: 'merge', keys: [group], targetId: group },
        { action: 'rename', keys: [group], label: 'Stale', expectedRevision: 0 },
        { action: 'remove', keys: [keys[0]], expectedRevision: NaN },
        { action: 'remove', keys: [keys[0]], surprise: true },
    ];
    const bytes = fs.readFileSync(f.file), state = structuredClone(org.current());
    for (const value of invalid) {
        assert.throws(() => org.edit(value), undefined, JSON.stringify(value));
        assert.deepEqual(fs.readFileSync(f.file), bytes, JSON.stringify(value));
        assert.deepEqual(org.current(), state, JSON.stringify(value));
    }
    org.undo(state.revision);
    assert.equal(org.current().state.groups.length, 0);
});

test('240 seeded manual moves/removals match an independent membership model through Undo and reload', () => {
    const f = fixture(); let org = f.org, seed = 20261115;
    const random = n => { seed ^= seed << 13; seed ^= seed >>> 17; seed ^= seed << 5; return (seed >>> 0) % n; };
    const targets = new Map(), expected = new Map(f.files.map(file => [folders.fileKey(file), null]));
    for (const division of divisions) {
        const ids = [];
        for (let i = 0; i < 3; i++) {
            const label = `${division} destination ${i}`;
            org.edit({ action: 'create', keys: [], division, role: 'set', label, expectedRevision: org.current().revision });
            ids.push(org.current().state.groups.find(g => g.label.value === label).id);
        }
        targets.set(division, ids);
    }
    for (let step = 0; step < 240; step++) {
        const file = f.files[random(f.files.length)], key = folders.fileKey(file), remove = random(4) === 0;
        const previous = structuredClone(org.current().state), old = expected.get(key);
        const slot = random(3);
        let targetId = remove ? null : targets.get(file.division)[slot];
        if (!remove && !org.current().state.groups.some(g => g.id === targetId)) {
            // A destination emptied by an earlier step vanished: the file starts a new one in its place.
            const label = `${file.division} destination ${slot} again ${step}`;
            org.edit({ action: 'create', keys: [key], label, expectedRevision: org.current().revision });
            targetId = org.current().state.groups.find(g => g.label.value === label).id;
            targets.get(file.division)[slot] = targetId;
        } else org.edit({ action: remove ? 'remove' : 'move', keys: [key], targetId, expectedRevision: org.current().revision });
        expected.set(key, targetId);
        for (const placement of org.current().state.placements) {
            assert.equal(placement.groupId.value, expected.get(placement.assetKey), `seed 20261115, step ${step}, ${placement.assetKey}`);
        }
        if (step % 8 === 0 && JSON.stringify(previous) !== JSON.stringify(org.current().state)) {
            org.undo(org.current().revision);
            expected.set(key, old);
            assert.deepEqual(org.current().state, previous, `Undo at step ${step}`);
        }
        if (step % 13 === 0) {
            org = f.open();
            for (const placement of org.current().state.placements) assert.equal(placement.groupId.value, expected.get(placement.assetKey));
        }
    }
    assert.equal(org.current().state.assets.length, 24);
    for (const file of f.files) assert.equal(fs.readFileSync(file.path, 'utf8'), `original:${file.name}`);
});
