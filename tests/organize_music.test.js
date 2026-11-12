const test = require('node:test');
const assert = require('node:assert/strict');
const { proposalInput, apply } = require('../plugin/core/organizationproposals');
const { proposeOrganization, albumBatches, completeAlbums } = require('../plugin/core/organize');

const decision = (value, origin = 'source') => ({ value, origin });
const umbrella = (id, label, division = 'video') => ({ id, division, role: 'umbrella', label: decision(label, 'ai') });

// n ungrouped music files; albumFor(i) is the album tag. tweak(state) may edit placements/groups first.
function musicInput(n, albumFor, { groups = [], tweak = () => {}, scope = 'music', kind = 'audio', division = 'music' } = {}) {
    const assets = [], placements = [], inventory = new Map();
    for (let i = 0; i < n; i++) {
        const key = `a${i}`;
        assets.push({ key, source: 'local', kind, path: `C:/Users/x/Music/a${i}.mp3`, division });
        placements.push({ assetKey: key, groupId: decision(null) });
        const album = albumFor(i);
        inventory.set(key, { title: `track${i}`, album, artist: album ? 'Artist' : '' });
    }
    const state = { groups, sections: [], assets, placements, exclusions: [], pending: [] };
    tweak(state);
    return { state, input: proposalInput({ revision: 0, state }, inventory, scope) };
}

const SUMMER = i => (i >= 60 && i < 90 ? 'Summer OST' : '');

test('albumBatches keeps an album in one batch', () => {
    const files = Array.from({ length: 100 }, (_, i) => ({ id: `a${i}`, album: i >= 60 && i < 90 ? 'Summer OST' : `Single ${i}`, artist: 'A', folder: '/m' }));
    const batches = albumBatches(files);
    const home = batches.filter(b => b.some(f => f.album === 'Summer OST'));
    assert.equal(home.length, 1);
    assert.equal(home[0].filter(f => f.album === 'Summer OST').length, 30);
    assert.ok(batches.every(b => b.length <= 80));
    assert.equal(batches.flat().length, 100);
});

test('completeAlbums adds leftover and folder-grouped tracks, never hand-placed ones', () => {
    const { input } = musicInput(30, i => 'Summer OST', {
        groups: [{ id: 'gf', division: 'music', role: 'set', label: decision('Folder X', 'ai') }, { id: 'gm', division: 'music', role: 'set', label: decision('Mine', 'manual') }],
        tweak: s => { s.placements[29].groupId = decision('gf', 'ai'); s.placements[28].groupId = decision('gm', 'manual'); },
    });
    const keys = input.files.map(f => f.id);
    const proposals = [{
        id: 'p1', name: 'Summer OST', why: 'x', status: 'changed', evidence: keys.slice(0, 28), affected: ['g1'],
        create: [{ id: 'g1', token: 'new0', kind: 'group', division: 'music', role: 'set', label: 'Summer OST' }],
        changes: keys.slice(0, 28).map(id => ({ kind: 'placement', id, field: 'groupId', before: null, after: 'g1' })),
    }];
    const out = completeAlbums(input, proposals);
    const combined = structuredClone(input.state);
    apply(combined, input, out, out.map(p => ({ id: p.id })), true);
    const group = k => combined.placements.find(p => p.assetKey === k).groupId.value;
    assert.deepEqual([group('a27'), group('a29')], ['g1', 'g1']);
    assert.equal(group('a28'), 'gm');
});

test('a new Music umbrella with one album is allowed only when it matches a Video umbrella', () => {
    const run = label => {
        const { input, state } = musicInput(1, () => 'Album', { groups: [umbrella('v1', 'Phineas and Ferb')] });
        const p = { id: 'p', name: label, why: '', status: 'changed', evidence: ['a0'], affected: [],
            create: [{ id: 'u', token: 'u', kind: 'group', division: 'music', role: 'umbrella', label }, { id: 's', token: 's', kind: 'group', division: 'music', role: 'set', label: 'Album', parent: 'u' }],
            changes: [{ kind: 'placement', id: 'a0', field: 'groupId', before: null, after: 's' }] };
        return () => apply(state, input, [p], [{ id: 'p' }], false);
    };
    assert.doesNotThrow(run('Phineas and Ferb'));
    assert.throws(run('Random hits'), /single-child umbrella/);
});

function client(partial = 1e9) {
    const prompts = [];
    return { prompts, conn: { id: 'anthropic' }, ask: async text => {
        prompts.push(text);
        if (!text.startsWith('Suggest organization changes')) return '{"relations":[]}';
        const listed = JSON.parse(text.slice(text.indexOf('{"files":')));
        const by = new Map();
        for (const f of listed.files) if (f.album) by.set(f.album, [...(by.get(f.album) || []), f]);
        return JSON.stringify({ proposals: [...by].map(([album, fs], i) => ({
            name: album, why: 'same album', evidence: fs.map(f => f.id),
            create: [{ token: `new${i}`, kind: 'group', division: 'music', role: 'set', label: album }],
            changes: fs.slice(0, partial).map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: f.groupId, after: `new${i}` })),
        })) });
    } };
}

test('music pass-1 prompts list known franchises; video ones do not', async () => {
    const groups = [umbrella('v1', 'Phineas and Ferb'), umbrella('v2', "JoJo's Bizarre Adventure")];
    const m = musicInput(3, () => 'Album', { groups });
    const mc = client();
    await proposeOrganization(mc, m.input, {});
    assert.match(mc.prompts[0], /Known franchises/);
    assert.match(mc.prompts[0], /"Phineas and Ferb"/);
    assert.match(mc.prompts[0], /"JoJo's Bizarre Adventure"/);
    const v = musicInput(3, () => '', { groups, scope: 'video', kind: 'video', division: 'video' });
    const vc = client();
    await proposeOrganization(vc, v.input, {});
    assert.doesNotMatch(vc.prompts[0], /Known franchises/);
});

test('end to end: partial per-batch albums still end with every track placed', async () => {
    const { input } = musicInput(130, SUMMER);
    const proposals = await proposeOrganization(client(20), input, {});
    const combined = structuredClone(input.state);
    apply(combined, input, proposals, proposals.map(p => ({ id: p.id })), true);
    const groups = new Set();
    for (let i = 60; i < 90; i++) groups.add(combined.placements.find(p => p.assetKey === `a${i}`).groupId.value);
    assert.equal(groups.size, 1);
    assert.notEqual([...groups][0], null);
});
