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
    assert.throws(() => h.get('stock:organizationUngrouped')({ division: 'image', limit: 10000 }), /Invalid/);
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
    for (const revision of [-1, '4', null, 1.2]) assert.throws(() => cover.get('stock:setCover')('id', 'clear', null, revision), /revision/);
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
    const handlers = open => registered('organization', { organization: open ? d.org : real, organizationEdit: fn => fn(), draft: { group: (run, options) => { if (!open) throw new Error('Open Edit library first.'); return d.group(run, options); } } });
    const run = handlers(true).get('stock:editSteps');
    assert.ok(personalAlbum(d.org.current().state.groups[0]), 'fixture is a personal album');
    const revision = () => d.org.current().revision;
    const steps = [{ edit: { action: 'create', division: 'music', role: 'set', label: 'New' } }, { edit: { action: 'remove', keys: [key] } }];
    assert.throws(() => run(steps, { revision: revision() - 1 }), /Stale/);
    assert.throws(() => run([{ edit: { action: 'drop' } }], { revision: revision() }), /Invalid/);
    assert.throws(() => run([], { revision: revision() }), /Invalid/);
    assert.throws(() => handlers(false).get('stock:editSteps')(steps, { revision: real.current().revision }), /Edit library/);
    assert.equal(d.steps(), 0);
    const { created } = run(steps, { revision: revision(), label: 'Two things' });
    assert.equal(created.length, 1);
    assert.equal(d.steps(), 1);
    assert.equal(d.labels().undo, 'Two things');
    for (const file of ['plugin/preload.js', 'plugin/js/mock-api.js']) assert.match(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), /editSteps:/);
});
