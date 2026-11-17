const test = require('node:test');
const assert = require('node:assert/strict');
const { proposalInput, apply, candidate } = require('../plugin/core/organizationproposals');
const { proposeOrganization } = require('../plugin/core/organize');

async function run({ labels = Array(4).fill("Five Nights at Freddy's"), existing = false, merge = false } = {}) {
    const groups = existing ? [{ id: 'existing', division: 'music', role: 'umbrella', label: { value: "Five Nights at Freddy's", origin: 'manual' } }, ...[0, 1].map(i => ({ id: 'old' + i, division: 'music', role: 'set', label: { value: 'Old album ' + i, origin: 'source' }, parent: { value: 'existing', origin: 'manual' } }))] : [];
    const state = { groups, sections: [], assets: [], placements: [], exclusions: [], pending: [] }, inventory = new Map();
    for (let i = 0; i < 320; i++) {
        const key = 'a' + i;
        state.assets.push({ key, source: 'local', kind: 'audio', division: 'music', path: 'C:/fixture/' + key + '.mp3' });
        state.placements.push({ assetKey: key, groupId: { value: null, origin: 'source' } });
        inventory.set(key, { title: key, album: 'Album ' + Math.floor(i / 40), author: 'Artist' });
    }
    const input = proposalInput({ revision: 0, state }, inventory, 'music');
    let batch = 0;
    const client = { conn: { id: 'anthropic' }, ask: async text => {
        if (!text.startsWith('Suggest organization changes')) {
            const summaries = text.split('\n').filter(l => l.startsWith('{"token"')).map(JSON.parse);
            return JSON.stringify({ relations: merge ? [{ type: 'merge', sets: summaries.filter(g => g.role === 'umbrella').map(g => g.token) }] : [] });
        }
        const listed = JSON.parse(text.slice(text.indexOf('{"files":')));
        const albums = [...new Set(listed.files.map(f => f.album))];
        return JSON.stringify({ proposals: [{ name: 'Franchise', why: 'Related albums', evidence: listed.files.map(f => f.id),
            create: [{ token: 'new0', kind: 'group', division: 'music', role: 'umbrella', label: labels[batch++] }, ...albums.map((label, i) => ({ token: 'new' + (i + 1), kind: 'group', division: 'music', role: 'set', label, parent: 'new0' }))],
            changes: listed.files.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: null, after: 'new' + (albums.indexOf(f.album) + 1) })) }] });
    } };
    const proposals = await proposeOrganization(client, input);
    const result = candidate(input, proposals, proposals.map(p => ({ id: p.id })));
    return { state, input, proposals, result: result.state };
}

test('identical franchise parents coalesce across four batches without requiring AI review', async () => {
    const { state, input, proposals, result } = await run();
    assert.equal(result.groups.filter(g => g.role === 'umbrella').length, 1);
    assert.equal(result.groups.filter(g => g.role === 'set').length, 8);
    assert.equal(result.placements.filter(p => p.groupId.value).length, 320);
    assert.equal(state.groups.length, 0, 'preview does not mutate original');
    for (const p of proposals) {
        const partial = candidate(input, proposals, [{ id: p.id }]).state;
        assert.equal(partial.groups.filter(g => g.role === 'umbrella').length, 1);
    }
});

test('review can resolve franchise aliases without merging distinct albums', async () => {
    const { result } = await run({ labels: ['FNAF', "Five Nights at Freddy's", "Five Nights at Freddy's", "Five Nights at Freddy's"], merge: true });
    assert.equal(result.groups.filter(g => g.role === 'umbrella').length, 1);
    assert.equal(result.groups.filter(g => g.role === 'set').length, 8);
});

test('later runs reuse a protected existing parent without changing its decisions', async () => {
    const { state, result } = await run({ existing: true });
    assert.equal(result.groups.filter(g => g.role === 'umbrella').length, 1);
    assert.deepEqual(result.groups.find(g => g.id === 'existing'), state.groups[0]);
    assert.ok(result.groups.filter(g => g.role === 'set').every(g => g.parent.value === 'existing'));
});

test('different franchise names remain separate without evidence from review', async () => {
    const { result } = await run({ labels: ['FNAF', 'Other franchise', 'Another franchise', 'Unrelated franchise'] });
    assert.equal(result.groups.filter(g => g.role === 'umbrella').length, 4);
});

test('distinct non-Latin and numbered franchise names are not collapsed', async () => {
    const { result } = await run({ labels: ['作品一', '作品二', 'Franchise Part 1', 'Franchise Part 2'] });
    assert.equal(result.groups.filter(g => g.role === 'umbrella').length, 4);
});

test('alias review reuses a protected persisted parent without renaming it', async () => {
    const { state, result } = await run({ existing: true, labels: Array(4).fill('FNAF'), merge: true });
    assert.equal(result.groups.filter(g => g.role === 'umbrella').length, 1);
    assert.deepEqual(result.groups.find(g => g.id === 'existing'), state.groups[0]);
    assert.ok(result.groups.filter(g => g.role === 'set').every(g => g.parent.value === 'existing'));
});

test('pass 1 asks without hidden reasoning', async () => {
    const efforts = [];
    const { proposalInput: pi } = require('../plugin/core/organizationproposals');
    const state = { groups: [], sections: [], assets: [], placements: [], exclusions: [], pending: [] }, inventory = new Map();
    for (let i = 0; i < 4; i++) {
        state.assets.push({ key: 'a' + i, source: 'local', kind: 'audio', division: 'music', path: 'C:/fixture/a' + i + '.mp3' });
        state.placements.push({ assetKey: 'a' + i, groupId: { value: null, origin: 'source' } });
        inventory.set('a' + i, { title: 'a' + i });
    }
    const client = { conn: { id: 'deepseek' }, ask: async (text, img, n, o = {}) => { if (text.startsWith('Suggest organization changes')) efforts.push(o.effort); return '{"proposals":[]}'; } };
    await proposeOrganization(client, pi({ revision: 0, state }, inventory, 'music'));
    assert.ok(efforts.length > 0);
    assert.deepEqual([...new Set(efforts)], ['none']);
});
