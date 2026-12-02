const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { validateState } = require('../plugin/core/organization');
const { tempSettings, tempDir, groupByFolder } = require('./helpers');

async function editable(t, rels) {
    const lib = path.join(tempDir(), 'Music');
    for (const rel of rels) {
        const file = path.join(lib, rel);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'x');
    }
    const settings = tempSettings({ legacyFolderGrouping: true, localFolders: [lib], folderTypes: { [lib]: 'music' } });
    const org = new LibraryOrganization({ file: path.join(settings.get('libraryDir'), 'organization.json') });
    folders.setOrganization(org);
    t.after(() => folders.setOrganization(null));
    await folders.search({ query: '', kind: 'audio', page: 1, perPage: 100, groups: true }, { settings });
    groupByFolder(org, lib);
    const edit = change => org.edit({ ...change, expectedRevision: org.doc.revision });
    return { org, edit };
}
const album = (org, name) => org.doc.state.groups.find(g => g.label.value === name);

test('validator rejects a bad colour, hidden flag and collage', () => {
    const base = { id: 'g1', division: 'music', role: 'set', label: { value: 'A', origin: 'manual' } };
    const state = extra => ({ groups: [{ ...base, ...extra }], sections: [], assets: [], placements: [], exclusions: [], pending: [] });
    assert.throws(() => validateState(state({ color: { value: 7, origin: 'manual' } })), /colour/);
    assert.throws(() => validateState(state({ hidden: { value: false, origin: 'manual' } })), /hidden/);
    assert.throws(() => validateState(state({ role: 'umbrella', collage: { value: ['nobody'], origin: 'manual' } })), /collage/);
    assert.doesNotThrow(() => validateState(state({ color: { value: 3, origin: 'manual' } })));
});

test('details is one undo step, redo brings it back, and a new edit clears redo', async t => {
    const f = await editable(t, ['Album A/01.mp3', 'Album A/02.mp3', 'Album A/03.mp3']);
    const a = album(f.org, 'Album A');
    const order = f.org.doc.state.placements.filter(p => p.groupId.value === a.id).map(p => p.assetKey).reverse();
    const before = f.org.doc.revision, state = structuredClone(f.org.doc.state);
    f.edit({ action: 'details', keys: [a.id], label: 'Renamed', color: 2, hidden: true, members: order });
    assert.equal(f.org.doc.revision, before + 1);
    const g = album(f.org, 'Renamed');
    assert.equal(g.color.value, 2);
    assert.equal(g.hidden.value, true);
    assert.deepEqual(f.org.doc.state.placements.filter(p => p.groupId.value === a.id).sort((x, y) => x.order.value - y.order.value).map(p => p.assetKey), order);
    const edited = structuredClone(f.org.doc.state);
    f.org.undo(f.org.doc.revision);
    assert.deepEqual(f.org.doc.state, state);
    assert.ok(f.org.doc.redo);
    f.org.redo(f.org.doc.revision);
    assert.deepEqual(f.org.doc.state, edited);
    f.org.undo(f.org.doc.revision);
    assert.throws(() => f.org.redo(f.org.doc.revision - 1), /library changed/);
    f.edit({ action: 'details', keys: [a.id], color: 4 });
    assert.equal(f.org.doc.redo, undefined, 'a new edit clears redo');
    assert.throws(() => f.org.redo(f.org.doc.revision), /Nothing to redo/);
});

test('details colour 0 and hidden false delete the fields; groups reject foreign members', async t => {
    const f = await editable(t, ['Album A/01.mp3', 'Album B/01.mp3']);
    const a = album(f.org, 'Album A'), b = album(f.org, 'Album B');
    f.edit({ action: 'details', keys: [a.id], color: 5, hidden: true });
    f.edit({ action: 'details', keys: [a.id], color: 0, hidden: false });
    assert.equal(album(f.org, 'Album A').color, undefined);
    assert.equal(album(f.org, 'Album A').hidden, undefined);
    const other = f.org.doc.state.placements.find(p => p.groupId.value === b.id).assetKey;
    assert.throws(() => f.edit({ action: 'details', keys: [a.id], members: [other] }), /Group changed/);
});

test('details renames a file and merge with label renames the survivor in one revision', async t => {
    const f = await editable(t, ['Album A/01.mp3', 'Album B/01.mp3']);
    const key = f.org.doc.state.assets[0].key;
    f.edit({ action: 'details', keys: [key], label: 'My track' });
    assert.equal(f.org.doc.state.assets.find(x => x.key === key).display.value.title, 'My track');
    const a = album(f.org, 'Album A'), b = album(f.org, 'Album B');
    const before = f.org.doc.revision;
    const edit = { action: 'merge', keys: [b.id], targetId: a.id, label: 'Both' };
    const confirmation = f.org.previewEdit({ ...edit, expectedRevision: before }).confirmation;
    f.edit({ ...edit, confirmation: confirmation });
    assert.equal(f.org.doc.revision, before + 1);
    assert.ok(album(f.org, 'Both'));
    assert.ok(!album(f.org, 'Album B'));
});
