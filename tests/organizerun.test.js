const test = require('node:test');
const assert = require('node:assert/strict');
const { createOrganizeRun } = require('../plugin/core/organizerun');
const { proposalInput } = require('../plugin/core/organizationproposals');

const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const decision = (value, origin = 'source') => ({ value, origin });

test('host album evidence is explicitly invoked and does not replace or commit an organization review', async () => {
    const input = musicSnapshot(1, () => 'Album');
    input.state.groups.push({ id: 'album', role: 'set', division: 'music', label: decision('Album') });
    input.state.placements[0].groupId = decision('album');
    let lookups = 0, commits = 0;
    const run = createOrganizeRun({ settings: { get: () => null }, organization: { commitCandidate: () => { commits++; } }, ai: {},
        readMetadata: async () => ({ title: 'Track', disc: '1', track: '1' }),
        inspectAudio: async () => ({ state: 'measured', duration: 120 }), stat: () => ({ size: 1, mtimeMs: 1 }),
        lookupReleases: async () => { lookups++; return { searchState: 'completed', releases: [] }; } });
    assert.equal(lookups, 0);
    const result = await run.prepareAlbumCandidates(input);
    assert.equal(result.collections[0].searchState, 'completed');
    assert.equal(lookups, 1);
    assert.equal(commits, 0);
});

// A realistic music snapshot: n ungrouped audio files mapped to albums, in the shape proposalInput
// returns. Used for pass-2 tests that need a real two-batch, multi-group proposal input.
function musicSnapshot(n, albumFor) {
    const assets = [], placements = [], inventory = new Map();
    for (let i = 0; i < n; i++) {
        const key = `a${i}`;
        assets.push({ key, source: 'local', kind: 'audio', path: `C:/x/a${i}.mp3`, division: 'music' });
        placements.push({ assetKey: key, groupId: decision(null) });
        inventory.set(key, { title: `t${i}`, album: albumFor(i) });
    }
    const state = { groups: [], sections: [], assets, placements, exclusions: [], pending: [] };
    return proposalInput({ revision: 1, state }, inventory, 'music');
}
// Find a JSON object beginning with the given marker, tolerating any trailing text (notes are
// appended after the payload by the limited() wrapper).
function extractJson(text, marker) {
    const start = text.indexOf(marker);
    if (start < 0) return null;
    let depth = 0, inString = false, escape = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inString) { if (escape) escape = false; else if (ch === '\\') escape = true; else if (ch === '"') inString = false; continue; }
        if (ch === '"') inString = true;
        else if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (depth === 0) return JSON.parse(text.slice(start, i + 1)); }
    }
    return null;
}

// Pass 1 groups each batch's files by album; pass 2 delegates to the supplied handler.
function musicAnswer(pass2 = () => JSON.stringify({ relations: [] })) {
    return async text => {
        if (text.startsWith('Suggest organization changes')) {
            const listed = extractJson(text, '{"files":');
            const by = new Map();
            for (const f of listed.files) { if (!f.album) continue; if (!by.has(f.album)) by.set(f.album, []); by.get(f.album).push(f); }
            const ps = []; let i = 0;
            for (const [album, fs] of by) {
                const token = `new${i++}`;
                ps.push({ name: album, why: 'a', evidence: fs.map(f => f.id), create: [{ token, kind: 'group', division: 'music', role: 'set', label: album }], changes: fs.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: f.groupId, after: token })) });
            }
            return JSON.stringify({ proposals: ps });
        }
        if (text.startsWith('You are reviewing groups')) return pass2(text);
        throw new Error('unexpected prompt: ' + text.slice(0, 40));
    };
}
function fixture({ answer = async () => '{"proposals":[]}', commit = () => {}, input, refreshInventory, provider = 'fake', store = {}, usage = null, dev = false, realCandidate = false } = {}) {
    const calls = [];
    const progress = [];
    const snapshot = input || { revision: 1, scope: 'video', keys: new Set(), files: [], groups: [], sections: [],
        state: { groups: [], sections: [], assets: [], placements: [], exclusions: [], pending: [] } };
    const organization = {
        proposalInput: (scope, target, mode) => { calls.push(['input', scope, target, mode]); return snapshot; },
        candidate: (source, proposals, picks, opts) => {
            calls.push(['candidate', picks, opts]);
            if (realCandidate) return require('../plugin/core/organizationproposals').candidate(source, proposals, picks, opts);
            const units = opts.mode === 'remove' ? [{ id: 'remove-scope', name: 'Remove organization', before: [], after: [] }] : proposals;
            return { units, state: { ...source.state, marker: picks.length } };
        },
        commitCandidate: (source, state, origin) => { calls.push(['commit', state, origin]); commit(); },
    };
    const settings = { get: k => k === 'aiProvider' ? provider : store[k], update: patch => Object.assign(store, patch) };
    const run = createOrganizeRun({ settings, organization, progressTo: p => progress.push(p), log: { checks: dev, info() {} },
        refreshInventory: refreshInventory && (() => { calls.push(['refresh']); return refreshInventory(snapshot); }),
        ai: { connection: () => { calls.push(['connection']); return {}; }, AiClient: class { constructor() { calls.push(['client']); } ask(...args) { calls.push(['ask']); if (usage) this.onUsage?.(usage); return answer(...args); } } },
        searcher: { cache: { clear: () => calls.push(['cache']) } } });
    return { run, calls, store, progress };
}

test('two consecutive unusable replies stop paid work with an actionable error', async () => {
    const f = fixture({ input: musicSnapshot(241, () => 'Album'), answer: async () => 'unreadable' });
    await assert.rejects(f.run.preview({ scope: 'music' }), /two consecutive.*Try.*20/i);
    assert.equal(f.calls.filter(c => c[0] === 'ask').length, 2);
    assert.equal(f.calls.filter(c => c[0] === 'commit').length, 0);
});

test('batch cap reports usable empty batches and leaves remaining files untouched', async () => {
    const f = fixture({ dev: true, input: musicSnapshot(161, i => `Album ${i}`) });
    const plan = await f.run.preview({ scope: 'music', experiment: { batchSize: 40, maxBatches: 1, globalReview: false } });
    assert.equal(f.calls.filter(c => c[0] === 'ask').length, 1);
    assert.equal(plan.coverage.completedBatches, 1);
    assert.equal(plan.coverage.totalBatches, 5);
    assert.equal(plan.coverage.processedFiles, 40);
    assert.equal(plan.coverage.remainingFiles, 121);
    assert.equal(plan.coverage.partialReason, 'batch-cap');
    assert.equal(plan.coverage.globalReview, 'disabled');
    assert.equal(f.calls.filter(c => c[0] === 'commit').length, 0);
});

test('partial rebuild acceptance preserves failed and unattempted assets and their shared group context', async () => {
    const { clearScope } = require('../plugin/core/organizationproposals');
    const input = musicSnapshot(321, () => 'Album');
    input.state.groups.push({ id: 'old', division: 'music', role: 'set', label: decision('Old', 'ai'), aliases: decision(['Alias'], 'ai'), metadata: decision({ artist: 'Artist' }, 'ai') });
    input.state.placements.forEach(p => { p.groupId = decision('old', 'ai'); });
    input.proposalState = clearScope(input.state, input, { mode: 'rebuild' });
    input.files.forEach(f => { f.groupId = null; });
    input.groups = [];
    const before = structuredClone(input.state);
    let n = 0;
    const f = fixture({ input, realCandidate: true, answer: async text => ++n === 1 ? musicAnswer()(text) : 'unreadable' });
    const plan = await f.run.preview({ scope: 'music', mode: 'rebuild' });
    assert.equal(n, 3);
    assert.equal(plan.coverage.partialReason, 'unreadable-responses');
    assert.equal(plan.coverage.processedFiles, 80);
    assert.equal(plan.coverage.failedFiles, 160);
    assert.equal(plan.coverage.unattemptedFiles, 81);
    assert.ok(plan.proposals.length);
    f.run.apply({ id: plan.id, picks: plan.proposals.map(p => ({ id: p.id })) });
    const after = f.calls.find(c => c[0] === 'commit')[1];
    assert.deepEqual(after.placements.slice(80), before.placements.slice(80));
    assert.deepEqual(after.assets, before.assets);
    assert.deepEqual(after.groups.find(g => g.id === 'old'), before.groups[0]);
    const { OrganizationStore } = require('../plugin/core/organizationstore');
    const store = new OrganizationStore(require('node:path').join(require('./helpers').tempDir(), 'partial.json'));
    store.write({ schemaVersion: 1, revision: input.revision, state: before, undo: null, migration: { version: 1, original: {}, groupIds: {} } });
    const committed = store.commit(input.revision, after, 'ai');
    assert.deepEqual(store.undo(committed.revision).state, before, 'durable undo restores the entire original snapshot');
});

test('usable empty replies reset consecutive failures across batches', async () => {
    let n = 0;
    const f = fixture({ input: musicSnapshot(321, () => 'Album'), answer: async () => ++n % 2 ? 'bad' : '{"proposals":[]}' });
    const plan = await f.run.preview({ scope: 'music' });
    assert.equal(n, 5);
    assert.equal(plan.coverage.completedBatches, 2);
    assert.equal(plan.coverage.failedBatches, 3);
    assert.equal(plan.coverage.processedFiles, 160);
});

test('invalid experiments reject before inventory and do not invalidate a prior review', async () => {
    const f = fixture({ dev: true, refreshInventory: async () => {} });
    const prior = await f.run.preview({ mode: 'remove', scope: 'music' });
    const count = f.calls.length;
    for (const experiment of [null, [], 3, { extra: true }, ...[0, -1, 19, 81, 20.5, '40'].map(batchSize => ({ batchSize })),
        ...[-1, 101, 1.5, '1'].map(maxBatches => ({ maxBatches })), { globalReview: 1 }]) {
        await assert.rejects(f.run.preview({ scope: 'music', experiment }), /experiment/i);
    }
    for (const mode of ['remove', 'enrich']) await assert.rejects(f.run.preview({ mode, scope: 'music', experiment: {} }), /experiment/i);
    assert.equal(f.calls.length, count);
    f.run.apply({ id: prior.id, picks: [{ id: 'remove-scope' }] });
    const off = fixture({ dev: true, store: { devMode: false } });
    await assert.rejects(off.run.preview({ scope: 'music', experiment: {} }), /developer mode/);
    assert.deepEqual(off.calls, []);
});

test('experimental refinement keeps frozen options and rechecks developer authorization', async () => {
    const f = fixture({ dev: true, input: musicSnapshot(81, i => `Album ${i}`) });
    const experiment = { batchSize: 20, maxBatches: 1, globalReview: false };
    const plan = await f.run.preview({ scope: 'music', experiment });
    experiment.maxBatches = 100;
    const refined = await f.run.refine({ id: plan.id, text: 'Check again' });
    assert.equal(refined.coverage.processedFiles, 20);
    assert.equal(refined.coverage.globalReview, 'disabled');
    assert.equal(f.calls.filter(c => c[0] === 'ask').length, 2);
    f.store.devMode = false;
    await assert.rejects(f.run.refine({ id: plan.id, text: 'Again' }), /developer mode/);
    assert.equal(f.calls.filter(c => c[0] === 'ask').length, 2);
});

test('cap counts batches across divisions and progress uses actual album packing', async () => {
    const input = musicSnapshot(82, i => i < 21 ? 'One album' : `Single ${i}`);
    input.files.slice(61).forEach(f => { f.division = 'sfx'; });
    input.state.assets.slice(61).forEach(a => { a.division = 'sfx'; });
    input.allowedDivisions = ['music', 'sfx'];
    const f = fixture({ dev: true, input });
    const plan = await f.run.preview({ scope: 'all', experiment: { batchSize: 40, maxBatches: 2, globalReview: false } });
    const grouping = f.progress.filter(p => p.phaseName === 'grouping');
    assert.deepEqual(grouping.map(p => [p.batch, p.division, p.divisionBatch, p.divisionBatches]), [[1, 'music', 1, 2], [2, 'music', 2, 2]]);
    assert.ok(grouping.every(p => p.totalBatches === 3));
    assert.equal(f.progress[0].phaseName, 'preparation');
    assert.equal(f.progress.at(-1).phaseName, 'validation');
    assert.equal(plan.coverage.processedFiles, 61);
    assert.equal(plan.coverage.remainingFiles, 21);
});

test('capped cross-batch review uses completed assets and keeps extra calls outside the batch cap', async () => {
    let first = 0, second = 0;
    const answer = musicAnswer();
    const f = fixture({ dev: true, realCandidate: true, input: musicSnapshot(161, i => `Album ${String(Math.floor(i / 10)).padStart(2, '0')}`), answer: async text => {
        if (text.startsWith('Suggest organization changes')) first++; else second++;
        return answer(text);
    } });
    const plan = await f.run.preview({ scope: 'music', experiment: { batchSize: 40, maxBatches: 1, globalReview: true } });
    assert.equal(first, 1);
    assert.ok(second > 0 && second <= 8);
    assert.equal(plan.coverage.calls, second);
    assert.equal(plan.coverage.globalReview, 'completed');
    assert.equal(plan.coverage.processedFiles, 40);
    assert.ok(plan.proposals.flatMap(p => p.evidence).every(k => Number(k.slice(1)) < 40));
    f.run.apply({ id: plan.id, picks: plan.proposals.map(p => ({ id: p.id })) });
    assert.deepEqual(f.calls.find(c => c[0] === 'commit')[1].placements.slice(40), musicSnapshot(161, () => '').state.placements.slice(40));
});

test('transport failures preserve their error and never retry automatically', async () => {
    const error = new Error('Provider unavailable');
    const f = fixture({ input: musicSnapshot(161, () => 'Album'), answer: async () => { throw error; } });
    await assert.rejects(f.run.preview({ scope: 'music' }), e => e === error);
    assert.equal(f.calls.filter(c => c[0] === 'ask').length, 1);
});

test('capped previews reject shared group renames that would change untouched files', async () => {
    const input = musicSnapshot(161, () => 'Album');
    input.state.groups.push({ id: 'shared', division: 'music', role: 'set', label: decision('Shared', 'ai') });
    input.state.placements.forEach(p => { p.groupId = decision('shared', 'ai'); });
    input.files.forEach(f => { f.groupId = 'shared'; });
    input.groups = [{ id: 'shared', division: 'music', role: 'set', label: 'Shared', origins: { label: 'ai' } }];
    const f = fixture({ dev: true, input, realCandidate: true, answer: async text => {
        const listed = extractJson(text, '{"files":');
        return JSON.stringify({ proposals: [{ name: 'Rename', evidence: listed.files.map(f => f.id), create: [],
            changes: [{ kind: 'group', id: listed.groups[0].id, field: 'label', before: 'Shared', after: 'Changed' }] }] });
    } });
    const plan = await f.run.preview({ scope: 'music', experiment: { batchSize: 40, maxBatches: 1, globalReview: false } });
    assert.equal(plan.proposals.length, 0);
    assert.equal(plan.coverage.processedFiles, 40);
    assert.equal(f.calls.some(c => c[0] === 'commit'), false);
});

test('dev stop finishes the current batch and keeps an accept-ready partial review without completing untouched album tracks', async () => {
    const pending = deferred(), entered = deferred();
    const input = musicSnapshot(161, () => 'Same Album');
    const f = fixture({ store: { devMode: true }, input, answer: async text => { entered.resolve(); await pending.promise; return musicAnswer()(text); } });
    const preview = f.run.preview({ scope: 'music' });
    await entered.promise;
    assert.equal(f.run.stopHere(), true);
    pending.resolve();
    const plan = await preview;
    assert.equal(f.calls.filter(c => c[0] === 'ask').length, 1);
    assert.equal(plan.coverage.stoppedEarly, true);
    assert.equal(plan.coverage.completedBatches, 1);
    assert.equal(plan.coverage.totalBatches, 3);
    assert.equal(plan.proposals.flatMap(p => p.evidence).length, 80, 'unprocessed tracks must stay untouched');
    assert.equal(f.calls.filter(c => c[0] === 'commit').length, 0);
    f.run.apply({ id: plan.id, picks: plan.proposals.map(p => ({ id: p.id })) });
    assert.equal(f.calls.filter(c => c[0] === 'commit').length, 1);
    assert.equal(f.run.stopHere(), false);
});

test('regular mode rejects stop-here while the batch keeps running', async () => {
    const pending = deferred(), entered = deferred();
    const f = fixture({ dev: true, store: { devMode: false }, input: musicSnapshot(81, () => 'Album'), answer: async () => { entered.resolve(); await pending.promise; return '{"proposals":[]}'; } });
    const preview = f.run.preview({ scope: 'music' });
    await entered.promise;
    assert.equal(f.run.stopHere(), false);
    pending.resolve();
    await preview;
    assert.equal(f.calls.filter(c => c[0] === 'ask').length, 2);
});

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

test('pass 2 coverage reaches the preview and refine results', async () => {
    const albumFor = i => i < 40 ? 'Naruto A' : i < 80 ? 'Bleach' : i < 160 ? 'Filler' : 'Naruto B';
    const { run } = fixture({
        input: musicSnapshot(161, albumFor),
        answer: musicAnswer(prompt => {
            const naruto = prompt.split('\n').filter(l => l.startsWith('{"token"')).map(l => JSON.parse(l)).filter(s => s.label.includes('Naruto')).map(s => s.token);
            return JSON.stringify({ relations: [{ type: 'umbrella', sets: naruto, label: 'Naruto' }] });
        }),
    });
    const plan = await run.preview({ mode: 'organize', scope: 'music' });
    assert.ok(plan.coverage, 'preview exposes coverage');
    assert.ok(plan.coverage.calls >= 1, 'pass 2 ran');
    const refined = await run.refine({ id: plan.id, text: 'keep them together', names: {} });
    assert.ok(refined.coverage, 'refine exposes coverage');
    assert.ok(refined.coverage.calls >= 1, 'refine re-runs pass 2');
});

test('cancellation during pass 2 aborts the preview without committing', async () => {
    const pending = deferred();
    let pass2Started = false;
    const { run, calls } = fixture({
        input: musicSnapshot(81, () => 'Album A'),
        answer: async text => {
            if (text.startsWith('You are reviewing groups')) { pass2Started = true; return pending.promise; }
            const listed = JSON.parse(text.slice(text.indexOf('{"files":')));
            const files = listed.files;
            return JSON.stringify({ proposals: [{ name: 'Album A', why: 'a', evidence: files.map(f => f.id), create: [{ token: 'new0', kind: 'group', division: 'music', role: 'set', label: 'Album A' }], changes: files.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: f.groupId, after: 'new0' })) }] });
        },
    });
    const preview = run.preview({ mode: 'organize', scope: 'music' });
    for (let i = 0; i < 1000 && !pass2Started; i++) await new Promise(r => setImmediate(r));
    assert.ok(pass2Started, 'pass 2 began before cancellation');
    run.cancel();
    pending.resolve('{"relations":[]}');
    await assert.rejects(preview, /cancel|out of date/i);
    assert.equal(calls.filter(c => c[0] === 'commit').length, 0);
});

const oneFile = { revision: 1, scope: 'video', keys: new Set(['a']), files: [{ id: 'a', kind: 'video', division: 'video', name: 'A' }], groups: [], sections: [],
    state: { groups: [], sections: [], assets: [], placements: [], exclusions: [], pending: [] } };
const thisMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

test('preview refuses to start when the monthly AI limit is already used', async () => {
    const { run, calls } = fixture({ input: oneFile, store: { aiBudgetK: 1, aiSpend: { month: thisMonth(), input: 1000, output: 0, calls: 1 } } });
    await assert.rejects(run.preview({ mode: 'organize', scope: 'video' }), /monthly AI budget/);
    assert.equal(calls.some(c => c[0] === 'ask'), false);
});

test('a run that crosses the limit is recorded, stops, and commits nothing', async () => {
    const { run, calls, store } = fixture({ input: oneFile, usage: { input: 2000, output: 0 }, store: { aiBudgetK: 1 } });
    await assert.rejects(run.preview({ mode: 'organize', scope: 'video' }), /monthly AI budget/);
    assert.equal(store.aiSpend.input, 2000);
    assert.equal(calls.some(c => c[0] === 'commit'), false);
});


test('affected organization reports committed IDs only and failed commits return no result', async () => {
    const f = fixture({ realCandidate: true, input: musicSnapshot(4, i => i < 2 ? 'Accepted' : 'Rejected'), answer: musicAnswer() });
    const plan = await f.run.preview({ scope: 'music' });
    const result = f.run.apply({ id: plan.id, picks: [{ id: plan.proposals[0].id, name: 'Renamed accepted' }] });
    const committed = f.calls.find(c => c[0] === 'commit')[1];
    assert.deepEqual(result.affectedAssetKeys, ['a0', 'a1']);
    assert.deepEqual(result.affectedGroupIds, committed.groups.map(g => g.id));
    assert.equal(committed.groups[0].label.value, 'Renamed accepted');
    assert.equal(committed.groups.length, 1);
    const failed = fixture({ realCandidate: true, input: musicSnapshot(2, () => 'Album'), answer: musicAnswer(), commit() { throw Error('disk failed'); } });
    const rejected = await failed.run.preview({ scope: 'music' });
    assert.throws(() => failed.run.apply({ id: rejected.id, picks: [{ id: rejected.proposals[0].id }] }), /disk failed/);
});


test('affected organization follows placement, inherited label, parent and section changes', () => {
    const group = (id, role, extra = {}) => ({ id, division: 'music', role, label: decision(id, 'ai'), ...extra });
    const state = musicSnapshot(2, () => '').state;
    state.groups = [group('old', 'umbrella'), group('next', 'umbrella'), group('album', 'set', { parent: decision('old', 'ai') }), group('other', 'set', { parent: decision('next', 'ai') })];
    state.placements[0].groupId = decision('album', 'ai');
    state.placements[1].groupId = decision('other', 'ai');
    state.sections = [{ id: 'disc', groupId: 'album', label: decision('Disc 1', 'ai') }];
    state.placements[0].section = decision('disc', 'ai');
    const scenarios = [
        [{ kind: 'placement', id: 'a0', field: 'groupId', before: 'album', after: 'other' }, ['old', 'other', 'next']],
        [{ kind: 'group', id: 'old', field: 'label', before: 'old', after: 'Renamed parent' }, ['album', 'old']],
        [{ kind: 'group', id: 'album', field: 'parent', before: 'old', after: 'next' }, ['album', 'old', 'next']],
        [{ kind: 'section', id: 'disc', field: 'label', before: 'Disc 1', after: 'Disc A' }, ['album', 'old']],
    ];
    for (const [change, ids] of scenarios) {
        const after = structuredClone(state);
        const row = after[change.kind + 's'].find(r => (r.id || r.assetKey) === change.id);
        row[change.field] = decision(change.after, 'ai');
        const result = require('../plugin/core/organizationproposals').affectedGrouping(state, after);
        assert.deepEqual(result.affectedAssetKeys, ['a0'], change.field);
        assert.deepEqual(result.affectedGroupIds.sort(), [...new Set(['album', ...ids])].sort(), change.field);
    }
});
