const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { tempDir, tempSettings } = require('./helpers');
const { digest } = require('../plugin/core/organizationjobs');
const { createLibrarySetup } = require('../plugin/core/librarysetup');

const done = { state: 'completed', total: 1, processed: 1, exceptions: 0 };
function fixture() {
    const settings = tempSettings(), file = path.join(tempDir(), 'setup.json'), calls = [];
    const options = { settings, file, inventory: async (divisions, pool) => divisions.map(division => ({
        key: `${division}-${pool?.roots?.[0] || 'all'}`, fingerprint: digest(division), filename: `${division}.jpg`
    })), adapters: Object.fromEntries(['organise', 'details', 'tags'].map(job => [job, {
        run: async ctx => { calls.push({ job, division: ctx.divisions[0], keys: ctx.inventory.map(i => i.key), id: ctx.runId, owner: ctx.ownerId, options: ctx.options }); return done; }
    }])) };
    return { options, calls, settings, file, setup: createLibrarySetup(options) };
}
const selection = mode => ({ mode, pools: {
    music: { roots: ['music-root'], jobs: ['details', 'tags'], future: true, tagging: { detail: 'few' } },
    video: { roots: ['video-root'], jobs: ['organise', 'details'] },
    image: { roots: ['image-root'], jobs: ['tags'] }
} });
const start = (setup, selected) => setup.start({ ...selected, authorization: setup.info(selected).authorization });

test('media-first segments freeze exact per-pool keys, options and separate execution identities', async () => {
    const f = fixture();
    await start(f.setup, selection('automatic')); await f.setup.whenIdle();
    assert.deepEqual(f.calls.map(c => [c.division, c.job]), [
        ['video', 'organise'], ['video', 'details'], ['image', 'tags'], ['music', 'details'], ['music', 'tags']
    ]);
    for (const call of f.calls) { assert.deepEqual(call.keys, [`${call.division}-${call.division}-root`]); assert.equal(call.owner, f.setup.status().runId); }
    assert.equal(new Set(f.calls.map(c => c.id)).size, 5);
    assert.equal(f.calls.at(-1).options.tagging.detail, 'few');
    assert.equal(f.setup.status().percent, 100);
});

test('guided review survives reload, rejects stale continuation and never dispatches from Resume', async () => {
    const f = fixture(); await start(f.setup, selection('guided')); await f.setup.whenIdle();
    assert.equal(f.setup.status().state, 'review'); assert.equal(f.calls.length, 2);
    const saved = f.setup.status(); const next = createLibrarySetup(f.options);
    await next.resume(); await next.whenIdle(); assert.equal(f.calls.length, 2);
    await assert.rejects(next.continue({ runId: 'wrong', expectedRevision: saved.revision }), /identity/);
    await next.continue({ runId: saved.runId, expectedRevision: saved.revision }); await next.whenIdle();
    assert.equal(f.calls.length, 3); assert.equal(next.status().state, 'review');
    await assert.rejects(next.continue({ runId: saved.runId, expectedRevision: saved.revision }), /revision/);
});

test('Cancel settles current work, exposes review, releases ownership and never resumes after reload', async () => {
    const f = fixture(); let resolve;
    f.options.adapters.organise.run = async ctx => { f.calls.push(ctx.runId); return new Promise(r => { resolve = r; }); };
    const releases = []; f.options.adapters.organise.release = id => releases.push(id);
    await start(f.setup, selection('automatic')); await new Promise(setImmediate);
    const saved = f.setup.status(); f.setup.cancel({ runId: saved.runId, expectedRevision: saved.revision });
    resolve(done); await f.setup.whenIdle();
    assert.equal(f.setup.status().state, 'cancelled'); assert.equal(f.setup.status().reviewAvailable, true);
    assert.deepEqual(releases, [saved.runId]);
    const next = createLibrarySetup(f.options); await next.resume(); await next.discover();
    assert.equal(next.status().state, 'cancelled'); assert.equal(f.calls.length, 1);
    assert.equal(JSON.parse(fs.readFileSync(f.file)).state, 'cancelled');
});

test('legacy active journals retain mixed job order and original bytes are backed up on a new run', async () => {
    const f = fixture(), selected = { jobs: ['organise', 'details', 'tags'], divisions: ['video', 'music', 'image'] };
    await start(f.setup, selected); await f.setup.whenIdle();
    const doc = JSON.parse(fs.readFileSync(f.file));
    delete doc.selection; delete doc.poolInventory; doc.version = 1; doc.cursor = 0; doc.state = 'running';
    doc.stages = doc.jobs.map(id => ({ id, state: 'running', checkpoint: 'settled', total: 0, processed: 0, exceptions: 0 }));
    const raw = JSON.stringify(doc, null, 2) + '\n'; fs.writeFileSync(f.file, raw);
    f.calls.length = 0;
    for (const job of selected.jobs) f.options.adapters[job].recover = async ctx => {
        assert.equal(ctx.runId, doc.runId); assert.deepEqual(ctx.divisions, selected.divisions);
        f.calls.push(job); return done;
    };
    const next = createLibrarySetup(f.options);
    assert.equal(next.status().legacy, true); assert.equal(next.status().division, null);
    assert.equal(fs.readFileSync(f.file, 'utf8'), raw);
    await next.resume(); await next.whenIdle(); assert.deepEqual(f.calls, selected.jobs);
    assert.equal(JSON.parse(fs.readFileSync(f.file)).version, 1);
    const completedBytes = fs.readFileSync(f.file);
    await start(next, selection('automatic')); await next.whenIdle();
    assert.deepEqual(fs.readFileSync(`${f.file}.v1-${digest(doc.runId)}.bak`), completedBytes);
    assert.equal(JSON.parse(fs.readFileSync(f.file)).version, 2);
});

test('empty pools dispatch nothing and invalid choices cannot authorize work', async () => {
    const f = fixture(); const inventory = f.options.inventory;
    f.options.inventory = async (divisions, pool) => divisions[0] === 'video' ? [] : inventory(divisions, pool);
    f.setup = createLibrarySetup(f.options);
    await start(f.setup, selection('automatic')); await f.setup.whenIdle();
    assert.deepEqual(f.calls.map(c => c.division), ['image', 'music', 'music']);
    for (const pools of [{}, { image: { roots: ['x'], jobs: [] } }, { image: { roots: ['C:\\private'], jobs: ['tags'] } },
        { image: { roots: ['x'], jobs: ['details'] } }, { video: { roots: ['x'], jobs: ['tags'], tagging: { minFiles: '1' } } }]) {
        assert.throws(() => f.setup.info({ pools }), /Invalid Library setup/);
    }
});

test('progress uses host inventory filenames and rejects response text or out-of-scope keys', async () => {
    const f = fixture();
    f.options.adapters.organise.run = async ctx => {
        ctx.progressTo({ total: 1, processed: 0, exceptions: 0, phase: 'preparation', key: ctx.inventory[0].key });
        assert.equal(f.setup.status().percent, 0); assert.equal(f.setup.status().filename, 'video.jpg');
        assert.throws(() => ctx.progressTo({ total: 1, processed: 0, exceptions: 0, key: 'outside' }), /Invalid/);
        assert.throws(() => ctx.progressTo({ total: 1, processed: 0, exceptions: 0, phase: 'raw response' }), /Invalid/);
        return done;
    };
    await start(f.setup, selection('automatic')); await f.setup.whenIdle();
    assert.equal(f.setup.status().percent, 100);
});

test('guided later changes need fresh consent and cannot rewrite completed scope', async () => {
    const f = fixture(); await start(f.setup, selection('guided')); await f.setup.whenIdle();
    const choices = selection('guided'); choices.pools.image.roots = ['other-images']; choices.pools.image.tagging = { detail: 'lots' };
    let status = f.setup.status();
    await assert.rejects(f.setup.continue({ runId: status.runId, expectedRevision: status.revision, choices }), /authorization/);
    assert.equal(f.calls.length, 2);
    await f.setup.continue({ runId: status.runId, expectedRevision: status.revision, choices, authorization: f.setup.info(choices).authorization });
    await f.setup.whenIdle(); assert.deepEqual(f.calls[2].keys, ['image-other-images']);
    status = f.setup.status(); choices.pools.video.roots = ['changed-completed-root'];
    await assert.rejects(f.setup.continue({ runId: status.runId, expectedRevision: status.revision, choices,
        authorization: f.setup.info(choices).authorization }), /completed/);
});

test('future arrivals wait through guided review and only opted-in pools enter the next epoch', async () => {
    const f = fixture(), initial = f.options.inventory;
    let later = false;
    f.options.inventory = async (divisions, pool) => {
        const rows = await initial(divisions, pool);
        return later ? [...rows, { key: `${divisions[0]}-later`, fingerprint: digest('later') }] : rows;
    };
    f.setup = createLibrarySetup(f.options);
    await start(f.setup, selection('guided')); await f.setup.whenIdle();
    later = true; await f.setup.discover();
    assert.equal(f.setup.status().total, 3); assert.equal(f.calls.length, 2);
    for (let i = 0; i < 2; i++) {
        const status = f.setup.status();
        await f.setup.continue({ runId: status.runId, expectedRevision: status.revision }); await f.setup.whenIdle();
    }
    // The next epoch includes only Music; empty pools cannot produce a review hold.
    assert.deepEqual(f.calls.slice(5).map(c => [c.division, c.keys]), [['music', ['music-later']], ['music', ['music-later']]]);
    assert.match(f.setup.status().state, /^completed/);
    const count = f.calls.length; await f.setup.discover(); await f.setup.whenIdle(); assert.equal(f.calls.length, count);
});

test('registered roots and real media classification exclude other folders and file types', async () => {
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const { createOrganizeRun } = require('../plugin/core/organizerun');
    const { registeredRoots } = require('../plugin/core/librarysetup');
    const folders = require('../plugin/core/sources/folders');
    const dir = tempDir(), a = path.join(dir, 'a'), b = path.join(dir, 'b');
    fs.mkdirSync(a); fs.mkdirSync(b);
    const settings = tempSettings({ localFolders: [a, b] });
    const files = [[a, 'one.jpg', 'image'], [a, 'two.mp4', 'video'], [b, 'other.jpg', 'image']].map(([root, name, kind]) => {
        const file = { path: path.join(root, name), top: root, root, name, rel: name, kind }; fs.writeFileSync(file.path, name); return file;
    });
    const before = files.map(f => fs.readFileSync(f.path));
    const organization = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    organization.refresh(files, settings, [], f => folders.asset(f, f.kind));
    const manual = structuredClone(organization.current().state);
    const run = createOrganizeRun({ settings, organization });
    const root = registeredRoots(settings).find(r => r.path === a).id;
    const rows = run.setupInventory(['image'], { roots: [root] });
    assert.deepEqual(rows.map(r => r.key), [folders.fileKey(files[0])]);
    assert.equal(rows[0].filename, 'one.jpg');
    assert.throws(() => run.setupInventory(['image'], { roots: ['unregistered'] }), /registered root/);
    assert.deepEqual(organization.current().state, manual);
    assert.deepEqual(files.map(f => fs.readFileSync(f.path)), before);
});


test('Chunk 198: images in a Video-typed folder stay out of the Images pool, as the tagger skips them', async () => {
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const { createOrganizeRun } = require('../plugin/core/organizerun');
    const folders = require('../plugin/core/sources/folders');
    const dir = tempDir(), v = path.join(dir, 'broll'), auto = path.join(dir, 'mixed');
    fs.mkdirSync(v); fs.mkdirSync(auto);
    const settings = tempSettings({ localFolders: [v, auto], folderTypes: { [v]: 'video' } });
    const files = [[v, 'still.png', 'image'], [v, 'clip.mp4', 'video'], [auto, 'photo.png', 'image']].map(([root, name, kind]) => {
        const file = { path: path.join(root, name), top: root, root, name, rel: name, kind }; fs.writeFileSync(file.path, name); return file;
    });
    const organization = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    organization.refresh(files, settings, [], f => folders.asset(f, f.kind));
    const run = createOrganizeRun({ settings, organization });
    assert.deepEqual(run.setupInventory(['image']).map(r => r.filename), ['photo.png']);
    assert.deepEqual(run.setupInventory(['video']).map(r => r.filename), ['clip.mp4']);
});
test('cost preview counts only each pool selected job keys and dispatches no work', async () => {
    const f = fixture(), previews = [];
    for (const job of ['organise', 'details', 'tags']) f.options.adapters[job].prepare = async ctx => {
        previews.push([job, ctx.divisions[0], ctx.inventory.map(i => i.key)]);
        return { total: ctx.inventory.length, usd: null };
    };
    const info = await f.setup.prepareInfo(selection('automatic'));
    assert.equal(info.estimates.organise.total, 1); assert.equal(info.estimates.details.total, 2); assert.equal(info.estimates.tags.total, 2);
    assert.deepEqual(previews.filter(p => p[0] === 'tags').map(p => p[1]), ['image', 'music']);
    assert.equal(f.calls.length, 0); assert.equal(fs.existsSync(f.file), false);
});

for (const job of ['organise', 'details', 'tags']) test(`Cancel during ${job} survives reopen and keeps successors stopped`, async () => {
    const f = fixture(); let resolve;
    f.options.adapters[job].run = async () => new Promise(r => { resolve = r; });
    const selected = { pools: { video: { roots: ['video-root'], jobs: ['organise', 'details', 'tags'] }, image: { roots: ['image-root'], jobs: ['tags'] } } };
    await start(f.setup, selected); await new Promise(setImmediate);
    const status = f.setup.status(); f.setup.cancel({ runId: status.runId, expectedRevision: status.revision });
    const raw = fs.readFileSync(f.file);
    const live = createLibrarySetup(f.options);
    assert.equal(live.status().reason, 'conflict'); assert.deepEqual(fs.readFileSync(f.file), raw);
    resolve(done); await f.setup.whenIdle();
    const next = createLibrarySetup(f.options); await next.resume(); await next.discover();
    assert.equal(next.status().state, 'cancelled'); assert.equal(f.calls.length, ['organise', 'details', 'tags'].indexOf(job));
});

test('cancelled unknown grouping request requires identity-bound explicit Retry and renewed consent', async () => {
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const { createOrganizeRun } = require('../plugin/core/organizerun');
    const { createGroupingAdapter } = require('../plugin/core/librarysetup');
    const folders = require('../plugin/core/sources/folders');
    const dir = tempDir(), settings = tempSettings({ aiProvider: 'fake' }), file = path.join(dir, 'sample.mp4');
    fs.writeFileSync(file, 'video');
    const organization = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    const refresh = () => organization.refresh([{ path: file, top: dir, root: dir, name: 'sample.mp4', rel: 'sample.mp4', kind: 'video' }], settings, [], f => folders.asset(f, 'video'));
    refresh(); let reject, calls = 0;
    const run = createOrganizeRun({ settings, organization, refreshInventory: refresh,
        ai: { connection: () => ({}), AiClient: class { async ask() { calls++; return calls === 1 ? new Promise((_, r) => { reject = r; }) : '{"proposals":[]}'; } } } });
    const options = { file: path.join(dir, 'setup.json'), settings, inventory: async divisions => run.setupInventory(divisions),
        adapters: { organise: createGroupingAdapter(run, () => ({ sent: 'metadata' })) } };
    const setup = createLibrarySetup(options), selected = { jobs: ['organise'], divisions: ['video'] };
    await start(setup, selected);
    while (!reject) await new Promise(setImmediate);
    let status = setup.status(); setup.cancel({ runId: status.runId, expectedRevision: status.revision });
    reject(new Error('connection lost')); await setup.whenIdle();
    const next = createLibrarySetup(options);
    assert.equal(next.status().state, 'cancelled'); assert.match(next.status().retryNotice, /extra cost/);
    await next.resume(); await next.discover(); assert.equal(calls, 1);
    status = next.status();
    await next.resume({ retry: true, runId: status.runId, expectedRevision: status.revision, authorization: next.info(selected).authorization });
    await next.whenIdle(); assert.match(next.status().state, /^completed/); assert.equal(calls, 2);
});

test('a future drain from a simple Organize never queues the old AI grouping, Advanced still does', async () => {
    for (const [mode, expected] of [['automatic', ['details']], ['guided', ['organise', 'details']]]) {
        const f = fixture(); let extra = false;
        const base = f.options.inventory;
        f.options.inventory = async (d, p) => [...await base(d, p), ...(extra ? [{ key: 'video-new', fingerprint: digest('new'), filename: 'new.mp4' }] : [])];
        f.setup = createLibrarySetup(f.options);
        const selected = { mode, pools: { video: { roots: ['video-root'], jobs: ['organise', 'details'], future: true } } };
        await start(f.setup, selected); await f.setup.whenIdle();
        if (mode === 'guided') { const s = f.setup.status(); await f.setup.continue({ runId: s.runId, expectedRevision: s.revision }); await f.setup.whenIdle(); }
        f.calls.length = 0; extra = true;
        await f.setup.discover(); await f.setup.whenIdle();
        assert.deepEqual(f.calls.filter(c => c.keys.includes('video-new')).map(c => c.job), expected, mode);
    }
});
