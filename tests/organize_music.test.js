const test = require('node:test');
const assert = require('node:assert/strict');
const { proposalInput, apply, candidate } = require('../plugin/core/organizationproposals');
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
        inventory.set(key, { title: `track${i}`, album, author: album ? 'Artist' : '' });
    }
    const state = { groups, sections: [], assets, placements, exclusions: [], pending: [] };
    tweak(state);
    return { state, input: proposalInput({ revision: 0, state }, inventory, scope) };
}

const SUMMER = i => (i >= 60 && i < 90 ? 'Summer OST' : '');

test('parser distinguishes valid empty JSON, salvaged rows, and unreadable responses', async () => {
    for (const answer of ['', 'no JSON', '{"proposals":[', '{"proposals":[' + '{"name":"unfinished']) {
        const { input } = musicInput(2, () => 'Album');
        await assert.rejects(proposeOrganization({ ask: async () => answer }, input), /model response/);
    }
    for (const answer of ['{"proposals":[]}', '```json\n{"proposals":[]}\n```']) {
        const { input } = musicInput(2, () => 'Album');
        const result = await proposeOrganization({ ask: async () => answer }, input);
        assert.equal(result.length, 0);
        assert.equal(result.coverage.processedFiles, 2);
        assert.equal(result.coverage.failedBatches, 0);
    }
    const row = { name: 'Album', evidence: ['A1', 'A2'], create: [{ token: 'new0', kind: 'group', division: 'music', role: 'set', label: 'Album' }],
        changes: ['A1', 'A2'].map(id => ({ kind: 'placement', id, field: 'groupId', before: null, after: 'new0' })) };
    const { input } = musicInput(2, () => 'Album');
    const rows = [];
    const result = await proposeOrganization({ ask: async (text, image, tokens, opts) => { opts.onResponse?.({ finish: 'PRIVATE UNKNOWN' }); return '{"proposals":[' + JSON.stringify(row) + ',{"name":'; } }, input, { trace: (event, fields) => rows.push({ event, ...fields }) });
    assert.equal(result.length, 1);
    assert.equal(rows.find(r => r.event === 'organize.reply').why, 'salvaged');
    assert.equal(rows.find(r => r.event === 'organize.reply').finish, 'unknown');
    assert.doesNotMatch(JSON.stringify(rows), /PRIVATE/);
    // A stray bare string between fields ("id":"A1","groupId","field":…) is dropped; the row still reads.
    const stray = JSON.stringify(row).replace('"field":"groupId"', '"groupId","field":"groupId"');
    assert.notEqual(stray, JSON.stringify(row));
    const repaired = await proposeOrganization({ ask: async () => '{"proposals":[' + stray + ',{"name":' }, input);
    assert.equal(repaired.length, 1);
    const malformed = await proposeOrganization({ ask: async () => '{"proposals":[null,3,{"evidence":[],"create":[],"changes":[]}]}' }, input);
    assert.equal(malformed.skippedWhy.invalid, 3);
    assert.equal(malformed.coverage.completedBatches, 1);
});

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

test('a new Music umbrella needs two albums even when it matches a Video umbrella', () => {
    const run = label => {
        const { input, state } = musicInput(1, () => 'Album', { groups: [umbrella('v1', 'Phineas and Ferb')] });
        const p = { id: 'p', name: label, why: '', status: 'changed', evidence: ['a0'], affected: [],
            create: [{ id: 'u', token: 'u', kind: 'group', division: 'music', role: 'umbrella', label }, { id: 's', token: 's', kind: 'group', division: 'music', role: 'set', label: 'Album', parent: 'u' }],
            changes: [{ kind: 'placement', id: 'a0', field: 'groupId', before: null, after: 's' }] };
        return () => apply(state, input, [p], [{ id: 'p' }], false);
    };
    assert.throws(run('Phineas and Ferb'), /single-child umbrella/);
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

test('AI parentId changes keep album-family proposals instead of discarding their tracks', async () => {
    const { input } = musicInput(4, i => i < 2 ? 'Aurora OST' : 'Aurora Piano');
    const fake = { ask: async text => {
        if (!text.startsWith('Suggest organization changes')) return '{"relations":[]}';
        const { files } = JSON.parse(text.slice(text.indexOf('{"files":')));
        return JSON.stringify({ proposals: [{ name: 'Aurora', evidence: files.map(f => f.id),
            create: [
                { token: 'new0', kind: 'group', division: 'music', role: 'umbrella', label: 'Aurora' },
                { token: 'new1', kind: 'group', division: 'music', role: 'set', label: 'Aurora OST' },
                { token: 'new2', kind: 'group', division: 'music', role: 'set', label: 'Aurora Piano' },
            ],
            changes: [
                ...['new1', 'new2'].map(id => ({ kind: 'group', id, field: 'parentId', before: null, after: 'new0' })),
                ...files.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: null, after: f.album === 'Aurora OST' ? 'new1' : 'new2' })),
            ],
        }] });
    } };
    const proposals = await proposeOrganization(fake, input);
    const result = candidate(input, proposals, proposals.map(p => ({ id: p.id }))).state;
    assert.equal(result.placements.filter(p => p.groupId.value).length, 4);
    const parent = result.groups.find(g => g.role === 'umbrella');
    assert.equal(parent.label.value, 'Aurora');
    for (const group of result.groups.filter(g => g.role === 'set')) assert.equal(group.parent.value, parent.id);
    assert.equal(proposals.skippedWhy.invalid, 0);
});

test('AI parentId aliases still respect manual and legacy parent protection', async () => {
    for (const origin of ['manual', 'legacy']) {
        const { input } = musicInput(2, () => 'Album', { groups: [umbrella('u', 'Family', 'music'),
            { id: 'old', division: 'music', role: 'set', label: decision('Album'), parent: decision(null, origin) }],
            tweak: s => s.placements.forEach(p => { p.groupId = decision('old'); }) });
        const proposals = await proposeOrganization({ ask: async text => {
            const { files, groups } = JSON.parse(text.slice(text.indexOf('{"files":')));
            return JSON.stringify({ proposals: [{ name: 'Family', evidence: [files[0].id], create: [], changes: [
                { kind: 'group', id: groups.find(g => g.label === 'Album').id, field: 'parentId', before: null, after: groups.find(g => g.label === 'Family').id },
            ] }] });
        } }, input);
        assert.equal(proposals.length, 0);
        assert.equal(proposals.skippedWhy.protected, 1);
        assert.equal(input.state.groups.find(g => g.id === 'old').parent.origin, origin);
    }
});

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

test('album integrity removes empty drafts and leaves isolated tracks ungrouped', async () => {
    const { input } = musicInput(3, i => i === 0 ? 'Single' : 'Album');
    const fake = client();
    const ask = fake.ask;
    fake.ask = async prompt => {
        const answer = JSON.parse(await ask(prompt));
        if (answer.proposals) answer.proposals[0].create.push(
            { token: 'new9', kind: 'group', division: 'music', role: 'set', label: 'Empty' },
            { token: 'new8', kind: 'section', groupId: answer.proposals[0].create[0].token, label: 'Unused disc' });
        return JSON.stringify(answer);
    };
    const proposals = await proposeOrganization(fake, input);
    const result = candidate(input, proposals, proposals.map(p => ({ id: p.id }))).state;
    assert.deepEqual(result.groups.map(g => g.label.value), ['Album']);
    assert.equal(result.sections.length, 0);
    assert.equal(result.placements[0].groupId.value, null);
    assert.equal(new Set(result.placements.slice(1).map(p => p.groupId.value)).size, 1);
    assert.equal(proposals.skipped, 1);
});

test('album integrity completion rescues a provisional singleton and prunes its stranded draft', async () => {
    const { input } = musicInput(3, () => 'Album');
    const fake = client(1);
    const ask = fake.ask;
    fake.ask = async prompt => {
        const answer = JSON.parse(await ask(prompt));
        if (answer.proposals) {
            answer.proposals.push({ name: 'Stranded', evidence: ['A2'],
                create: [{ token: 'new8', kind: 'group', division: 'music', role: 'set', label: 'Stranded' }, { token: 'new9', kind: 'section', groupId: 'new8', label: 'Disc' }],
                changes: [{ kind: 'placement', id: 'A2', field: 'groupId', before: null, after: 'new8' }] });
        }
        return JSON.stringify(answer);
    };
    const proposals = await proposeOrganization(fake, input);
    const result = candidate(input, proposals, proposals.map(p => ({ id: p.id }))).state;
    assert.deepEqual(result.groups.map(g => g.label.value), ['Album']);
    assert.equal(result.sections.length, 0);
    assert.ok(result.placements.every(p => p.groupId.value === result.groups[0].id));
});

test('album integrity rejects selected singleton units even when another unit supplies tracks', () => {
    const { input } = musicInput(2, () => 'Album');
    const first = { id: 'p', name: 'Album', affected: [], evidence: ['a0'],
        create: [{ id: 'g', token: 'new0', kind: 'group', division: 'music', role: 'set', label: 'Album' }],
        changes: [{ kind: 'placement', id: 'a0', field: 'groupId', before: null, after: 'g' }] };
    const second = { id: 'q', name: 'More', affected: [], evidence: ['a1'], create: [],
        changes: [{ kind: 'placement', id: 'a1', field: 'groupId', before: null, after: 'g' }] };
    assert.throws(() => candidate(input, [first, second], [{ id: 'p' }, { id: 'q' }]), /single-track album/);
    assert.equal(input.state.groups.length, 0);
});

test('album integrity reuses proven persisted album identity across repeated runs', async () => {
    const groups = [{ id: 'old', division: 'music', role: 'set', label: decision('Original', 'ai') }];
    const { input } = musicInput(4, () => 'Album', { groups, tweak: state => {
        state.placements[0].groupId = decision('old', 'ai');
        state.placements[1].groupId = decision('old', 'ai');
    } });
    const proposals = await proposeOrganization(client(), input);
    const result = candidate(input, proposals, proposals.map(p => ({ id: p.id }))).state;
    assert.deepEqual(result.groups.map(g => g.id), ['old']);
    assert.ok(result.placements.every(p => p.groupId.value === 'old'));
    const again = proposalInput({ revision: 1, state: result }, new Map(input.files.map(f => [f.id, { title: f.name, album: f.album, author: f.artist }])), 'music');
    const next = await proposeOrganization(client(), again);
    assert.deepEqual(candidate(again, next, next.map(p => ({ id: p.id }))).state.groups.map(g => g.id), ['old']);
});

test('album integrity only removes scoped AI groups emptied by acceptance', () => {
    for (const protection of ['none', 'source', 'manual', 'legacy', 'section', 'enrichment']) {
        const old = { id: 'old', division: 'music', role: 'set', label: decision('Old', ['source', 'manual', 'legacy'].includes(protection) ? protection : 'ai') };
        if (protection === 'enrichment') old.enrichment = decision({ version: 1, memberHash: 'a'.repeat(64), fields: {
            title: { value: 'Old', source: 'embedded-consensus', supporting: 1, keys: ['a0'] },
        } }, 'ai');
        const { input } = musicInput(3, () => '', { groups: [old, { ...old, id: 'unrelated' }], tweak: state => {
            state.placements[0].groupId = decision('old', 'ai');
            if (protection === 'section') state.sections.push({ id: 'section', groupId: 'old', label: decision('Disc', 'manual') });
        } });
        const p = { id: 'p', name: 'Album', evidence: ['a0', 'a1', 'a2'], affected: [],
            create: [{ id: 'new', token: 'new0', kind: 'group', division: 'music', role: 'set', label: 'Album' }],
            changes: input.files.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: f.groupId, after: 'new' })) };
        const result = candidate(input, [p], [{ id: 'p' }]).state;
        assert.equal(result.groups.some(g => g.id === 'old'), protection !== 'none', protection);
        assert.ok(result.groups.some(g => g.id === 'unrelated'));
        assert.equal(result.sections.length, protection === 'section' ? 1 : 0);
    }
});

test('album integrity preserves existing source, manual and legacy singleton albums', () => {
    for (const origin of ['source', 'manual', 'legacy']) {
        const { input } = musicInput(1, () => 'Single', { groups: [{ id: 'old', division: 'music', role: 'set', label: decision('Single', origin) }],
            tweak: state => { state.placements[0].groupId = decision('old', origin); } });
        assert.deepEqual(candidate(input, [], []).state, input.state);
    }
});

test('album integrity keeps numbered and non-Latin album evidence distinct', async () => {
    for (const albums of [['Album Part 1', 'Album Part 2'], ['音楽', '映画']]) {
        const { input } = musicInput(4, i => albums[Math.floor(i / 2)]);
        const proposals = await proposeOrganization(client(), input);
        const result = candidate(input, proposals, proposals.map(p => ({ id: p.id }))).state;
        assert.deepEqual(result.groups.map(g => g.label.value).sort(), [...albums].sort());
    }
});
