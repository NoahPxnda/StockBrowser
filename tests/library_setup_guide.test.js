const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { tempDir, tempSettings } = require('./helpers');
const { Tags } = require('../plugin/core/tags');
const { createLibrarySetup, registeredRoots } = require('../plugin/core/librarysetup');
const { digest } = require('../plugin/core/organizationjobs');
function fixture() {
    const dir = tempDir(), settings = tempSettings({ libraryDir: path.join(dir, 'downloads'), localFolders: [path.join(dir, 'footage')], aiTagMinFiles: '3' });
    const roots = registeredRoots(settings);
    const rows = [{ key: 'folders:fixture1', fingerprint: digest('one'), filename: 'One.mp4' }, { key: 'folders:fixture2', fingerprint: digest('two'), filename: 'Two.mp4' }];
    const setup = createLibrarySetup({ file: path.join(dir, 'setup.json'), settings,
        inventory: async (divisions, pool) => divisions.includes('video') ? rows.filter((r, i) => !pool || pool.roots.includes(roots[i].id)) : [],
        adapters: { tags: { info: () => ({ available: true, sent: 'fixture', recipients: [] }) } } });
    const selected = { mode: 'automatic', pools: { video: { roots: [roots[0].id], jobs: ['tags'], future: false, organisation: {}, tagging: { minFiles: '2' } } } };
    return { dir, settings, setup, selected, rows, roots };
}

test('guide info reports every registered root count while maintenance scope stays exact and read-only', async () => {
    const f = fixture(), info = await f.setup.prepareInfo(f.selected), scope = await f.setup.scope(f.selected);
    assert.equal(info.poolCounts.video, 1);
    assert.equal(info.rootCounts.video[f.roots[0].id], 1);
    assert.equal(info.rootCounts.video[f.roots[1].id], 1);
    assert.deepEqual(scope.keys, ['folders:fixture1']);
    assert.equal(f.setup.status().runId, '');
    await assert.rejects(f.setup.scope({ ...f.selected, pools: { video: { ...f.selected.pools.video, roots: [] } } }), /Invalid/);
});

test('scoped tidy and retag preserve other pools, manual tags and removals; changed previews cannot apply', async () => {
    const f = fixture(), tags = new Tags(f.settings), handlers = new Map();
    tags.mutate(d => { d.items = {
        'folders:fixture1': { ai: ['Rare'], own: ['My singleton'], removed: ['excluded'], sig: 'old' },
        'folders:fixture2': { ai: ['Other pool'], own: ['Other manual'], removed: ['other excluded'], sig: 'other' },
    }; });
    require('../plugin/core/ipc/ai').register({ handle: (id, fn) => handlers.set(id, fn) }, {
        settings: f.settings, tags, tagger: { vocabNames: () => [], refresh() {} }, librarySetup: f.setup, wrap: fn => fn,
    });
    const maintenance = handlers.get('stock:librarySetupMaintenance');
    const request = { choices: f.selected, action: 'tidy', apply: false };
    const before = structuredClone(tags.read()), preview = await maintenance(request);
    assert.equal(preview.files, 1); assert.equal(preview.removed, 1); assert.deepEqual(tags.read(), before);
    await assert.rejects(maintenance({ ...request, apply: true, confirmation: 'forged' }), /Preview/);
    tags.add('folders:fixture1', 'New manual');
    await assert.rejects(maintenance({ ...request, apply: true, confirmation: preview.confirmation }), /changed/);
    const current = await maintenance(request);
    await maintenance({ ...request, apply: true, confirmation: current.confirmation });
    assert.deepEqual(tags.read().items['folders:fixture2'], before.items['folders:fixture2']);
    assert.deepEqual(tags.read().items['folders:fixture1'].removed, ['excluded']);
    assert.deepEqual(tags.read().items['folders:fixture1'].own, ['My singleton', 'New manual']);
    assert.deepEqual(tags.read().items['folders:fixture1'].ai, []);
    const retag = await maintenance({ ...request, action: 'retag' });
    await maintenance({ ...request, action: 'retag', apply: true, confirmation: retag.confirmation });
    assert.equal(tags.read().items['folders:fixture1'].sig, undefined);
    assert.deepEqual(tags.read().items['folders:fixture1'].removed, ['excluded']);
    assert.equal(tags.read().items['folders:fixture2'].sig, 'other');
    await assert.rejects(maintenance({ ...request, action: 'reset' }), /Invalid/);
    await assert.rejects(maintenance({ ...request, choices: { jobs: ['tags'], divisions: ['video'] } }), /exact media pool/);
});

test('AI-owned rebuild preview clears no manual decisions or exclusions and remains undoable after reload', async () => {
    const f = fixture(), { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const org = new LibraryOrganization({ file: path.join(f.dir, 'organization.json') });
    const assets = f.rows.map(r => ({ key: r.key, source: 'folders', kind: 'video', division: 'video', path: path.join(f.dir, r.filename) }));
    org.store.reconcile({ inventory: assets, groups: [], groupOverrides: {}, coverOverrides: {} });
    org.inventory = new Map(assets.map(a => [a.key, a]));
    org.current();
    org.change(s => {
        const ai = org.target(s, 'AI group', 'video', 'set', 'ai');
        const manual = org.target(s, 'My group', 'video', 'set', 'manual');
        s.placements[0].groupId = { value: ai.id, origin: 'ai' };
        s.placements[1].groupId = { value: manual.id, origin: 'manual' };
    });
    const before = structuredClone(org.current().state), handlers = new Map();
    require('../plugin/core/ipc/organization').register({ handle: (id, fn) => handlers.set(id, fn) }, { organization: org, librarySetup: f.setup, wrap: fn => fn, organizationEdit: fn => fn() });
    const rebuild = handlers.get('stock:librarySetupRebuild');
    assert.equal(typeof rebuild, 'function');
    const selected = { ...f.selected, pools: { video: { ...f.selected.pools.video, roots: f.roots.map(r => r.id) } } };
    const preview = await rebuild({ choices: selected, apply: false });
    assert.deepEqual(org.current().state, before);
    await assert.rejects(rebuild({ choices: selected, apply: true, confirmation: 'forged' }), /Preview/);
    await rebuild({ choices: selected, apply: true, confirmation: preview.confirmation });
    const after = org.current().state;
    assert.equal(after.placements[0].groupId.value, null);
    assert.equal(after.placements[0].groupId.origin, 'ai');
    assert.deepEqual(after.placements[1], before.placements[1]);
    assert.deepEqual(after.exclusions, before.exclusions);
    const reloaded = new LibraryOrganization({ file: org.store.file });
    reloaded.undo(reloaded.current().revision);
    assert.deepEqual(reloaded.current().state, before);
});
