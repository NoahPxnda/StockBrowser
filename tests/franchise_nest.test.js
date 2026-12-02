const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { tempSettings, tempDir, groupByFolder } = require('./helpers');

async function lib(t, rels, type = 'music') {
    const root = path.join(tempDir(), type);
    for (const rel of rels) { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); }
    const settings = tempSettings({ legacyFolderGrouping: true, localFolders: [root], folderTypes: { [root]: type } });
    const org = new LibraryOrganization({ file: path.join(settings.get('libraryDir'), 'organization.json') });
    folders.setOrganization(org); t.after(() => folders.setOrganization(null));
    await folders.search({ query: '', kind: type === 'music' ? 'audio' : type, page: 1, perPage: 100, groups: true }, { settings });
    groupByFolder(org, root);
    const st = () => org.doc.state;
    const edit = change => org.edit({ ...change, expectedRevision: org.doc.revision });
    const id = n => st().groups.find(g => g.label.value === n).id;
    const franchise = (label, names) => { edit({ action: 'create', keys: names.map(id), label }); return id(label); };
    return { org, st, edit, id, franchise, settings };
}

test('nest: several franchises at once, case-insensitive divider reuse, orders and files kept', async t => {
    const f = await lib(t, ['A/1.mp3', 'B/1.mp3', 'C/1.mp3', 'D/1.mp3']);
    const target = f.franchise('Target', ['A']);
    f.org.section(f.id('A'), 'eden', f.org.doc.revision);
    const s1 = f.franchise('Eden', ['B', 'C']), s2 = f.franchise('Other', ['D']);
    const membersBefore = new Set([...f.org.keys(f.st(), target), ...f.org.keys(f.st(), s1), ...f.org.keys(f.st(), s2)]);
    f.edit({ action: 'nest', keys: [s1, s2], targetId: target });
    const secs = f.st().sections.filter(s => s.groupId === target).map(s => s.label.value).sort();
    assert.deepEqual(secs, ['Other', 'eden'], 'existing "eden" divider reused for Eden');
    assert.deepEqual(new Set(f.org.keys(f.st(), target)), membersBefore, 'no file lost');
    for (const n of ['A', 'B', 'C']) assert.equal(f.st().sections.find(s => s.id === f.st().groups.find(g => g.id === f.id(n)).section.value).label.value, 'eden');

});

test('nest: refusals leave the document untouched', async t => {
    const f = await lib(t, ['A/1.mp3', 'B/1.mp3']);
    const target = f.franchise('T', ['A']);
    const before = JSON.stringify(f.st()), rev = f.org.doc.revision;
    for (const req of [
        { action: 'nest', keys: [f.id('B')], targetId: target },  // a set, not a franchise
        { action: 'nest', keys: [target], targetId: target },     // onto itself
        { action: 'nest', keys: [target], targetId: f.id('B') },  // onto a set
        { action: 'nest', keys: [target] },                       // no target
    ]) assert.throws(() => f.edit(req), Error, JSON.stringify(req));
    assert.equal(JSON.stringify(f.st()), before);
    assert.equal(f.org.doc.revision, rev);
});

test('nest: a franchise across divisions is refused', async t => {
    const f = await lib(t, ['A/1.mp3', 'B/1.mp3']);
    const target = f.franchise('T', ['A']);
    // a sound franchise made directly
    f.org.edit({ action: 'create', keys: [], division: 'sfx', role: 'umbrella', label: 'Sfx F', expectedRevision: f.org.doc.revision });
    const sfx = f.id('Sfx F');
    assert.throws(() => f.edit({ action: 'nest', keys: [sfx], targetId: target }), /franchise|division/i);
});

test('nest: an empty franchise becomes an empty divider and survives a reload', async t => {
    const f = await lib(t, ['A/1.mp3']);
    const target = f.franchise('T', ['A']);
    f.org.edit({ action: 'create', keys: [], division: 'music', role: 'umbrella', label: 'Empty', expectedRevision: f.org.doc.revision });
    f.edit({ action: 'nest', keys: [f.id('Empty')], targetId: target });
    const again = new LibraryOrganization({ file: f.org.store.file });
    assert.ok(again.current().state.sections.some(s => s.groupId === target && s.label.value === 'Empty'));
});

test('nest: stale revision and a preview-confirm round trip', async t => {
    const f = await lib(t, ['A/1.mp3', 'B/1.mp3']);
    const target = f.franchise('T', ['A']), src = f.franchise('S', ['B']);
    assert.throws(() => f.org.edit({ action: 'nest', keys: [src], targetId: target, expectedRevision: f.org.doc.revision - 1 }), /library changed/);
    const req = { action: 'nest', keys: [src], targetId: target, expectedRevision: f.org.doc.revision };
    f.org.edit({ ...req, confirmation: f.org.previewEdit(req).confirmation });
    assert.ok(!f.st().groups.some(g => g.id === src));
});

test('nest: grouped search after nesting shows the target with its dividers', async t => {
    const f = await lib(t, ['A/1.mp3', 'B/1.mp3']);
    const target = f.franchise('T', ['A']), src = f.franchise('S', ['B']);
    f.edit({ action: 'nest', keys: [src], targetId: target });
    const r = await folders.search({ query: '', kind: 'audio', page: 1, perPage: 100, groups: true }, { settings: f.settings });
    assert.ok(r.items.some(i => i.title === 'T'));
    assert.ok(!r.items.some(i => i.title === 'S'));
});
