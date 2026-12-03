const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const dir = path.join(__dirname, '../plugin/core/ipc');
const channelsIn = file => [...fs.readFileSync(path.join(dir, file), 'utf8').matchAll(/'(stock:\w+)'/g)].map(m => m[1]).sort();
const registered = (name, deps) => {
    const handlers = new Map();
    require(path.join(dir, name)).register({ handle: (c, fn) => handlers.set(c, fn) }, { wrap: fn => fn, ...deps });
    return handlers;
};

test('Chunk 140: main.js registers the organization, cover and tag groups through core/ipc modules, once each', () => {
    const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    for (const name of ['organization', 'cover', 'tags']) {
        assert.ok(main.includes(`core/ipc/${name}').register(`));
    }
    const all = ['organization.js', 'cover.js', 'tags.js'].flatMap(channelsIn);
    assert.equal(new Set(all).size, all.length, 'no channel in two modules');
    for (const c of all) assert.ok(!main.includes(`ipcMain.handle('${c}'`), `${c} still registered in main.js`);
    assert.ok(all.length >= 25);
});

test('organization IPC forwards to the edit helpers', async () => {
    const h = registered('organization', {
        organization: { overview: () => 'ov', current: () => ({ revision: 3, undo: null, state: { groups: [{ id: 'g', label: { value: 'N' }, division: 'd', role: 'r' }], sections: [] } }) },
        organizationEdit: fn => fn(), folderSource: {}, ungroupCard: k => ['u', k],
    });
    assert.equal(h.get('stock:organizationOverview')(), 'ov');
    assert.deepEqual(h.get('stock:groupEditChoices')(), { revision: 3, canUndo: false, canRedo: false, groups: [{ id: 'g', name: 'N', division: 'd', role: 'r', parentId: null, sectionId: null, color: 0, hidden: false }], sections: [] });
    assert.deepEqual(h.get('stock:ungroup')('k'), ['u', 'k']);
    for (const dead of ['setFranchise', 'setSection', 'renameSection', 'removeSection', 'groupNames']) assert.equal(h.has('stock:' + dead), false, dead);
});

test('cover IPC: an empty cover search asks no source', async () => {
    const h = registered('cover', { youtube: { search() { throw new Error('no'); } }, coverCandidates() { throw new Error('no'); }, settings: {} });
    assert.deepEqual(await h.get('stock:coverSearch')('  ', 'youtube'), []);
});

test('cover IPC: album and music franchise choices ask the album services without waiting for track tags', async () => {
    const asked = [];
    const groups = {
        a: { title: 'Sheep Raider', group: { type: 'album', album: 'Sheep Raider', artist: 'Kai', first: 'a.mp3' } },
        f: { title: 'Looney Tunes', group: { type: 'franchise', division: 'music', album: 'First Disc', artist: '', first: 'b.mp3' } },
    };
    const h = registered('cover', {
        assetFor: k => groups[k],
        localMedia: { tags: () => new Promise(() => {}) }, // a busy ffmpeg queue
        coverCandidates: async q => { asked.push(q); return []; },
    });
    await h.get('stock:coverChoices')('a');
    await h.get('stock:coverChoices')('f');
    assert.deepEqual(asked, [{ album: 'Sheep Raider', artist: 'Kai' }, { album: 'Looney Tunes', artist: '' }]);
});

test('manual Library IPC exposes bounded Ungrouped query and validates mutations through the store', () => {
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const { tempDir } = require('./helpers');
    const org = new LibraryOrganization({ file: path.join(tempDir(), 'organization.json') });
    org.store.reconcile({ inventory: [], groups: [], groupOverrides: {}, coverOverrides: {} });
    org.current();
    let remembered;
    const h = registered('organization', { organization: org, organizationEdit: fn => fn(), remember: items => { remembered = items; } });
    h.get('stock:editGroups')({ action: 'create', division: 'image', role: 'set', label: 'Empty', expectedRevision: 0 });
    assert.equal(h.get('stock:organizationUngrouped')({ division: 'image' }).total, 0);
    assert.deepEqual(remembered, []);
    for (const bad of [null, [], { action: 'create', division: 'music', role: 'set', label: {} }, { action: 'move', keys: [{}] }, { action: 'rename', keys: ['g'], label: 'X', expectedRevision: '1' }, { action: 'create', division: 'music', role: 'set', label: 'X', upload: true }]) assert.throws(() => h.get('stock:editGroups')(bad));
    assert.throws(() => h.get('stock:organizationUngrouped')({ division: 'image', limit: 20001 }), /not valid/);
    for (const file of ['plugin/preload.js', 'plugin/js/mock-api.js']) for (const name of [/organizationUngrouped:/, /organizationTree:/]) assert.match(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), name);
    assert.equal(h.get('stock:organizationTree')({ division: 'image' }).loose[0].name, 'Empty');
});


test('manual choices expose saved sibling order before names, including siblings hidden by renderer filters', () => {
    const groups = [['hidden', 'Zulu', 1], ['first', 'Beta', 0], ['last', 'Alpha', undefined]].map(([id, name, order]) => ({
        id, label: { value: name }, division: 'music', role: 'umbrella', ...(order === undefined ? {} : { order: { value: order } }),
    }));
    const h = registered('organization', { organization: { current: () => ({ revision: 4, undo: null, state: { groups, sections: [] } }) } });
    assert.deepEqual(h.get('stock:groupEditChoices')().groups.map(g => g.id), ['first', 'hidden', 'last']);
});

test('review IPC exposes previews, coordinates edits and validates optional cover revisions', () => {
    const seen = [];
    const h = registered('organization', { organization: {
        previewEdit: edit => { seen.push('preview'); return edit; },
        edit: edit => { seen.push('edit'); return edit; },
        undo: revision => revision,
    }, organizationEdit: action => { seen.push('pause'); return action(); } });
    const edit = { action: 'dissolve', keys: ['id'], expectedRevision: 4 };
    assert.deepEqual(h.get('stock:previewGroupEdit')(edit), edit);
    assert.deepEqual(h.get('stock:editGroups')(edit), edit);
    assert.deepEqual(seen, ['preview', 'pause', 'edit']);
    const cover = registered('cover', { setGroupCover: (...args) => args });
    assert.deepEqual(cover.get('stock:setCover')('id', 'clear', null, 4), ['id', 'clear', null, 4]);
    for (const revision of [-1, '4', null, 1.2]) assert.throws(() => cover.get('stock:setCover')('id', 'clear', null, revision), /out of date/);
});

test('a combine through editGroups is one draft step labelled Combined, and a preview ends first', () => {
    const calls = [];
    const draft = { draft: () => ({}), group: (run, options) => { calls.push(['group', options?.label]); return run(); }, endPreview: () => calls.push(['endPreview']) };
    const h = registered('organization', { organization: { edit: edit => { calls.push(['edit']); return edit; }, editSections: () => { calls.push(['sections']); } }, organizationEdit: fn => fn(), draft });
    h.get('stock:editGroups')({ action: 'disc', keys: ['a', 'b'], targetId: 'c', expectedRevision: 1 });
    assert.deepEqual(calls, [['endPreview'], ['group', 'Combined 3 groups'], ['edit']]);
    calls.length = 0;
    h.get('stock:editSections')({ action: 'create', groupId: 'g', label: 'x', expectedRevision: 1 });
    assert.deepEqual(calls, [['endPreview'], ['sections']]);
});

test('editSteps makes one draft step and refuses a stale revision, no draft and drop', () => {
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const { openDraft } = require('../plugin/core/organizationdraft');
    const { personalAlbum } = require('../plugin/core/organization');
    const { tempDir } = require('./helpers');
    const home = tempDir(), real = new LibraryOrganization({ file: path.join(home, 'organization.json') });
    const key = 'folders:file:a';
    real.store.reconcile({ soundKeys: new Set(), inventory: [{ key, kind: 'audio', division: 'music', title: 'a', path: path.join(home, 'a.mp3') }], groups: [], groupOverrides: {}, coverOverrides: {} });
    real.edit({ action: 'create', keys: [key], label: 'Mine', expectedRevision: real.current().revision });
    real.change(s => { s.groups[0].albumRejections = { value: [], origin: 'manual' }; }, real.current().revision);
    const d = openDraft(real);
    const handlers = open => registered('organization', { organization: open ? d.org : real, organizationEdit: fn => fn(), draft: { group: (run, options) => { if (!open) throw new Error('Open Edit library first.'); return d.group(run, options); }, state: () => ({ revision: d.org.current().revision, changes: d.steps(), touched: d.last(), ...d.labels() }) } });
    const run = handlers(true).get('stock:editSteps');
    assert.ok(personalAlbum(d.org.current().state.groups[0]), 'fixture is a personal album');
    const revision = () => d.org.current().revision;
    const steps = [{ edit: { action: 'create', division: 'music', role: 'set', label: 'New' } }, { edit: { action: 'remove', keys: [key] } }];
    assert.throws(() => run(steps, { revision: revision() - 1 }), /library changed/);
    assert.throws(() => run([{ edit: { action: 'drop' } }], { revision: revision() }), /not valid/);
    assert.throws(() => run([], { revision: revision() }), /not valid/);
    assert.throws(() => handlers(false).get('stock:editSteps')(steps, { revision: real.current().revision }), /Edit library/);
    assert.equal(d.steps(), 0);
    const { created, ...after } = run(steps, { revision: revision(), label: 'Two things' });
    assert.equal(created.length, 1);
    // The panel keeps its own copy of the draft's numbers, so it needs no second read after an edit.
    assert.deepEqual([after.revision, after.changes, after.undo, after.touched.ids.includes(created[0]), after.canUndo, after.canRedo], [revision(), 1, 'Two things', true, true, false]);
    assert.equal(d.steps(), 1);
    assert.equal(d.labels().undo, 'Two things');
    for (const file of ['plugin/preload.js', 'plugin/js/mock-api.js']) assert.match(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), /editSteps:/);
});

test('Chunk 265: a preview shows each drop menu entry and leaves the draft untouched', () => {
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const { openDraft } = require('../plugin/core/organizationdraft');
    const { draftSlot } = require('../plugin/core/draftslot');
    const { runSteps } = require(path.join(dir, 'organization.js'));
    const { resolveDrop } = require('../plugin/core/editdrop');
    const { tempDir } = require('./helpers');
    const real = new LibraryOrganization({ file: path.join(tempDir(), 'organization.json') });
    real.store.reconcile({ soundKeys: new Set(), inventory: [], groups: [], groupOverrides: {}, coverOverrides: {} });
    const add = (label, role, parentId = null) => real.edit({ action: 'create', keys: [], division: 'music', role, label, parentId, expectedRevision: real.current().revision });
    add('Zelda', 'umbrella'); add('Mario', 'umbrella'); add('Alpha', 'set'); add('Beta', 'set');
    const id = name => real.current().state.groups.find(g => g.label.value === name).id;
    add('Inside', 'set', id('Zelda'));
    let current;
    const slot = draftSlot({ open: () => openDraft(real), run: runSteps, use: org => { current = org; } });
    slot.open();
    const org = new Proxy({}, { get: (_, k) => { const o = slot.org() || real, v = o[k]; return typeof v === 'function' ? v.bind(o) : v; } });
    const h = registered('organization', { organization: org, organizationEdit: fn => fn(), draft: slot });
    const choices = () => h.get('stock:groupEditChoices')();
    h.get('stock:editSteps')([{ edit: { action: 'details', keys: [id('Alpha')], color: 2 } }], { revision: choices().revision, label: 'Coloured' });
    const snapshot = () => { const d = slot.draft(); return structuredClone({ state: d.org.current().state, steps: d.steps(), labels: d.labels(), revision: d.org.current().revision }); };
    const ctx = () => ({ division: 'music', ...choices(), counts: new Map(), members: () => [] });
    const entries = [
        ...resolveDrop(ctx(), { k: 'g', ids: [id('Alpha')] }, { type: 'group', zone: 'on', g: id('Beta') }).menu,
        ...resolveDrop(ctx(), { k: 'g', ids: [id('Alpha')] }, { type: 'group', zone: 'on', g: id('Inside') }).menu,
        ...resolveDrop(ctx(), { k: 'f', ids: [id('Zelda')] }, { type: 'fr', zone: 'on', f: id('Mario') }).menu,
    ];
    assert.equal(entries.length, 6);
    for (const entry of entries) {
        const before = snapshot(), shown = choices();
        const { touched } = h.get('stock:draftPreview')(entry.steps);
        assert.ok(touched.ids.length, entry.label);
        assert.notDeepEqual([choices().groups, choices().sections], [shown.groups, shown.sections], entry.label);
        h.get('stock:draftPreviewEnd')();
        assert.deepEqual(snapshot(), before, entry.label);
        assert.deepEqual(choices(), shown, entry.label);
    }
    h.get('stock:draftPreview')(entries[0].steps);
    h.get('stock:editSteps')([{ edit: { action: 'details', keys: [id('Beta')], color: 3 } }], { revision: slot.draft().org.current().revision });
    assert.equal(current, slot.draft().org, 'editing ends the preview');
    assert.equal(slot.draft().steps(), 2);
    assert.ok(choices().groups.some(g => g.id === id('Alpha')));
    assert.throws(() => h.get('stock:draftPreview')([{ edit: { action: 'drop' } }]), /not valid/);
    slot.discard();
    assert.throws(() => h.get('stock:draftPreview')(entries[0].steps), /Edit library/);
    for (const file of ['plugin/preload.js', 'plugin/js/mock-api.js']) for (const name of [/draftPreview:/, /draftPreviewEnd:/]) assert.match(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), name);
});

test('Chunk 265: a divider moves to another franchise with what sits under it', () => {
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const { tempDir } = require('./helpers');
    const org = new LibraryOrganization({ file: path.join(tempDir(), 'organization.json') });
    org.store.reconcile({ soundKeys: new Set(), inventory: [], groups: [], groupOverrides: {}, coverOverrides: {} });
    const rev = () => org.current().revision, state = () => org.current().state;
    const add = (label, role, parentId = null) => org.edit({ action: 'create', keys: [], division: 'music', role, label, parentId, expectedRevision: rev() });
    add('Zelda', 'umbrella'); add('Mario', 'umbrella');
    const id = name => state().groups.find(g => g.label.value === name).id;
    add('Inside', 'set', id('Zelda'));
    for (const [owner, label] of [['Zelda', 'Early'], ['Mario', 'Kart']]) org.editSections({ action: 'create', groupId: id(owner), label, expectedRevision: rev() });
    const sec = name => state().sections.find(s => s.label.value === name);
    org.edit({ action: 'move', keys: [id('Inside')], targetId: id('Zelda'), sectionId: sec('Early').id, expectedRevision: rev() });
    org.editSections({ action: 'moveSection', groupId: id('Zelda'), sectionId: sec('Early').id, destinationId: id('Mario'), before: sec('Kart').id, expectedRevision: rev() });
    assert.equal(sec('Early').groupId, id('Mario'));
    assert.ok(sec('Early').order.value < sec('Kart').order.value);
    const moved = state().groups.find(g => g.id === id('Inside'));
    assert.deepEqual([moved.parent.value, moved.section.value], [id('Mario'), sec('Early').id]);
    assert.throws(() => org.editSections({ action: 'moveSection', groupId: id('Mario'), sectionId: sec('Early').id, destinationId: id('Mario'), expectedRevision: rev() }), /franchise/);
});

test('Chunk 278: afterSave runs once after a save with the saved result, never on discard', async () => {
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const { openDraft } = require('../plugin/core/organizationdraft');
    const { draftSlot } = require('../plugin/core/draftslot');
    const { tempDir } = require('./helpers');
    const real = new LibraryOrganization({ file: path.join(tempDir(), 'organization.json') });
    real.store.reconcile({ soundKeys: new Set(), inventory: [], groups: [], groupOverrides: {}, coverOverrides: {} });
    const seen = [];
    const slot = draftSlot({ open: () => openDraft(real), run: () => {}, use: () => {}, afterSave: async saved => { seen.push(saved); return { moved: 1 }; } });
    slot.open();
    slot.group(() => slot.org().edit({ action: 'create', keys: [], division: 'music', role: 'set', label: 'X', expectedRevision: slot.org().current().revision }));
    slot.discard();
    assert.equal(seen.length, 0);
    slot.open();
    slot.group(() => slot.org().edit({ action: 'create', keys: [], division: 'music', role: 'set', label: 'Y', expectedRevision: slot.org().current().revision }));
    const saved = await slot.save();
    assert.equal(seen.length, 1);
    assert.equal(seen[0].changes, 1);
    assert.equal(saved.moved, 1);
    assert.equal(saved.changes, 1);
});
