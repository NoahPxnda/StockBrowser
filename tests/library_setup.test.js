const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, tempSettings } = require('./helpers');
const { digest } = require('../plugin/core/organizationjobs');
const { createLibrarySetup, createGroupingAdapter } = require('../plugin/core/librarysetup');

const completed = { state: 'completed', total: 1, processed: 1, exceptions: 0 };
const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function fixture(extra = {}) {
    const settings = tempSettings(), file = path.join(tempDir(), 'setup.json'), calls = [];
    const options = { file, settings, inventory: async () => [{ key: 'one', fingerprint: digest('one') }],
        adapters: Object.fromEntries(['organise', 'details', 'tags'].map(id => [id, { run: async () => { calls.push(id); return completed; } }])), ...extra };
    return { file, settings, calls, options, setup: createLibrarySetup(options) };
}
const start = (setup, jobs = ['organise', 'details', 'tags']) => setup.start({ jobs, divisions: ['music'], authorization: setup.info({ jobs, divisions: ['music'] }).authorization });

test('unreadable responses hold successors and require explicit retry with a cost notice', async () => {
    const f = fixture(); let attempts = 0;
    f.options.adapters.organise = createGroupingAdapter({
        start: () => { attempts++; }, whenIdle: async () => attempts === 1
            ? { state: 'blocked', reasons: ['invalid-response'], retryNotice: 'Retry may incur extra cost.', total: 1, pending: 1 }
            : { state: 'completed', total: 1, processed: 1 }, setupStatus: () => null,
    }, () => ({}));
    await start(f.setup); await f.setup.whenIdle();
    assert.equal(f.setup.status().reason, 'invalid-response');
    assert.match(f.setup.status().retryNotice, /extra cost/);
    assert.deepEqual(f.calls, []);
    await f.setup.resume(); await f.setup.whenIdle();
    assert.equal(attempts, 1);
    await f.setup.resume({ retry: true }); await f.setup.whenIdle();
    assert.equal(f.setup.status().state, 'completed');
    assert.equal(attempts, 2);
    assert.deepEqual(f.calls, ['details', 'tags']);
});

test('selected jobs run strictly in order; deselection never invokes hidden prerequisites', async () => {
    const wait = deferred(), f = fixture();
    f.options.adapters.organise.run = async () => { f.calls.push('organise'); return wait.promise; };
    await start(f.setup);
    await new Promise(setImmediate);
    assert.deepEqual(f.calls, ['organise']);
    wait.resolve(completed);
    assert.equal((await f.setup.whenIdle()).state, 'completed');
    assert.deepEqual(f.calls, ['organise', 'details', 'tags']);
    const only = fixture(); await start(only.setup, ['tags']); await only.setup.whenIdle();
    assert.deepEqual(only.calls, ['tags']);
});

test('pause settles an in-flight checkpoint; restart skips acknowledged stages', async () => {
    const wait = deferred(), f = fixture();
    f.options.adapters.organise.run = async () => { f.calls.push('organise'); return wait.promise; };
    await start(f.setup); await new Promise(setImmediate);
    f.setup.pause(); wait.resolve(completed); await f.setup.whenIdle();
    assert.deepEqual(f.calls, ['organise']);
    const next = createLibrarySetup(f.options);
    await next.resume(); await next.whenIdle();
    assert.deepEqual(f.calls, ['organise', 'details', 'tags']);
    assert.equal(next.status().state, 'completed');
});

test('unavailable adapters and operational blocks hold successors; exceptions advance', async () => {
    const f = fixture(); delete f.options.adapters.details;
    await start(f.setup); await f.setup.whenIdle();
    assert.equal(f.setup.status().reason, 'unavailable'); assert.deepEqual(f.calls, ['organise']);
    f.options.adapters.details = { recover: async () => ({ ...completed, state: 'completed-with-exceptions', exceptions: 1 }), run: async () => ({ ...completed, state: 'completed-with-exceptions', exceptions: 1 }) };
    await f.setup.resume({ authorization: f.setup.info({ jobs: ['organise', 'details', 'tags'], divisions: ['music'] }).authorization }); await f.setup.whenIdle();
    assert.equal(f.setup.status().state, 'completed-with-exceptions');
    assert.deepEqual(f.calls, ['organise', 'tags']);
    const blocked = fixture(); blocked.options.adapters.organise.run = async () => ({ ...completed, state: 'blocked', reason: 'budget' });
    await start(blocked.setup); await blocked.setup.whenIdle();
    assert.equal(blocked.setup.status().reason, 'budget'); assert.deepEqual(blocked.calls, []);
});

test('changed provider, endpoint, model, engine or disclosure requires renewed host-bound consent', async () => {
    for (const patch of [{ aiProvider: 'openai' }, { aiServers: { '': 'http://other' } }, { aiModels: { '': 'new' } }, { aiEngine: 'provider' }]) {
        const f = fixture(); f.options.adapters.organise.run = async () => { f.setup.pause(); return completed; };
        await start(f.setup); await f.setup.whenIdle();
        f.settings.update(patch);
        await f.setup.resume(); assert.equal(f.setup.status().reason, 'authorization');
        await f.setup.resume({ authorization: f.setup.info({ jobs: ['organise', 'details', 'tags'], divisions: ['music'] }).authorization });
        await f.setup.whenIdle(); assert.equal(f.setup.status().state, 'completed', JSON.stringify(f.setup.status()));
    }
    const f = fixture(); await start(f.setup, ['tags']); await f.setup.whenIdle();
    const old = f.setup.info().authorization;
    const changed = createLibrarySetup({ ...f.options, disclosureVersion: 'new' });
    await assert.rejects(changed.start({ jobs: ['tags'], divisions: ['music'], authorization: old }), /authorization/);
});

test('corrupt/future journals and failed atomic writes preserve evidence and dispatch nothing', async () => {
    for (const raw of ['bad', '{"version":2}', JSON.stringify({ version: 1 })]) {
        const f = fixture(); fs.writeFileSync(f.file, raw);
        const next = createLibrarySetup(f.options);
        assert.equal(next.status().reason, 'store');
        await assert.rejects(start(next)); assert.equal(fs.readFileSync(f.file, 'utf8'), raw); assert.deepEqual(f.calls, []);
    }
    const f = fixture(); fs.mkdirSync(`${f.file}.lock`);
    await assert.rejects(start(f.setup)); assert.equal(f.setup.status().state, 'blocked'); assert.deepEqual(f.calls, []);
    assert.equal(fs.existsSync(f.file), false);
    const saved = fixture(); await start(saved.setup, ['tags']); await saved.setup.whenIdle();
    const raw = fs.readFileSync(saved.file, 'utf8'), rename = fs.renameSync;
    fs.renameSync = (from, to) => { if (to === saved.file) throw new Error('write failed'); return rename(from, to); };
    try { await assert.rejects(start(saved.setup, ['tags']), /write failed/); }
    finally { fs.renameSync = rename; }
    assert.equal(fs.readFileSync(saved.file, 'utf8'), raw); assert.deepEqual(saved.calls, ['tags']);
});

test('empty inventory rejects Start; duplicate Start and stale windows cannot duplicate dispatch', async () => {
    const empty = fixture({ inventory: async () => [] });
    await assert.rejects(start(empty.setup), /No applicable/); assert.deepEqual(empty.calls, []);
    const wait = deferred(), f = fixture();
    f.options.adapters.organise.run = async () => { f.calls.push('organise'); return wait.promise; };
    const stale = createLibrarySetup(f.options);
    await start(f.setup); await start(f.setup);
    const otherWindow = createLibrarySetup(f.options);
    assert.throws(() => otherWindow.pause(), /Another Stock Browser window/);
    await assert.rejects(start(stale), /locked/);
    assert.throws(() => f.setup.pause({ expectedRevision: 0 }), /revision conflict/);
    wait.resolve(completed); await f.setup.whenIdle();
    await assert.rejects(start(stale), /revision conflict/);
    assert.deepEqual(f.calls, ['organise', 'details', 'tags']);
});

test('a crashed host lease can be reclaimed while committed work is reconciled', async () => {
    const f = fixture(); await start(f.setup, ['tags']); await f.setup.whenIdle();
    const doc = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    doc.state = 'running'; doc.cursor = 0; doc.stages[0].state = 'running';
    fs.writeFileSync(f.file, JSON.stringify(doc));
    const child = require('node:child_process').spawnSync(process.execPath, ['-e', '']);
    assert.equal(child.status, 0);
    fs.writeFileSync(`${f.file}.active`, String(child.pid));
    fs.writeFileSync(`${f.file}.lock`, String(child.pid));
    f.options.adapters.tags.recover = async () => completed;
    const next = createLibrarySetup(f.options); await next.resume(); await next.whenIdle();
    assert.equal(next.status().state, 'completed'); assert.deepEqual(f.calls, ['tags']);
    assert.equal(fs.existsSync(`${f.file}.active`), false);
});

test('a run that was running at restart resumes by itself, a user-paused one does not', async () => {
    const f = fixture(); await start(f.setup, ['tags']); await f.setup.whenIdle();
    const doc = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    doc.state = 'running'; doc.cursor = 0; doc.stages[0].state = 'running';
    fs.writeFileSync(f.file, JSON.stringify(doc));
    f.options.adapters.tags.recover = async () => completed;
    const next = createLibrarySetup(f.options); assert.equal(next.status().state, 'paused');
    await next.resumeInterrupted(); assert.equal(next.status().state, 'running'); await next.whenIdle();
    assert.equal(next.status().state, 'completed');
    doc.state = 'paused'; fs.writeFileSync(f.file, JSON.stringify(doc));
    const idle = createLibrarySetup(f.options); await idle.resumeInterrupted();
    assert.equal(idle.status().state, 'paused');
});

test('unknown requests need explicit retry and committed adapter results recover without a replay', async () => {
    const f = fixture();
    f.options.adapters.organise.run = async ctx => { ctx.checkpointTo('committed'); return { ...completed, state: 'blocked', reason: 'request-unknown' }; };
    f.options.adapters.organise.recover = async ctx => ctx.retry ? completed : { ...completed, state: 'blocked', reason: 'request-unknown' };
    await start(f.setup); await f.setup.whenIdle();
    assert.match(f.setup.status().retryNotice, /extra cost/);
    const next = createLibrarySetup(f.options); await next.resume();
    assert.equal(next.status().reason, 'request-unknown');
    await next.resume({ retry: true }); await next.whenIdle();
    assert.equal(next.status().state, 'completed'); assert.deepEqual(f.calls, ['details', 'tags']);
    const raw = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    raw.cursor = 0; raw.state = 'running'; raw.stages[0].state = 'running';
    fs.writeFileSync(f.file, JSON.stringify(raw));
    f.options.adapters.organise.recover = async ctx => { assert.equal(ctx.checkpoint, 'committed'); return completed; };
    const recovered = createLibrarySetup(f.options); assert.equal(recovered.status().state, 'paused');
    await recovered.resume(); await recovered.whenIdle();
    assert.equal(recovered.status().state, 'completed'); assert.deepEqual(f.calls, ['details', 'tags']);
});

test('enqueue is bounded, deduplicated and never authorizes or changes the frozen denominator', async () => {
    const f = fixture(); f.setup.enqueue([{ key: 'future', fingerprint: digest('future') }]);
    assert.deepEqual(f.calls, []); assert.equal(f.setup.status().state, 'idle');
    await start(f.setup, ['tags']); await f.setup.whenIdle();
    f.setup.enqueue([{ key: 'future', fingerprint: digest('new') }]);
    const doc = JSON.parse(fs.readFileSync(f.file, 'utf8'));
    assert.equal(doc.queue.length, 1); assert.equal(doc.inventory.length, 1);
    assert.throws(() => f.setup.enqueue([{ key: 'x', fingerprint: 'bad' }]));
    assert.throws(() => f.setup.status().jobs.push('details'));
    assert.equal(fs.readFileSync(f.file, 'utf8').includes('aiKeys'), false);
});

for (const discover of [false, true]) test(`real grouping adapter preserves decisions and ownership (discovery: ${discover})`, async () => {
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const { createOrganizeRun } = require('../plugin/core/organizerun');
    const folders = require('../plugin/core/sources/folders');
    const dir = tempDir(), settings = tempSettings({ aiProvider: 'fake' }), wait = deferred();
    const mk = name => { const full = path.join(dir, name); fs.writeFileSync(full, name); return { path: full, top: dir, root: dir, name, rel: name, kind: 'video' }; };
    const files = [mk('manual.mp4'), mk('ungrouped.mp4'), mk('new.mp4')];
    const organization = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    const refresh = () => organization.refresh(files, settings, [], f => folders.asset(f, 'video'));
    refresh();
    organization.change(state => {
        state.groups.push({ id: 'manual', division: 'video', role: 'set', label: { value: 'My set', origin: 'manual' } });
        state.placements[0].groupId = { value: 'manual', origin: 'manual' };
        state.placements[1].groupId = { value: null, origin: 'manual' };
        state.exclusions.push({ assetKey: state.placements[1].assetKey, kind: 'ungrouped', decision: { value: true, origin: 'manual' } });
    });
    const before = structuredClone(organization.current().state);
    let calls = 0;
    const run = createOrganizeRun({ settings, organization, refreshInventory: refresh,
        ai: { connection: () => ({}), AiClient: class { async ask() { calls++; return wait.promise; } } } });
    const options = { file: path.join(dir, 'setup.json'), settings, inventory: async divisions => run.setupInventory(divisions),
        adapters: { organise: createGroupingAdapter(run, () => ({ sent: 'metadata' })) } };
    const setup = createLibrarySetup(options);
    const selected = { jobs: ['organise'], divisions: ['video'] };
    await setup.start({ ...selected, authorization: setup.info(selected).authorization });
    await new Promise(setImmediate); await new Promise(setImmediate);
    assert.throws(() => run.start({ restart: true }), /setup owns/);
    await assert.rejects(run.preview({ scope: 'video' }), /setup owns/);
    if (discover) { files.push(mk('later.mp4')); refresh(); run.enqueue([folders.fileKey(files[3])]); }
    wait.resolve('{"proposals":[]}');
    await setup.whenIdle();
    // Discovery changes the catalog revision during a request, so stale results must hold successors.
    if (discover) assert.equal(setup.status().reason, 'conflict');
    else assert.equal(setup.status().state, 'completed-with-exceptions');
    assert.equal(setup.status().total, 3);
    const after = organization.current().state;
    assert.deepEqual(after.placements.slice(0, 2), before.placements.slice(0, 2));
    assert.deepEqual(after.exclusions, before.exclusions);
    assert.ok(calls > 0);
    const jobs = JSON.parse(fs.readFileSync(path.join(dir, 'organization-jobs.json'), 'utf8'));
    assert.equal(jobs.work.length, 3);
    if (discover) {
        assert.equal(jobs.setup.owner, setup.status().runId);
        assert.equal(jobs.work.some(w => w.key === folders.fileKey(files[3])), false);
    } else {
        assert.equal(jobs.setup, undefined);
        run.setupClaim('next'); run.setupRelease('next');
    }
});

test('setup preferences contain validated choices only and never opt old installations into work', () => {
    const settings = tempSettings(); assert.equal(settings.get('librarySetupChoices'), null);
    for (const value of [{ jobs: [], divisions: ['music'] }, { jobs: ['tags'], divisions: ['bad'] }, { jobs: ['tags'], divisions: ['music'], authorization: 'secret' }]) {
        assert.throws(() => settings.update({ librarySetupChoices: value }), /Invalid Library setup/);
    }
    settings.update({ librarySetupChoices: { jobs: ['tags', 'organise'], divisions: ['music'] } });
    assert.deepEqual(settings.get('librarySetupChoices'), { jobs: ['organise', 'tags'], divisions: ['music'], future: false });
});

test('default choices run details then tags per division in the background with no review pause', async () => {
    const f = fixture({ inventory: async divisions => divisions.map(d => ({ key: `${d}-one`, fingerprint: digest(d) })) });
    f.options.adapters.details.run = async ctx => { f.calls.push(`details:${ctx.divisions[0]}`); return completed; };
    f.options.adapters.tags.run = async ctx => { f.calls.push(`tags:${ctx.divisions[0]}`); return completed; };
    const selected = { pools: { video: { roots: ['v'], jobs: ['details', 'tags'] }, music: { roots: ['m'], jobs: ['details', 'tags'] }, image: { roots: ['i'], jobs: ['tags'] } } };
    await f.setup.start({ ...selected, authorization: f.setup.info(selected).authorization });
    assert.equal((await f.setup.whenIdle()).state, 'completed');
    assert.deepEqual(f.calls, ['details:video', 'tags:video', 'tags:image', 'details:music', 'tags:music']);
});

test('a new setup supersedes the organise job a cancelled earlier setup left behind; a standalone job still blocks', () => {
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const { createOrganizeRun } = require('../plugin/core/organizerun');
    const leftover = setup => ({ version: 1, runId: 'old', state: 'paused', phase: 'grouping', reason: 'paused', baseline: [], candidate: null, undoRevision: 3, undoKeys: ['k'],
        work: [{ key: 'k', fingerprint: digest('k'), outcome: 'held', reason: 'paused' }],
        requests: [{ id: digest('r'), state: 'answered', settled: true, answer: '{"proposals":[]}' }], ...(setup ? { setup: { owner: 'old', inventory: [] } } : {}) });
    for (const setup of [true, false]) {
        const dir = tempDir(), settings = tempSettings({ aiProvider: 'fake' });
        fs.writeFileSync(path.join(dir, 'organization-jobs.json'), JSON.stringify(leftover(setup)));
        const run = createOrganizeRun({ settings, organization: new LibraryOrganization({ file: path.join(dir, 'organization.json') }), refreshInventory: () => {}, ai: {} });
        if (!setup) { assert.throws(() => run.setupClaim('new'), /Discard the unfinished organizer run/); continue; }
        run.setupClaim('new'); run.setupRelease('new');
        const jobs = JSON.parse(fs.readFileSync(path.join(dir, 'organization-jobs.json'), 'utf8'));
        assert.deepEqual([jobs.requests.length, jobs.work.length, jobs.state, jobs.undoRevision, jobs.undoKeys], [0, 0, 'idle', 3, ['k']]);
    }
});
