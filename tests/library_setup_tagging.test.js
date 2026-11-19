const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, tempSettings } = require('./helpers');
const { Tagger } = require('../plugin/core/tagger');
const { Tags } = require('../plugin/core/tags');
const { digest } = require('../plugin/core/organizationjobs');
const { createLibrarySetup } = require('../plugin/core/librarysetup');
const { createTaggingAdapter } = require('../plugin/core/librarysetuptags');

const turn = () => new Promise(setImmediate);
const completed = { state: 'completed', total: 1, processed: 1, exceptions: 0 };
function fixture(patch = {}) {
    const dir = tempDir(), file = path.join(dir, 'setup.json');
    const settings = tempSettings({ aiTagging: false, ...patch }), tags = new Tags(settings);
    const picture = path.join(dir, 'picture.jpg'); fs.writeFileSync(picture, 'jpeg');
    const entries = ['one', 'other'].map(key => ({ key, asset: { key, kind: 'image', title: 'City' }, file: picture, sig: '1' }));
    const tagger = new Tagger({ settings, tags, library: { readIndex: () => ({ items: {} }) }, folderSource: { allFiles: async () => [] },
        localMedia: { thumb: async () => picture } });
    tagger.candidates = async () => entries;
    let keys = ['one'];
    const calls = [], adapters = { organise: { run: async () => { calls.push('organise'); return completed; } },
        details: { run: async () => { calls.push('details'); return completed; } }, tags: createTaggingAdapter(tagger) };
    const options = { file, settings, inventory: async () => keys.map(key => ({ key, fingerprint: digest(key) })), adapters };
    const setup = createLibrarySetup(options);
    const start = (jobs = ['organise', 'details', 'tags'], future = false, divisions = ['image']) => {
        const selected = { jobs, divisions, future };
        return setup.start({ ...selected, authorization: setup.info(selected).authorization });
    };
    return { settings, tags, tagger, setup, start, calls, adapters, options, entries, add: key => { keys.push(key); entries.push({ ...entries[0], key }); } };
}

test('per-pool tag options keep consent stable and cancellation waits for sent request accounting', async () => {
    const f = fixture({ aiEngine: 'provider' }); let settle, client;
    f.tagger.makeClient = () => (client = { conn: { id: 'fake' }, tagImages: async () => new Promise(resolve => { settle = resolve; }) });
    const selected = { pools: { image: { roots: ['fixture'], jobs: ['tags'], tagging: { detail: 'few', extraTags: 'Personal' } } } };
    const authorization = f.setup.info(selected).authorization;
    await f.setup.start({ ...selected, authorization }); await turn();
    assert.equal(f.setup.info(selected).authorization, authorization);
    assert.equal(f.tagger.detail().max, 2); assert.ok(f.tagger.vocabNames().includes('Personal'));
    const step = f.tagger.step(); await turn();
    assert.equal(typeof settle, 'function');
    const status = f.setup.status(); f.setup.cancel({ runId: status.runId, expectedRevision: status.revision });
    await turn(); assert.equal(f.setup.status().state, 'cancelling');
    assert.throws(() => f.tagger.allowAdvanced(), /already running/);
    client.onUsage({ input: 12, output: 3 }); settle({ one: ['City'] }); await step; await f.setup.whenIdle();
    assert.equal(f.setup.status().state, 'cancelled'); assert.equal(f.tagger.setupOwner, null);
    assert.equal(f.tagger.spend.used(), 15); assert.equal(f.tags.entry('one'), null);
    await f.setup.resume(); assert.equal(f.setup.status().state, 'cancelled');
});

test('host tag steps wait for predecessors, scope workers, and reject stale completion after pause', async () => {
    const f = fixture(); let finish;
    f.entries.forEach(c => { c.asset.kind = 'video'; });
    f.adapters.details.run = () => new Promise(resolve => { finish = resolve; });
    await f.start(['organise', 'details', 'tags'], false, ['video']); await turn();
    assert.equal((await f.tagger.step()).waiting, 'setup');
    finish(completed); await turn(); await turn();
    const { job } = await f.tagger.step();
    assert.equal(job.key, 'one'); assert.ok(job.lease);
    f.setup.pause();
    assert.equal((await f.tagger.saveLocal(job.key, ['City'], 1, job.lease)).stale, true);
    await f.setup.whenIdle();
    await f.setup.resume(); await turn(); await turn();
    const next = (await f.tagger.step()).job;
    await f.tagger.saveLocal(next.key, ['City'], 1, next.lease);
    assert.equal((await f.setup.whenIdle()).state, 'completed');
    assert.equal(f.tags.done('one', '1'), true);
    assert.equal(f.tags.entry('other'), null);
    assert.equal(f.settings.get('aiTagging'), false);
    assert.equal((await f.tagger.step()).off, true);
});

test('future discoveries deduplicate across restart and run saved selected jobs only', async () => {
    const f = fixture(); await f.start(['organise'], true); await f.setup.whenIdle();
    f.add('later');
    await f.setup.discover(['later']); await f.setup.discover(['later']); await f.setup.whenIdle();
    assert.deepEqual(f.calls, ['organise', 'organise']);
    const next = createLibrarySetup(f.options);
    await next.discover(['later']); await next.whenIdle();
    assert.deepEqual(f.calls, ['organise', 'organise']);
    const off = fixture(); await off.start(['organise'], false); await off.setup.whenIdle(); off.add('later');
    await off.setup.discover(['later']); await off.setup.whenIdle(); assert.deepEqual(off.calls, ['organise']);
});

test('all seven selected combinations keep order for initial and future epochs', async () => {
    const jobs = ['organise', 'details', 'tags'];
    for (let mask = 1; mask < 8; mask++) {
        const f = fixture(), selected = jobs.filter((_, i) => mask & (1 << i));
        const seen = [];
        for (const id of jobs) f.adapters[id] = { run: async ctx => { seen.push([id, ctx.inventory.map(i => i.key)]); return completed; } };
        // Details need a music/video division to be applicable.
        const opts = { jobs: selected, divisions: ['video'], future: true };
        await f.setup.start({ ...opts, authorization: f.setup.info(opts).authorization });
        await f.setup.whenIdle(); f.add('later'); await f.setup.discover(); await f.setup.whenIdle();
        assert.deepEqual(seen, [...selected.map(id => [id, ['one']]), ...selected.map(id => [id, ['later']])], JSON.stringify(f.setup.status()));
    }
});

test('provider requests use existing budgets and unknown outcomes require explicit retry', async () => {
    const f = fixture({ aiEngine: 'provider' }); let calls = 0;
    f.tagger.makeClient = () => ({ conn: { id: 'fake', model: 'unknown' }, tagImages: async () => { calls++; throw new Error('connection lost'); } });
    await f.start(['tags']); await turn();
    await f.tagger.step();
    assert.equal((await f.setup.whenIdle()).reason, 'request-unknown');
    await f.setup.resume(); assert.equal(calls, 1);
    await f.setup.resume({ retry: true }); await turn();
    f.tagger.makeClient = () => ({ conn: { id: 'fake' }, tagImages: async () => { calls++; return { one: ['City'] }; } });
    await f.tagger.step();
    assert.equal((await f.setup.whenIdle()).state, 'completed'); assert.equal(calls, 2);
    const budget = fixture({ aiEngine: 'provider', aiBudgetK: 1 });
    budget.tagger.spend.record({ input: 1000 });
    await budget.start(['tags']); await turn(); await budget.tagger.step();
    assert.equal((await budget.setup.whenIdle()).reason, 'budget');
});

test('hybrid held results cannot upload after pause or a budget change', async () => {
    for (const pause of [true, false]) {
        const f = fixture({ aiEngine: 'hybrid' }); let calls = 0;
        f.tagger.makeClient = () => ({ conn: { id: 'fake' }, tagImages: async () => { calls++; return {}; } });
        await f.start(['tags']); await turn();
        const { job } = await f.tagger.step();
        assert.equal((await f.tagger.saveLocal(job.key, ['City'], 0.1, job.lease)).held, true);
        if (pause) f.setup.pause();
        else { f.settings.update({ aiBudgetK: 1 }); f.tagger.spend.record({ input: 1000 }); }
        await f.tagger.step(); await f.setup.whenIdle();
        assert.equal(calls, 0); assert.equal(f.tags.entry('one'), null);
    }
});

test('manual edits and changed files invalidate leases; release resumes an offline model job', async () => {
    const f = fixture(); await f.start(['tags']); await turn();
    const first = (await f.tagger.step()).job;
    f.tagger.rendererLost();
    const second = (await f.tagger.step()).job;
    assert.notEqual(first.lease, second.lease);
    assert.equal((await f.tagger.saveLocal(first.key, ['City'], 1, first.lease)).stale, true);
    f.tags.add(second.key, 'My tag');
    assert.equal((await f.tagger.saveLocal(second.key, ['City'], 1, second.lease)).stale, true);
    f.setup.pause(); await f.setup.whenIdle();
    await f.setup.resume(); await turn();
    const third = (await f.tagger.step()).job;
    fs.appendFileSync(f.entries[0].file, 'changed');
    assert.equal((await f.tagger.saveLocal(third.key, ['City'], 1, third.lease)).stale, true);
    f.setup.pause(); await f.setup.whenIdle();
});

test('host info counts selected keys without a provider request and consent binds vocabulary/engine', async () => {
    const f = fixture({ aiEngine: 'hybrid' });
    f.tagger.makeClient = () => { throw new Error('must not contact provider'); };
    const selected = { jobs: ['tags'], divisions: ['image'], future: true };
    const info = await f.setup.prepareInfo(selected);
    assert.equal(info.estimates.tags.pictures, 1);
    assert.equal(info.estimates.tags.usd, null);
    assert.match(info.disclosures[0].sent, /256 px/);
    f.settings.update({ aiExtraTags: 'custom' });
    await assert.rejects(f.setup.start({ ...selected, authorization: info.authorization }), /authorization/);
});

test('future discoveries during an epoch keep its denominator, and pause/import survive restart', async () => {
    const f = fixture(); let finish;
    f.adapters.organise.run = () => new Promise(resolve => { finish = resolve; });
    await f.start(['organise'], true); await turn();
    f.add('later'); await f.setup.discover(['later']); await f.setup.discover(['later']);
    assert.equal(f.setup.status().total, 1); assert.equal(f.setup.status().queued, 1);
    f.setup.pause(); finish(completed); await f.setup.whenIdle();
    f.adapters.organise.run = async () => completed;
    const next = createLibrarySetup(f.options); await next.discover();
    assert.equal(next.status().state, 'paused');
    await next.resume(); await next.whenIdle(); assert.equal(next.status().state, 'completed');
    next.revoke();
    const imported = createLibrarySetup(f.options); await imported.resume();
    assert.equal(imported.status().reason, 'authorization');
});

test('host IPC enforces ownership and forwards result leases', async () => {
    const f = fixture(), handlers = new Map(); let tidy = 0;
    const originalTidy = f.tags.tidy; f.tags.tidy = (...args) => { tidy++; return originalTidy.apply(f.tags, args); };
    require('../plugin/core/ipc/ai').register({ handle: (id, fn) => handlers.set(id, fn) }, {
        tagger: f.tagger, tags: f.tags, settings: f.settings, librarySetup: f.setup, wrap: fn => fn,
    });
    await f.start(['tags']); await turn();
    const job = (await handlers.get('stock:aiStep')()).job;
    assert.throws(() => handlers.get('stock:aiRetagAll')(), /Finish Library setup/);
    assert.equal((await handlers.get('stock:aiSave')(job.key, ['City'], 1)).stale, true);
    await handlers.get('stock:aiSave')(job.key, ['City'], 1, job.lease);
    await f.setup.whenIdle();
    assert.equal(f.tags.done('one', '1'), true); assert.equal(tidy, 0);
});

test('discovery/download/rescan use setup after adoption and preserve legacy behavior before it', async () => {
    const { organizationDiscovery } = require('../plugin/core/autofile');
    const calls = [];
    const host = organizationDiscovery({ setup: { ownsAutomation: () => true, discover: keys => calls.push(keys || 'scan') },
        refresh: async () => calls.push('inventory'), run: { enqueue() { throw new Error('legacy enqueue'); }, wake() { throw new Error('legacy wake'); } } });
    await host.discovered(['one']); await host.download('two'); await host.refresh();
    assert.deepEqual(calls, [['one'], 'inventory', ['two'], 'scan']);
});

test('a count scan cannot start paid future jobs', async () => {
    const f = fixture(); await f.start(['organise'], true); await f.setup.whenIdle();
    f.add('later');
    // Use a restored host with an inventory callback that reports discoveries during a count.
    let next;
    const options = { ...f.options, inventory: async () => { await next.discover(['later']); return [{ key: 'later', fingerprint: digest('later') }]; } };
    next = createLibrarySetup(options);
    await next.prepareInfo();
    assert.deepEqual(f.calls, ['organise']);
});

test('renderer follows host setup permission, forwards leases and releases a lost model', async () => {
    const vm = require('node:vm'), timers = new Map(), releases = [], saves = [], events = {};
    let now = 0, hostStatus, worker;
    const DateMock = class extends Date { static now() { return now; } };
    const context = vm.createContext({ Date: DateMock, Uint8Array, clearTimeout: id => timers.delete(id),
        setTimeout: (fn, ms) => { timers.set(fn, ms); return fn; }, window: { addEventListener: (name, fn) => { events[name] = fn; } },
        Worker: class { constructor() { worker = this; } postMessage(message) { this.message = message; } } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../plugin/js/aitagger.js'), 'utf8') + '\nthis.service = AiTagger;', context);
    const api = { onAiDownload() {}, onLibrarySetupStatus(fn) { hostStatus = fn; }, aiProgress: async () => ({ total: 1, done: 0 }),
        aiStep: async () => ({ job: { key: 'one', list: 'visual', lease: 'host-lease' } }),
        aiRelease: async (...args) => releases.push(args), aiSave: async (...args) => { saves.push(args); return { shown: [] }; } };
    context.service.start(api, { settings: () => ({ aiTagging: false }), isIdle: () => true, status() {}, tagged() {} });
    hostStatus({ runId: 'run', state: 'running', job: 'tags' });
    now = 5000;
    const tick = [...timers.keys()][0]; const running = tick();
    await turn();
    await worker.onmessage({ data: { id: worker.message.id, type: 'error', message: 'offline' } });
    await running;
    assert.deepEqual(releases, [['one', 'host-lease']]); assert.deepEqual(saves, []);
    assert.ok(timers.size);
    const visual = tick(); await turn();
    await worker.onmessage({ data: { id: worker.message.id, type: 'result', tags: ['City'], p: 1 } }); await visual;
    api.aiStep = async () => ({ job: { key: 'sound', list: 'sound', lease: 'audio-lease' } });
    const audio = tick(); await turn();
    await worker.onmessage({ data: { id: worker.message.id, type: 'error', message: 'offline' } }); await audio;
    assert.deepEqual(releases[1], ['sound', 'audio-lease']);
});

test('future automation can pause between batches and remain paused across restart', async () => {
    const f = fixture(); await f.start(['organise'], true); await f.setup.whenIdle();
    f.setup.pause(); f.add('later');
    await f.setup.discover();
    assert.equal(f.setup.status().state, 'paused'); assert.deepEqual(f.calls, ['organise']);
    const next = createLibrarySetup(f.options); await next.discover();
    assert.equal(next.status().state, 'paused');
    await next.resume(); await next.whenIdle();
    assert.deepEqual(f.calls, ['organise', 'organise']);
});

test('explicit retag remains available after adoption and holds future work until it settles', async () => {
    const f = fixture(); await f.start(['organise'], true); await f.setup.whenIdle();
    const handlers = new Map();
    require('../plugin/core/ipc/ai').register({ handle: (id, fn) => handlers.set(id, fn) }, {
        tagger: f.tagger, tags: f.tags, settings: f.settings, librarySetup: f.setup, wrap: fn => fn,
    });
    await handlers.get('stock:aiRetag')('one');
    assert.equal((await f.tagger.progress()).advanced, true);
    f.add('later'); await f.setup.discover();
    assert.equal(f.calls.length, 1);
    const { job } = await f.tagger.step(); assert.equal(job.key, 'one');
    await f.tagger.saveLocal(job.key, ['City'], 1, job.lease);
    await f.tagger.step(); await f.setup.discover(); await f.setup.whenIdle();
    assert.equal(f.calls.length, 2); assert.equal(f.tags.entry('other'), null);
});

test('bottom-left indicator shows background details progress while setup runs', () => {
    const vm = require('node:vm'), context = vm.createContext({ Date, clearTimeout() {}, setTimeout: () => 1, window: { addEventListener() {} } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../plugin/js/aitagger.js'), 'utf8') + '\nthis.service = AiTagger;', context);
    const seen = []; let hostStatus;
    context.service.start({ onAiDownload() {}, onLibrarySetupStatus(fn) { hostStatus = fn; } }, { settings: () => ({ aiTagging: false }), isIdle: () => true, status: v => seen.push(v.setupText), tagged() {} });
    hostStatus({ runId: 'run', state: 'running', phase: 'details', processed: 340, totalWork: 2310 });
    assert.equal(seen.at(-1), 'Fetching details · 340/2,310');
    hostStatus({ runId: 'run', state: 'running', phase: 'tags', processed: 1, totalWork: 5 });
    assert.equal(seen.at(-1), 'Tagging · 1/5');
});
