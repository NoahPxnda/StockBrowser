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

test('Chunk 140: main.js registers the organization, cover and AI groups through core/ipc modules, once each', () => {
    const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    for (const name of ['organization', 'cover', 'ai']) {
        assert.ok(main.includes(`core/ipc/${name}').register(`));
    }
    const all = ['organization.js', 'cover.js', 'ai.js'].flatMap(channelsIn);
    assert.equal(new Set(all).size, all.length, 'no channel in two modules');
    for (const c of all) assert.ok(!main.includes(`ipcMain.handle('${c}'`), `${c} still registered in main.js`);
    assert.ok(all.length >= 40);
});

test('organization IPC forwards to the organizer and the edit helpers', async () => {
    const calls = [];
    const h = registered('organization', {
        organization: { overview: () => 'ov', current: () => ({ revision: 3, undo: null, state: { groups: [{ id: 'g', label: { value: 'N' }, division: 'd', role: 'r' }] } }), fixes: { count: () => 0 } },
        organizeRun: { cancel: () => calls.push('cancel'), preview: o => ['p', o], stopHere: () => { calls.push('stop'); return true; } },
        organizationEdit: fn => fn(), folderSource: {}, ungroupCard: k => ['u', k],
    });
    assert.equal(h.get('stock:organizationOverview')(), 'ov');
    assert.deepEqual(h.get('stock:organizePreview')(undefined), ['p', {}]);
    assert.equal(h.get('stock:organizeCancel')(), true);
    assert.deepEqual(calls, ['cancel']);
    assert.equal(h.get('stock:organizeStopHere')(), true);
    assert.deepEqual(calls, ['cancel', 'stop']);
    assert.deepEqual(h.get('stock:groupEditChoices')(), { revision: 3, canUndo: false, canRedo: false, groups: [{ id: 'g', name: 'N', division: 'd', role: 'r', parentId: null, sectionId: null, color: 0, hidden: false }] });
    assert.deepEqual(h.get('stock:ungroup')('k'), ['u', 'k']);
});

test('cover IPC: an empty cover search asks no source', async () => {
    const h = registered('cover', { youtube: { search() { throw new Error('no'); } }, coverCandidates() { throw new Error('no'); }, settings: {} });
    assert.deepEqual(await h.get('stock:coverSearch')('  ', 'youtube'), []);
});

test('album IPC discloses opt-in metadata and awaits the existing asynchronous apply channel', async () => {
    let done = false;
    const h = registered('organization', { organizeInfo: () => ({}), organization: { fixes: { count: () => 0 } },
        organizeRun: { apply: async opts => { await Promise.resolve(); done = true; return opts; } } });
    const info = await h.get('stock:organizeInfo')();
    assert.match(info.enrich.sent, /off by default/);
    assert.match(info.enrich.sent, /Local paths and audio bytes are never uploaded/);
    const payload = { id: 'review', picks: [{ id: 'unit', action: 'accept', fields: ['identity'] }] };
    assert.deepEqual(await h.get('stock:organizeApply')(payload), payload);
    assert.equal(done, true);
});

test('AI IPC: idle tagging preserves tags; tidy requires an explicit action', async () => {
    let tidies = 0, idle = true;
    const h = registered('ai', {
        settings: { get: () => 3 }, tags: { tidy: () => { tidies++; } },
        tagger: { vocabNames: () => [], step: async () => ({ idle }) },
    });
    await h.get('stock:aiStep')(); await h.get('stock:aiStep')();
    assert.equal(tidies, 0);
    idle = false; await h.get('stock:aiStep')(); idle = true; await h.get('stock:aiStep')();
    assert.equal(tidies, 0);
    await h.get('stock:tagTidy')(true);
    assert.equal(tidies, 1);
});

test('lifecycle IPC validates narrow payloads and reconnect returns persisted exceptions', async () => {
    const seen = [];
    const h = registered('organization', { organizeRun: {
        start: opts => { seen.push(opts); return { state: 'running' }; },
        status: opts => ({ state: 'partial', ...(opts.exceptions ? { exceptions: [{ key: 'asset', reason: 'uncertain' }] } : {}) }),
        pause: () => ({ state: 'paused' }),
    } });
    assert.deepEqual(h.get('stock:organizeStart')(), { state: 'running' });
    assert.deepEqual(seen, [{}]);
    h.get('stock:organizeStart')({ restart: true });
    assert.deepEqual(seen[1], { restart: true });
    h.get('stock:organizeStart')({ restart: true, divisions: ['music', 'video'] });
    assert.deepEqual(seen[2], { restart: true, divisions: ['music', 'video'] });
    for (const divisions of [[], ['bad'], ['music', 'music'], 'music', null]) assert.throws(() => h.get('stock:organizeStart')({ divisions }), /Invalid organization options/);
    assert.deepEqual(h.get('stock:organizeStatus')({ exceptions: true }).exceptions, [{ key: 'asset', reason: 'uncertain' }]);
    assert.equal(h.get('stock:organizePause')().state, 'paused');
    for (const bad of [null, [], { retry: 1 }, { restart: 'yes' }, { restart: true, upload: true }, { upload: true }]) assert.throws(() => h.get('stock:organizeStart')(bad), /Invalid organization options/);
    assert.throws(() => h.get('stock:organizeStatus')({ exceptions: 'yes' }), /Invalid organization options/);
    const preload = fs.readFileSync(path.join(__dirname, '../plugin/preload.js'), 'utf8');
    for (const method of ['organizeStart', 'organizeStatus', 'organizePause', 'onOrganizationStatus']) assert.ok(preload.includes(method));
});

test('Library setup IPC validates choices, authorization and revisions before forwarding', async () => {
    const calls = [];
    const librarySetup = Object.fromEntries(['start', 'status', 'pause', 'resume', 'continue', 'cancel', 'info'].map(name => [name, value => { calls.push([name, value]); return name; }]));
    const h = registered('organization', { librarySetup });
    assert.equal(h.get('stock:librarySetupInfo')(), 'info');
    assert.equal(h.get('stock:librarySetupStatus')(), 'status');
    const valid = { jobs: ['tags'], divisions: ['image'], authorization: 'a'.repeat(64), expectedRevision: 0 };
    assert.equal(h.get('stock:librarySetupStart')(valid), 'start');
    for (const bad of [null, [], {}, { ...valid, jobs: [] }, { ...valid, jobs: ['bad'] }, { ...valid, jobs: ['tags', 'tags'] },
        { ...valid, divisions: [] }, { ...valid, authorization: true }, { ...valid, restart: true }, { ...valid, expectedRevision: -1 }]) {
        assert.throws(() => h.get('stock:librarySetupStart')(bad), /Invalid Library setup/);
    }
    assert.equal(h.get('stock:librarySetupPause')({ expectedRevision: 1 }), 'pause');
    assert.equal(h.get('stock:librarySetupContinue')({ runId: 'saved', expectedRevision: 1 }), 'continue');
    assert.equal(h.get('stock:librarySetupCancel')({ runId: 'saved', expectedRevision: 1 }), 'cancel');
    assert.throws(() => h.get('stock:librarySetupCancel')({ runId: [], expectedRevision: 1 }), /Invalid Library setup/);
    assert.equal(h.get('stock:librarySetupResume')({ retry: true, authorization: 'b'.repeat(64) }), 'resume');
    assert.throws(() => h.get('stock:librarySetupResume')({ retry: 'yes' }), /Invalid Library setup/);
    assert.throws(() => h.get('stock:librarySetupStatus')({ authorize: true }), /Invalid Library setup/);
    const preload = fs.readFileSync(path.join(__dirname, '../plugin/preload.js'), 'utf8');
    const mock = fs.readFileSync(path.join(__dirname, '../plugin/js/mock-api.js'), 'utf8');
    for (const method of ['librarySetupStart', 'librarySetupStatus', 'librarySetupPause', 'librarySetupResume', 'librarySetupContinue', 'librarySetupCancel', 'librarySetupInfo', 'onLibrarySetupStatus']) {
        assert.ok(preload.includes(method), method); assert.ok(mock.includes(method), method);
    }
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
    for (const file of ['plugin/preload.js', 'plugin/js/mock-api.js']) assert.match(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), /organizationUngrouped:/);
});


test('manual choices expose saved sibling order before names, including siblings hidden by renderer filters', () => {
    const groups = [['hidden', 'Zulu', 1], ['first', 'Beta', 0], ['last', 'Alpha', undefined]].map(([id, name, order]) => ({
        id, label: { value: name }, division: 'music', role: 'set', ...(order === undefined ? {} : { order: { value: order } }),
    }));
    const h = registered('organization', { organization: { current: () => ({ revision: 4, undo: null, state: { groups } }) } });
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
