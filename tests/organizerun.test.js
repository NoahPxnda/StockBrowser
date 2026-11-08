const test = require('node:test');
const assert = require('node:assert/strict');
const { createOrganizeRun } = require('../plugin/core/organizerun');

const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
function fixture({ answer = async () => '{"proposals":[]}', commit = () => {}, input, refreshInventory, provider = 'fake' } = {}) {
    const calls = [];
    const snapshot = input || { revision: 1, scope: 'video', keys: new Set(), files: [], groups: [], sections: [],
        state: { groups: [], sections: [], assets: [], placements: [], exclusions: [], pending: [] } };
    const organization = {
        proposalInput: (scope, target, mode) => { calls.push(['input', scope, target, mode]); return snapshot; },
        candidate: (source, proposals, picks, opts) => {
            calls.push(['candidate', picks, opts]);
            const units = opts.mode === 'remove' ? [{ id: 'remove-scope', name: 'Remove organization', before: [], after: [] }] : proposals;
            return { units, state: { ...source.state, marker: picks.length } };
        },
        commitCandidate: (source, state, origin) => { calls.push(['commit', state, origin]); commit(); },
    };
    const run = createOrganizeRun({ settings: { get: () => provider }, organization,
        refreshInventory: refreshInventory && (() => { calls.push(['refresh']); return refreshInventory(snapshot); }),
        ai: { connection: () => { calls.push(['connection']); return {}; }, AiClient: class { constructor() { calls.push(['client']); } ask(...args) { return answer(...args); } } },
        searcher: { cache: { clear: () => calls.push(['cache']) } } });
    return { run, calls };
}

test('remove needs no AI, previews one unit, and accepts it once', async () => {
    const { run, calls } = fixture({ answer: () => { throw Error('AI called'); } });
    const plan = await run.preview({ mode: 'remove', scope: 'music', includeProtected: true });
    assert.equal(plan.proposals[0].id, 'remove-scope');
    assert.equal(calls.some(c => ['connection', 'client'].includes(c[0])), false);
    assert.throws(() => run.apply({ id: plan.id, picks: [{ id: 'wrong' }] }), /Unknown/);
    assert.equal(calls.filter(c => c[0] === 'commit').length, 0);
    run.apply({ id: plan.id, picks: [{ id: 'remove-scope' }] });
    assert.equal(calls.find(c => c[0] === 'commit')[2], 'manual');
    assert.throws(() => run.apply({ id: plan.id, picks: [{ id: 'remove-scope' }] }), /out of date/);
});

test('missing scope and empty selection never commit', async () => {
    const { run, calls } = fixture();
    await assert.rejects(run.preview({ mode: 'remove' }), /scope/);
    const plan = await run.preview({ mode: 'remove', scope: 'video' });
    assert.throws(() => run.apply({ id: plan.id, picks: [] }), /Select/);
    assert.equal(calls.filter(c => c[0] === 'commit').length, 0);
});

test('cancel rejects a late AI answer and another start stays busy', async () => {
    const pending = deferred();
    const { run, calls } = fixture({ answer: () => pending.promise, input: {
        revision: 1, scope: 'video', keys: new Set(['a']), files: [{ id: 'a', kind: 'video', division: 'video', name: 'A' }], groups: [], sections: [],
        state: { groups: [], sections: [], assets: [], placements: [], exclusions: [], pending: [] } } });
    const first = run.preview({ mode: 'organize', scope: 'video' });
    await assert.rejects(run.preview({ mode: 'remove', scope: 'video' }), /already running/);
    run.cancel();
    pending.resolve('{"proposals":[]}');
    await assert.rejects(first, /cancel|out of date/i);
    assert.equal(calls.filter(c => c[0] === 'commit').length, 0);
});

test('failed commit keeps review and does not clear cache', async () => {
    const { run, calls } = fixture({ commit: () => { throw Error('disk full'); } });
    const plan = await run.preview({ mode: 'remove', scope: 'video' });
    assert.throws(() => run.apply({ id: plan.id, picks: [{ id: 'remove-scope' }] }), /disk full/);
    assert.equal(calls.filter(c => c[0] === 'cache').length, 0);
    assert.throws(() => run.apply({ id: plan.id, picks: [{ id: 'remove-scope' }] }), /disk full/);
});

test('preview refreshes inventory before input and sends newly registered media', async () => {
    let sent = '';
    const { run, calls } = fixture({
        refreshInventory: async snapshot => {
            snapshot.files.push({ id: 'new', name: 'Newly registered clip', kind: 'video', division: 'video' });
            snapshot.keys.add('new');
        },
        answer: async prompt => { sent = prompt; return '{"proposals":[]}'; },
    });
    await run.preview({ scope: 'video' });
    assert.deepEqual(calls.slice(0, 2).map(call => call[0]), ['refresh', 'input']);
    assert.match(sent, /Newly registered clip/);
});

test('inventory refresh failure aborts preview before proposals or commit', async () => {
    const { run, calls } = fixture({
        refreshInventory: async () => { throw Error('scan failed'); },
        answer: () => { throw Error('AI called'); },
    });
    await assert.rejects(run.preview({ scope: 'video' }), /scan failed/);
    assert.deepEqual(calls.map(call => call[0]), ['refresh']);
});

test('cancellation during inventory refresh prevents input and retains exclusivity until settled', async () => {
    const pending = deferred();
    const { run, calls } = fixture({ refreshInventory: () => pending.promise });
    const preview = run.preview({ scope: 'video' });
    run.cancel();
    await assert.rejects(run.preview({ mode: 'remove', scope: 'video' }), /already running/);
    pending.resolve();
    await assert.rejects(preview, /cancel|out of date/i);
    assert.deepEqual(calls.map(call => call[0]), ['refresh']);
});

test('missing provider directs users to connections at bottom of AI settings', async () => {
    const { run } = fixture({ provider: '' });
    await assert.rejects(run.preview({ scope: 'video' }), /connections at the bottom of Settings → AI/);
});
