const test = require('node:test');
const assert = require('node:assert/strict');
const { proposalInput, compile, apply } = require('../plugin/core/organizationproposals');
const { proposeOrganization } = require('../plugin/core/organize');
const { createOrganizeRun } = require('../plugin/core/organizerun');

const decision = (value, origin = 'source') => ({ value, origin });
function fixture() {
    const state = { groups: [
        { id: 'album-a', division: 'music', role: 'set', label: decision('Fan album A') },
        { id: 'album-b', division: 'music', role: 'set', label: decision('Fan album B') },
        { id: 'video-jojo', division: 'video', role: 'umbrella', label: decision('JoJo') },
    ], sections: [], assets: [
        { key: 'a', source: 'local', kind: 'audio', path: '/root-one/a.mp3', division: 'music' },
        { key: 'b', source: 'local', kind: 'audio', path: '/root-two/b.mp3', division: 'music' },
        { key: 'v', source: 'local', kind: 'video', path: '/videos/jojo.mkv', division: 'video' },
    ], placements: [
        { assetKey: 'a', groupId: decision('album-a') },
        { assetKey: 'b', groupId: decision('album-b') },
        { assetKey: 'v', groupId: decision('video-jojo') },
    ], exclusions: [], pending: [] };
    const input = proposalInput({ revision: 3, state }, new Map(), 'audio');
    return { state, input };
}

test('cross-root fan albums join a new music parent, while video identity stays separate', () => {
    const { state, input } = fixture();
    const original = structuredClone(state);
    const proposals = compile(input, { proposals: [{ name: 'JoJo', evidence: ['a', 'b'], create: [{ kind: 'group', token: 'new0', division: 'music', role: 'umbrella', label: 'JoJo' }], changes: [
        { kind: 'group', id: 'album-a', field: 'parent', before: null, after: 'new0' },
        { kind: 'group', id: 'album-b', field: 'parent', before: null, after: 'new0' },
    ] }] }, state);
    assert.deepEqual(state, original);
    apply(state, input, proposals, [{ id: proposals[0].id }]);
    const parent = state.groups.find(g => g.id === state.groups.find(g => g.id === 'album-a').parent.value);
    assert.equal(parent.label.value, 'JoJo');
    assert.equal(parent.division, 'music');
    assert.equal(state.groups.find(g => g.id === 'album-b').parent.value, parent.id);
    assert.equal(state.groups.find(g => g.id === 'video-jojo').parent, undefined);
});

test('rejects foreign IDs, protected edits, single-child umbrellas, and invalid subsets', () => {
    const { state, input } = fixture();
    const base = structuredClone(state);
    const row = { name: 'New', evidence: ['a'], create: [], changes: [{ kind: 'placement', id: 'a', field: 'groupId', before: 'album-a', after: 'album-b' }] };
    assert.throws(() => compile(input, { proposals: [{ ...row, changes: [{ ...row.changes[0], id: 'v' }] }] }, state), /foreign ID|scope escape/);
    assert.throws(() => compile(input, { proposals: [{ ...row, evidence: ['foreign'] }] }, state), /foreign evidence/);
    state.placements[0].groupId.origin = 'manual';
    assert.throws(() => compile(input, { proposals: [row] }, state), /protected decision/);
    state.placements[0].groupId.origin = 'source';
    assert.throws(() => compile(input, { proposals: [{ ...row, create: [{ token: 'new0', kind: 'group', division: 'music', role: 'umbrella', label: 'Single' }], changes: [{ kind: 'group', id: 'album-a', field: 'parent', before: null, after: 'new0' }] }] }, state), /single-child/);
    assert.deepEqual(state, base);
});

test('Auto audio is presented without a root rewrite and malformed AI output fails', async () => {
    const { state } = fixture();
    state.assets[0].division = null;
    state.placements[0].groupId = decision(null);
    const input = proposalInput({ revision: 0, state }, new Map(), 'audio');
    assert.equal(input.files.find(f => f.id === 'a').division, null);
    assert.ok(!proposalInput({ revision: 0, state }, new Map(), 'music').files.some(f => f.id === 'a'));
    await assert.rejects(proposeOrganization({ ask: async () => '{}' }, input), /model response/);
    assert.equal(state.assets[0].division, null);
});

test('Auto audio can resolve to Music and enter an album in one atomic unit', () => {
    const { state } = fixture();
    state.assets[0].division = null;
    state.placements[0].groupId = decision(null);
    const input = proposalInput({ revision: 0, state }, new Map(), 'audio');
    const proposals = compile(input, { proposals: [{ name: 'Fan OST', evidence: ['a'], create: [{ token: 'new0', kind: 'group', division: 'music', role: 'set', label: 'Fan OST' }], changes: [
        { kind: 'asset', id: 'a', field: 'division', before: null, after: 'music' },
        { kind: 'placement', id: 'a', field: 'groupId', before: null, after: 'new0' },
    ] }] }, state);
    apply(state, input, proposals, [{ id: proposals[0].id }]);
    assert.equal(state.assets[0].division, 'music');
    assert.equal(state.placements[0].groupId.origin, 'ai');
    assert.ok(state.groups.find(g => g.id === state.placements[0].groupId.value));
});

test('dialog map, sort, and accept keep canonical IDs and selected changes', async () => {
    const { state, input } = fixture();
    const saved = structuredClone(state);
    let accepted = 0;
    const run = createOrganizeRun({
        settings: { get: key => key === 'aiProvider' ? 'fake' : null },
        organization: { proposalInput: () => input, applyCanonicalProposals: (snapshot, proposals, picks) => { assert.equal(snapshot.revision, 3); apply(state, snapshot, proposals, picks); accepted++; } },
        ai: { connection: () => ({}), AiClient: class { ask(prompt) { const listed = JSON.parse(prompt.slice(prompt.lastIndexOf('\n') + 1)); return JSON.stringify({ proposals: [{ name: 'JoJo', why: 'Both albums share a work', evidence: listed.files.map(f => f.id), create: [{ token: 'new0', kind: 'group', division: 'music', role: 'umbrella', label: 'JoJo' }], changes: [
            { kind: 'group', id: listed.groups[0].id, field: 'parent', before: null, after: 'new0' },
            { kind: 'group', id: listed.groups[1].id, field: 'parent', before: null, after: 'new0' },
        ] }] }); } } },
        progressTo() {}, searcher: { cache: { clear() {} } },
    });
    const mapped = await run.map({ scope: 'music' });
    assert.equal(mapped.canonical, true);
    assert.deepEqual(state, saved);
    const sorted = await run.sort({ id: mapped.id, list: mapped.list });
    assert.equal(sorted.proposals.length, 1);
    assert.equal(sorted.proposals[0].tree[0].items.length, 2);
    run.apply({ id: mapped.id, picks: [{ id: sorted.proposals[0].id, name: 'JoJo' }] });
    assert.equal(accepted, 1);
    assert.equal(state.groups.find(g => g.id === 'album-a').parent.value, state.groups.find(g => g.id === 'album-b').parent.value);
    assert.throws(() => run.apply({ id: mapped.id }), /out of date/);
});

test('Fix albums rejects a sound-pack proposal before review', async () => {
    const { input } = fixture();
    const run = createOrganizeRun({
        settings: { get: key => key === 'aiProvider' ? 'fake' : null },
        organization: { proposalInput: () => input, applyCanonicalProposals: () => { throw new Error('must not save'); } },
        ai: { connection: () => ({}), AiClient: class { ask(prompt) { const listed = JSON.parse(prompt.match(/\n(\{"files":.*\})/)[1]); return JSON.stringify({ proposals: [{ name: 'Sounds', evidence: [listed.files[0].id], create: [{ token: 'new0', kind: 'group', division: 'sfx', role: 'set', label: 'Sounds' }], changes: [] }] }); } } },
        progressTo() {}, searcher: { cache: { clear() {} } },
    });
    await assert.rejects(run.fixAlbums(), /Fix albums may change music albums only/);
});
