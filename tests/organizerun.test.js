const test = require('node:test');
const assert = require('node:assert/strict');
const { createOrganizeRun } = require('../plugin/core/organizerun');
const { proposalInput } = require('../plugin/core/organizationproposals');

const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };
const decision = (value, origin = 'source') => ({ value, origin });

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
function fixture({ answer = async () => '{"proposals":[]}', commit = () => {}, input, refreshInventory, provider = 'fake', store = {}, usage = null, realCandidate = false } = {}) {
    const calls = [];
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
    const run = createOrganizeRun({ settings, organization,
        refreshInventory: refreshInventory && (() => { calls.push(['refresh']); return refreshInventory(snapshot); }),
        ai: { connection: () => { calls.push(['connection']); return {}; }, AiClient: class { constructor() { calls.push(['client']); } ask(...args) { calls.push(['ask']); if (usage) this.onUsage?.(usage); return answer(...args); } } },
        searcher: { cache: { clear: () => calls.push(['cache']) } } });
    return { run, calls, store };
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
