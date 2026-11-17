const test = require('node:test');
const assert = require('node:assert/strict');
const organization = require('../plugin/core/organization');
const { proposeOrganization, compatibleProposals } = require('../plugin/core/organize');
const { apply } = require('../plugin/core/organizationproposals');
const { fixture, fake } = require('../reports/bench-organizer-parallel.cjs');

const stub = () => ({ conn: { id: 'deepseek' }, ask: async (text, image, tokens, opts = {}) => {
    await new Promise(setImmediate);
    const r = fake(text); opts.onResponse?.(r.facts); return r.text;
} });
const outcome = fn => { try { fn(); return 'ok'; } catch (error) { return error.message; } };
const prop = (id, extra) => ({ id, name: id, create: [], changes: [], evidence: ['f17'], affected: [], why: '', status: 'changed', ...extra });

test('compatibleProposals runs the global validation a constant number of times', async () => {
    const f = fixture(2);
    const proposals = await proposeOrganization(stub(), f.input, {});
    assert.ok(proposals.length > 20);
    organization.stats.fullChecks = 0;
    await compatibleProposals(f.input, proposals);
    assert.ok(organization.stats.fullChecks <= 3, `${organization.stats.fullChecks} full checks`);
});

test('scoped apply() gives the same verdict as the full check for every scale proposal', async () => {
    const f = fixture(2);
    const proposals = await proposeOrganization(stub(), f.input, {});
    const run = (p, fullCheck) => outcome(() => apply(f.state, f.input, [p], [{ id: p.id }], false, false, { fullCheck }));
    for (const p of proposals) assert.equal(run(p, false), run(p, true));
});

test('scoped apply() rejects the same bad proposals as the full check', () => {
    const f = fixture(2);
    const music = f.state.groups.find(g => g.id === 'keep-music'), video = f.state.groups.find(g => g.id === 'keep-video');
    const bad = [
        prop('dup', { create: [{ token: 'a', kind: 'group', role: 'set', division: 'music', label: 'Dup', id: music.id }] }),
        prop('missing-group', { create: [{ token: 's', kind: 'section', groupId: 'missing', label: 'Sec', id: 'sec-x' }] }),
        prop('division', { changes: [{ kind: 'placement', id: 'f17', field: 'groupId', before: null, after: video.id }] }),
        prop('parent-set', { create: [{ token: 'a', kind: 'group', role: 'set', division: 'music', label: 'Child', id: 'child-x', parent: music.id }] }),
    ];
    for (const p of bad) {
        const full = outcome(() => apply(f.state, f.input, [p], [{ id: p.id }], false, false, { fullCheck: true }));
        assert.match(full, /^Invalid organization/, p.id);
        assert.equal(outcome(() => apply(f.state, f.input, [p], [{ id: p.id }], false)), full, p.id);
    }
    const excluded = { ...f.state, exclusions: [{ assetKey: 'f17', kind: 'ungrouped', decision: { value: true, origin: 'manual' } }] };
    const move = prop('excluded', { changes: [{ kind: 'placement', id: 'f17', field: 'groupId', before: null, after: music.id }] });
    assert.match(outcome(() => apply(excluded, f.input, [move], [{ id: move.id }], false)), /excluded asset/);
});

test('checkState with a scope finds the same corruption as the full walk', () => {
    const f = fixture(2);
    const music = f.state.groups.find(g => g.id === 'keep-music'), video = f.state.groups.find(g => g.id === 'keep-video');
    const cases = [
        ['duplicate group', s => s.groups.push({ ...music }), { groups: [music.id] }],
        ['section without group', s => s.sections.push({ id: 's1', groupId: 'nope', label: { value: 'x', origin: 'ai' } }), { sections: ['s1'] }],
        ['incompatible division', s => { s.placements.find(p => p.assetKey === 'f0').groupId.value = video.id; }, { assets: ['f0'] }],
        ['foreign section', s => { s.sections.push({ id: 's2', groupId: video.id, label: { value: 'x', origin: 'ai' } }); Object.assign(s.placements.find(p => p.assetKey === 'f0'), { section: { value: 's2', origin: 'ai' } }); }, { assets: ['f0'], sections: ['s2'] }],
        ['parent is a set', s => s.groups.push({ id: 'x', division: 'music', role: 'set', label: { value: 'x', origin: 'ai' }, parent: { value: music.id, origin: 'ai' } }), { groups: ['x'] }],
        ['album hash', s => { s.groups.find(g => g.id === music.id).albumIdentity = { origin: 'manual', value: { version: 1, source: 'musicbrainz', releaseGroupId: 'x', title: 'T', memberKeys: ['f0'], memberHash: 'bad' } }; }, { groups: [music.id] }],
    ];
    for (const [name, corrupt, scope] of cases) {
        const state = structuredClone(f.state);
        corrupt(state);
        const full = outcome(() => organization.checkState(state));
        assert.match(full, /^Invalid organization/, name);
        const scoped = { groups: new Set(scope.groups), sections: new Set(scope.sections), assets: new Set(scope.assets) };
        assert.equal(outcome(() => organization.checkState(state, scoped)), full, name);
    }
});
