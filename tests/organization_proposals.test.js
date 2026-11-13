const test = require('node:test');
const assert = require('node:assert/strict');
const { proposalInput, compile, apply, clearScope, candidate } = require('../plugin/core/organizationproposals');
const { proposeOrganization } = require('../plugin/core/organize');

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
    await assert.rejects(proposeOrganization({ ask: async () => '{}' }, input), /two consecutive unreadable/);
    assert.equal(state.assets[0].division, null);
});

test('one protected AI suggestion does not fail an otherwise valid preview', async () => {
    const { state } = fixture();
    state.placements[0].groupId.origin = 'manual';
    const input = proposalInput({ revision: 0, state }, new Map(), 'music');
    const change = (id, before, after) => ({ kind: 'placement', id, field: 'groupId', before, after });
    const proposals = await proposeOrganization({ ask: async prompt => {
        const listed = JSON.parse(prompt.slice(prompt.indexOf('{"files":')));
        const [a, b] = listed.files;
        return JSON.stringify({ proposals: [
            { name: 'Protected', evidence: [a.id], create: [], changes: [change(a.id, a.groupId, b.groupId)] },
            { name: 'Allowed', evidence: [b.id], create: [], changes: [change(b.id, b.groupId, a.groupId)] },
        ] });
    } }, input);
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0].name, 'Allowed');
    assert.equal(proposals.skipped, 1);
});

test('one malformed AI suggestion is skipped, not fatal to the preview', async () => {
    const { state } = fixture();
    const input = proposalInput({ revision: 0, state }, new Map(), 'music');
    const proposals = await proposeOrganization({ ask: async prompt => {
        const listed = JSON.parse(prompt.slice(prompt.indexOf('{"files":')));
        const [a, b] = listed.files;
        return JSON.stringify({ proposals: [
            { name: 'Bad field', evidence: [a.id], create: [], changes: [{ kind: 'placement', id: a.id, field: 'title', before: null, after: 'x' }] },
            { name: 'Allowed', evidence: [b.id], create: [], changes: [{ kind: 'placement', id: b.id, field: 'groupId', before: b.groupId, after: a.groupId }] },
        ] });
    } }, input);
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0].name, 'Allowed');
    assert.equal(proposals.skipped, 1);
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

test('scoped removal previews exact selected members and preserves same-name video groups', () => {
    const { state } = fixture();
    state.groups[0].label.value = 'JoJo';
    state.groups[2].label.value = 'JoJo';
    state.placements[0].groupId.origin = 'ai';
    state.placements[1].groupId.origin = 'manual';
    const input = proposalInput({ revision: 1, state }, new Map(), 'music', { assetKeys: ['a'] });
    const preview = candidate(input, [], [], { mode: 'remove' });
    assert.deepEqual(preview.state, state);
    assert.equal(preview.units[0].id, 'remove-scope');
    assert.ok(preview.units[0].before.some(x => x.kind === 'placement' && x.id === 'a' && x.field === 'groupId' && x.value === 'album-a'));
    assert.ok(preview.units[0].before.some(x => x.display.includes('JoJo')));
    const accepted = candidate(input, [], [{ id: 'remove-scope' }], { mode: 'remove' }).state;
    assert.equal(accepted.placements[0].groupId.value, null);
    assert.equal(accepted.placements[1].groupId.value, 'album-b');
    assert.equal(accepted.placements[2].groupId.value, 'video-jojo');
    assert.ok(accepted.exclusions.some(e => e.assetKey === 'a' && e.kind === 'ungrouped'));
    assert.deepEqual(state.groups, fixture().state.groups.map((g, i) => ({ ...g, label: { ...g.label, value: i === 0 || i === 2 ? 'JoJo' : g.label.value } })));
});

test('group scope includes descendants and protected decisions survive default removal', () => {
    const { state } = fixture();
    state.groups.push({ id: 'music-parent', division: 'music', role: 'umbrella', label: decision('JoJo', 'ai') });
    state.groups[0].parent = decision('music-parent', 'ai');
    state.groups[1].parent = decision('music-parent', 'manual');
    state.placements[0].groupId.origin = 'ai';
    state.placements[1].groupId.origin = 'manual';
    const input = proposalInput({ revision: 1, state }, new Map(), 'music', { groupId: 'music-parent' });
    assert.deepEqual(new Set(input.keys), new Set(['a', 'b']));
    const result = candidate(input, [], [{ id: 'remove-scope' }], { mode: 'remove' }).state;
    assert.equal(result.placements[0].groupId.value, null);
    assert.equal(result.placements[1].groupId.value, 'album-b');
    assert.equal(result.groups.find(g => g.id === 'album-b').parent.value, 'music-parent');
    assert.equal(result.placements[2].groupId.value, 'video-jojo');
    const explicit = candidate(input, [], [{ id: 'remove-scope' }], { mode: 'remove', includeProtected: true }).state;
    assert.equal(explicit.placements[1].groupId.value, null);
    assert.ok(explicit.exclusions.some(e => e.assetKey === 'b' && e.kind === 'ungrouped'));
    const review = candidate(input, [], [], { mode: 'remove' });
    assert.deepEqual(review.units[0].counts, { items: 2, ungrouped: 1, groups: 1, sections: 0, retained: 1 });
});

test('explicit removal clears a manual section and its placement together', () => {
    const { state } = fixture();
    state.sections.push({ id: 'section-a', groupId: 'album-a', label: decision('Manual', 'manual') });
    state.placements[0].groupId.origin = 'manual';
    state.placements[0].section = decision('section-a', 'manual');
    const input = proposalInput({ revision: 1, state }, new Map(), 'music', { assetKeys: ['a'] });
    const removed = candidate(input, [], [{ id: 'remove-scope' }], { mode: 'remove', includeProtected: true }).state;
    assert.equal(removed.placements[0].groupId.value, null);
    assert.equal(removed.placements[0].section, undefined);
});

test('rebuild baseline clears AI choices, keeps manual ones, and rejected review is pure', () => {
    const { state } = fixture();
    state.placements[0].groupId.origin = 'ai';
    state.placements[1].groupId.origin = 'manual';
    const input = proposalInput({ revision: 1, state }, new Map(), 'music');
    input.proposalState = clearScope(state, input, { mode: 'rebuild' });
    assert.equal(input.proposalState.placements[0].groupId.value, null);
    assert.equal(input.proposalState.placements[1].groupId.value, 'album-b');
    const rejected = candidate(input, [], [], { mode: 'rebuild' });
    assert.deepEqual(rejected.state, state);
    assert.deepEqual(state.placements[0].groupId, decision('album-a', 'ai'));
});

test('moving a placement between groups drops its now-invalid section', () => {
    const { state } = fixture();
    state.sections.push({ id: 'disc', groupId: 'album-a', label: decision('Disc 1') });
    state.placements[0].section = decision('disc');
    const input = proposalInput({ revision: 0, state }, new Map(), 'music');
    const proposals = compile(input, { proposals: [{ name: 'Move', evidence: ['a'], create: [], changes: [
        { kind: 'placement', id: 'a', field: 'groupId', before: 'album-a', after: 'album-b' },
    ] }] }, state);
    apply(state, input, proposals, [{ id: proposals[0].id }]);
    assert.equal(state.placements[0].groupId.value, 'album-b');
    assert.equal(state.placements[0].section, undefined);
});

test('reparenting a group drops its now-invalid section', () => {
    const { state } = fixture();
    state.groups.push({ id: 'parent-1', division: 'music', role: 'umbrella', label: decision('Franchise 1') });
    state.groups.push({ id: 'parent-2', division: 'music', role: 'umbrella', label: decision('Franchise 2') });
    state.groups[0].parent = decision('parent-1');
    state.groups[0].section = decision('arc');
    state.sections.push({ id: 'arc', groupId: 'parent-1', label: decision('Arc 1') });
    const input = proposalInput({ revision: 0, state }, new Map(), 'music');
    const proposals = compile(input, { proposals: [{ name: 'Reparent', evidence: ['a'], create: [], changes: [
        { kind: 'group', id: 'album-a', field: 'parent', before: 'parent-1', after: 'parent-2' },
    ] }] }, state);
    apply(state, input, proposals, [{ id: proposals[0].id }]);
    assert.equal(state.groups[0].parent.value, 'parent-2');
    assert.equal(state.groups[0].section, undefined);
});

test('a move that strands a protected section is skipped, not applied', async () => {
    const { state } = fixture();
    state.sections.push({ id: 'disc', groupId: 'album-a', label: decision('Disc 1', 'manual') });
    state.placements[0].section = decision('disc', 'manual');
    const input = proposalInput({ revision: 0, state }, new Map(), 'music');
    const change = (id, before, after) => ({ kind: 'placement', id, field: 'groupId', before, after });
    const proposals = await proposeOrganization({ ask: async prompt => {
        const listed = JSON.parse(prompt.slice(prompt.indexOf('{"files":')));
        const [a, b] = listed.files;
        return JSON.stringify({ proposals: [{ name: 'Move', evidence: [a.id], create: [], changes: [change(a.id, a.groupId, b.groupId)] }] });
    } }, input);
    assert.equal(proposals.length, 0);
    assert.equal(proposals.skipped, 1);
});

test('rebuild unit preview equals selected candidate and keeps skipped AI placement', () => {
    const { state } = fixture();
    state.assets.push({ ...state.assets[0], key: 'c', path: '/root-one/c.mp3' });
    state.placements.push({ assetKey: 'c', groupId: decision('album-a', 'ai') });
    state.placements[0].groupId.origin = 'ai';
    state.placements[1].groupId.origin = 'ai';
    const input = proposalInput({ revision: 1, state }, new Map(), 'music');
    input.proposalState = clearScope(state, input, { mode: 'rebuild' });
    const proposals = compile(input, { proposals: [{ name: 'Rebuilt album', evidence: ['a', 'c'], create: [{ kind: 'group', token: 'new0', division: 'music', role: 'set', label: 'Rebuilt album' }], changes: [
        { kind: 'placement', id: 'a', field: 'groupId', before: null, after: 'new0' },
        { kind: 'placement', id: 'c', field: 'groupId', before: null, after: 'new0' },
    ] }] }, input.proposalState);
    const selected = candidate(input, proposals, [{ id: proposals[0].id }], { mode: 'rebuild' });
    const unit = selected.units[0];
    assert.ok(unit.before.some(x => x.kind === 'placement' && x.id === 'a' && x.value === 'album-a'));
    assert.ok(unit.after.some(x => x.kind === 'placement' && x.id === 'a' && x.displayValue === 'Rebuilt album'));
    assert.equal(selected.state.placements[1].groupId.value, 'album-b');
    assert.deepEqual(candidate(input, proposals, [], { mode: 'rebuild' }).state, state);
});

test('preview of a new group reads as plain lines, not raw state dumps', () => {
    const state = { groups: [], sections: [], assets: [], placements: [], exclusions: [], pending: [] };
    for (const k of ['w', 'x', 'y', 'z']) {
        state.assets.push({ key: k, source: 'local', kind: 'audio', path: `/m/${k}.mp3`, division: 'music' });
        state.placements.push({ assetKey: k, groupId: decision(null) });
    }
    const input = proposalInput({ revision: 0, state }, new Map(), 'music');
    const proposals = compile(input, { proposals: [{ name: 'Fresh', evidence: ['w', 'x', 'y', 'z'],
        create: [{ token: 'new0', kind: 'group', division: 'music', role: 'set', label: 'Fresh' }],
        changes: ['w', 'x', 'y', 'z'].map(id => ({ kind: 'placement', id, field: 'groupId', before: null, after: 'new0' })) }] }, state);
    const [unit] = candidate(input, proposals, [{ id: proposals[0].id }]).units;
    assert.ok(unit.afterLines.includes('New group “Fresh”'), unit.afterLines.join('|'));
    assert.ok(unit.afterLines.includes('Moves 4 files into “Fresh” (from: Not in a group)'), unit.afterLines.join('|'));
    for (const line of [...unit.beforeLines, ...unit.afterLines]) assert.ok(!/None|id:|[{}]|origin/.test(line), line);
});
