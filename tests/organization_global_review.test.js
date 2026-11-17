const test = require('node:test');
const assert = require('node:assert/strict');
const { proposalInput, apply } = require('../plugin/core/organizationproposals');
const { proposeOrganization } = require('../plugin/core/organize');

const decision = (value, origin = 'source') => ({ value, origin });

// A music library of n files, each mapped to an album by albumFor(i). Files are ungrouped so pass 1
// must create the groups. Paths include a private profile to prove pass 2 never re-sends them.
function musicInput(n, albumFor, groups = []) {
    const assets = [], placements = [], inventory = new Map();
    for (let i = 0; i < n; i++) {
        const key = `a${i}`;
        assets.push({ key, source: 'local', kind: 'audio', path: `C:/Users/noahp/Music/a${i}.mp3`, division: 'music' });
        placements.push({ assetKey: key, groupId: decision(null) });
        const album = albumFor(i);
        inventory.set(key, { title: `track${i}`, album, author: album ? `artist-${album}` : '' });
    }
    const state = { groups, sections: [], assets, placements, exclusions: [], pending: [] };
    const input = proposalInput({ revision: 0, state }, inventory, 'music');
    return { state, input };
}

// The pass-1 answer groups each batch's files by their listed album into one set per album.
function pass1Response(text) {
    const listed = JSON.parse(text.slice(text.indexOf('{"files":')));
    const byAlbum = new Map();
    for (const f of listed.files) {
        if (!f.album) continue;
        if (!byAlbum.has(f.album)) byAlbum.set(f.album, []);
        byAlbum.get(f.album).push(f);
    }
    const proposals = [];
    let i = 0;
    for (const [album, files] of byAlbum) {
        const token = `new${i++}`;
        proposals.push({
            name: album, why: 'same album', evidence: files.map(f => f.id),
            create: [{ token, kind: 'group', division: 'music', role: 'set', label: album }],
            changes: files.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: f.groupId, after: token })),
        });
    }
    return JSON.stringify({ proposals });
}

function parseSummaries(prompt) {
    return prompt.split('\n').filter(line => line.startsWith('{"token"')).map(line => JSON.parse(line));
}

function fakeClient({ conn = { id: 'anthropic' }, pass2 = () => JSON.stringify({ relations: [] }) } = {}) {
    const prompts = { pass1: [], pass2: [] };
    const client = {
        conn,
        ask: async text => {
            if (text.startsWith('Suggest organization changes')) { prompts.pass1.push(text); return pass1Response(text); }
            if (text.startsWith('You are reviewing groups')) { prompts.pass2.push(text); return pass2(text); }
            throw new Error('unexpected prompt: ' + text.slice(0, 60));
        },
    };
    return { client, prompts };
}

function applyAll(input, state, proposals) {
    const combined = structuredClone(state);
    apply(combined, input, proposals, proposals.map(p => ({ id: p.id })), true);
    return combined;
}

test('stop during global review keeps completed proposals and makes no further AI calls', async () => {
    const { input, state } = musicInput(161, i => 'Album ' + Math.floor(i / 40));
    let stop = false;
    const { client, prompts } = fakeClient({ pass2: () => { stop = true; return '{"relations":[]}'; } });
    const proposals = await proposeOrganization(client, input, { shouldStop: () => stop });
    assert.equal(prompts.pass2.length, 1);
    assert.equal(proposals.coverage.stoppedEarly, true);
    assert.equal(proposals.coverage.incomplete, true);
    assert.ok(proposals.length > 0);
    assert.doesNotThrow(() => applyAll(input, state, proposals));
});

test('related sets in distant batches share one umbrella without collapsing a distinct album', async () => {
    const albumFor = i => i < 40 ? 'Naruto OST Vol 1' : i < 80 ? 'Bleach OST' : i < 160 ? 'Filler' : 'Naruto OST Vol 2';
    const { state, input } = musicInput(162, albumFor);
    const original = structuredClone(state);
    const { client, prompts } = fakeClient({
        pass2: prompt => {
            const naruto = parseSummaries(prompt).filter(s => s.label.toLowerCase().includes('naruto')).map(s => s.token);
            return JSON.stringify({ relations: [{ type: 'umbrella', sets: naruto, label: 'Naruto' }] });
        },
    });
    const proposals = await proposeOrganization(client, input, {});
    // preview never mutates the input
    assert.deepEqual(input.state, original);
    // pass 2 ran (three batches, four new groups)
    assert.ok(proposals.coverage.calls >= 1, 'pass 2 should make a review call');
    const combined = applyAll(input, state, proposals);
    const naruto = combined.groups.find(g => g.label.value === 'Naruto');
    assert.equal(naruto.role, 'umbrella');
    const children = combined.groups.filter(g => g.parent?.value === naruto.id).map(g => g.label.value).sort();
    assert.deepEqual(children, ['Naruto OST Vol 1', 'Naruto OST Vol 2']);
    // distinct album stays top-level and untouched
    const bleach = combined.groups.find(g => g.label.value === 'Bleach OST');
    assert.equal(bleach.parent, undefined);
    assert.equal(bleach.division, 'music');
    // summaries were used, not file lists
    assert.ok(prompts.pass2.length > 0);
    for (const p of prompts.pass2) {
        assert.ok(!p.includes('C:/Users') && !p.includes('/Music') && !p.includes('.mp3'), 'pass 2 must not re-send paths');
        assert.ok(!p.includes('"files"'), 'pass 2 must not re-send file lists');
    }
});

test('duplicate sets across batches merge into one set with the exact union and no dangling ids', async () => {
    const albumFor = i => i < 40 ? 'Naruto OST' : i < 80 ? 'Bleach OST' : i < 160 ? 'Filler' : 'Naruto OST';
    const { state, input } = musicInput(162, albumFor);
    const { client } = fakeClient({
        pass2: prompt => {
            const dup = parseSummaries(prompt).filter(s => s.label === 'Naruto OST').map(s => s.token);
            return JSON.stringify({ relations: [{ type: 'merge', sets: dup, label: 'Naruto OST' }] });
        },
    });
    const proposals = await proposeOrganization(client, input, {});
    const combined = applyAll(input, state, proposals);
    const naruto = combined.groups.filter(g => g.label.value === 'Naruto OST');
    assert.equal(naruto.length, 1, 'duplicate sets collapse to one');
    const members = combined.placements.filter(p => p.groupId.value === naruto[0].id);
    assert.equal(members.length, 42, 'union of both batches');
    // no dangling ids: every placement points at a real group
    for (const p of combined.placements) if (p.groupId.value) assert.ok(combined.groups.some(g => g.id === p.groupId.value));
    // distinct album remains separate
    assert.equal(combined.groups.filter(g => g.label.value === 'Bleach OST').length, 1);
});

test('two same-label groups in one division are not merged when the AI proposes no relation', async () => {
    // Two batches propose the same label, but the review returns no relation; they must stay separate.
    const albumFor = () => 'Shared Label';
    const { state, input } = musicInput(160, albumFor); // two artists, two batches, same display label
    for (const f of input.files) f.artist = Number(f.id.slice(1)) < 80 ? 'Artist A' : 'Artist B';
    const { client } = fakeClient({ pass2: () => JSON.stringify({ relations: [] }) });
    const proposals = await proposeOrganization(client, input, {});
    const combined = applyAll(input, state, proposals);
    assert.equal(combined.groups.filter(g => g.label.value === 'Shared Label').length, 2, 'no merge without a relation');
});

test('zero additional calls for empty, single-batch and no-candidate runs', async () => {
    const empty = await proposeOrganization(fakeClient().client, musicInput(0, () => '').input, {});
    assert.equal(empty.coverage.calls, 0);
    const single = await proposeOrganization(fakeClient().client, musicInput(79, i => 'Album A').input, {});
    assert.equal(single.coverage.calls, 0, 'single batch never triggers pass 2');
    // no candidate: the AI creates no groups even with two batches
    const nocandidate = fakeClient();
    nocandidate.client.ask = async text => text.startsWith('Suggest organization changes') ? '{"proposals":[]}' : '{"relations":[]}';
    const result = await proposeOrganization(nocandidate.client, musicInput(161, i => 'Album A').input, {});
    assert.equal(result.coverage.calls, 0, 'no new groups means nothing to review');
});

test('reservation arithmetic includes the OpenAI multiplier and stays within 25% of pass 1', async () => {
    const albumFor = i => i < 40 ? 'Naruto OST Vol 1' : i < 80 ? 'Bleach OST' : i < 160 ? 'Filler' : 'Naruto OST Vol 2';
    const pass2 = prompt => {
        const naruto = parseSummaries(prompt).filter(s => s.label.toLowerCase().includes('naruto')).map(s => s.token);
        return JSON.stringify({ relations: [{ type: 'umbrella', sets: naruto, label: 'Naruto' }] });
    };
    const open = fakeClient({ conn: { id: 'openai' }, pass2 });
    const openResult = await proposeOrganization(open.client, musicInput(162, albumFor).input, {});
    assert.equal(openResult.coverage.estimated.output, 1500 * 4 * openResult.coverage.calls, 'OpenAI reserves max_completion_tokens (4x)');
    const plain = fakeClient({ conn: { id: 'anthropic' }, pass2 });
    const plainResult = await proposeOrganization(plain.client, musicInput(162, albumFor).input, {});
    assert.equal(plainResult.coverage.estimated.output, 1500 * plainResult.coverage.calls, 'non-OpenAI reserves max_tokens (1x)');
    // the sent pass-2 budget stays within 25% of pass 1's estimated input+output allowance
    const pass1Estimate = plain.prompts.pass1.reduce((sum, p) => sum + Buffer.byteLength(p, 'utf8') + 3000, 0);
    assert.ok(plainResult.coverage.estimated.input + plainResult.coverage.estimated.output <= Math.floor(pass1Estimate * 0.25) + 1);
});

test('a component larger than the compiler limit keeps its original pass-1 units', async () => {
    // 250 files of one album across four batches: merging them would exceed 200 changes, so the
    // relation is skipped and the per-batch sets are retained.
    const { state, input } = musicInput(250, () => 'Big Album');
    const { client } = fakeClient({
        pass2: prompt => {
            const all = parseSummaries(prompt).filter(s => s.label === 'Big Album').map(s => s.token);
            return JSON.stringify({ relations: [{ type: 'merge', sets: all, label: 'Big Album' }] });
        },
    });
    const proposals = await proposeOrganization(client, input, {});
    assert.ok(proposals.coverage.skippedRelations >= 1, 'oversized component is reported skipped');
    const combined = applyAll(input, state, proposals);
    // still four separate groups, each valid
    const big = combined.groups.filter(g => g.label.value === 'Big Album');
    assert.equal(big.length, 4, 'original pass-1 units are retained');
    for (const p of combined.placements) assert.ok(combined.groups.some(g => g.id === p.groupId.value));
});

test('a many-group library stays bounded: at most eight calls and truthful coverage', async () => {
    // A scaled proxy for the plan's 10k-asset fixture: >128 summaries force the indexed (windowed)
    // path, matching series labels are spread far apart in input order, and one label is shared
    // across every batch to exercise the common-key bucket. (The pre-existing apply() lookup is
    // O(n^2), so a literal 10k fixture would take minutes; a few hundred files reach the same path.)
    const albumFor = i => i % 3 === 0 ? `Series ${Math.floor(i / 250)}` : i % 3 === 1 ? 'Common' : `Album ${i}`;
    const { state, input } = musicInput(500, albumFor);
    const { client } = fakeClient({ pass2: () => JSON.stringify({ relations: [] }) });
    const proposals = await proposeOrganization(client, input, {});
    assert.ok(proposals.coverage.calls >= 1, 'the many-group library still gets a review');
    assert.ok(proposals.coverage.calls <= 8, 'pass 2 is capped at eight requests');
    // deterministic and truthful: reviewed, windows and unreviewed are finite and consistent
    assert.equal(typeof proposals.coverage.reviewed, 'number');
    assert.equal(typeof proposals.coverage.unreviewed, 'number');
    assert.ok(proposals.coverage.reviewed + proposals.coverage.unreviewed <= input.keys.size + 500);
    applyAll(input, state, proposals);
});

test('related sets can be placed under an existing umbrella named by the review', async () => {
    const albumFor = i => i < 40 ? 'Naruto OVA' : i < 80 ? 'Bleach' : i < 160 ? 'Filler' : 'Naruto Movie';
    // An existing (manual) umbrella already owns the franchise; pass 2 must reuse it, not create another.
    const { state, input } = musicInput(162, albumFor, [{ id: 'series-naruto', division: 'music', role: 'umbrella', label: decision('Naruto', 'manual') }]);
    const original = structuredClone(state);
    const { client } = fakeClient({
        pass2: prompt => {
            const sums = parseSummaries(prompt);
            const ova = sums.filter(s => s.label === 'Naruto OVA').map(s => s.token);
            const movie = sums.filter(s => s.label === 'Naruto Movie').map(s => s.token);
            const under = sums.filter(s => s.role === 'umbrella' && s.label === 'Naruto').map(s => s.token)[0];
            return JSON.stringify({ relations: [{ type: 'umbrella', sets: [...ova, ...movie], under }] });
        },
    });
    const proposals = await proposeOrganization(client, input, {});
    assert.deepEqual(input.state, original);
    const combined = applyAll(input, state, proposals);
    // no duplicate umbrella: only the manual one, and both new sets point at it
    assert.equal(combined.groups.filter(g => g.label.value === 'Naruto').length, 1);
    const umbrella = combined.groups.find(g => g.id === 'series-naruto');
    for (const name of ['Naruto OVA', 'Naruto Movie']) {
        const child = combined.groups.find(g => g.label.value === name);
        assert.equal(child.parent.value, umbrella.id, name + ' is under the existing umbrella');
    }
});

test('deselecting a composed relation unit leaves no dependent creation or placement', async () => {
    const albumFor = i => i < 40 ? 'Naruto OST Vol 1' : i < 80 ? 'Bleach OST' : i < 160 ? 'Filler' : 'Naruto OST Vol 2';
    const { state, input } = musicInput(162, albumFor);
    const { client } = fakeClient({
        pass2: prompt => {
            const naruto = parseSummaries(prompt).filter(s => s.label.toLowerCase().includes('naruto')).map(s => s.token);
            return JSON.stringify({ relations: [{ type: 'umbrella', sets: naruto, label: 'Naruto' }] });
        },
    });
    const proposals = await proposeOrganization(client, input, {});
    // The composed unit is the one creating the umbrella; every other unit stands alone.
    const relation = proposals.find(p => (p.create || []).some(c => c.role === 'umbrella'));
    assert.ok(relation, 'a composed umbrella unit exists');
    const others = proposals.filter(p => p !== relation);
    const { candidate } = require('../plugin/core/organizationproposals');
    const partial = candidate(input, proposals, others.map(p => ({ id: p.id })), { mode: 'organize' });
    for (const p of partial.state.placements) if (p.groupId.value) assert.ok(partial.state.groups.some(g => g.id === p.groupId.value), 'no dangling placements without the relation');
    assert.ok(!partial.state.groups.some(g => g.role === 'umbrella' && g.label.value === 'Naruto'), 'umbrella is absent when its unit is deselected');
});

test('pass-2 service failure keeps the valid pass-1 review and marks coverage incomplete', async () => {
    const albumFor = i => i < 40 ? 'Naruto OST Vol 1' : i < 80 ? 'Bleach OST' : i < 160 ? 'Filler' : 'Naruto OST Vol 2';
    const { state, input } = musicInput(162, albumFor);
    const { client } = fakeClient({ pass2: () => { throw new Error('pass 2 down'); } });
    const proposals = await proposeOrganization(client, input, {});
    assert.equal(proposals.coverage.incomplete, true);
    assert.equal(proposals.coverage.calls >= 1, true);
    // pass-1 units are still intact and valid on their own
    const combined = applyAll(input, state, proposals);
    for (const p of combined.placements) assert.ok(combined.groups.some(g => g.id === p.groupId.value));
});

test('prompts carry bounded hints and counts, not complete file lists or private paths', async () => {
    const albumFor = i => i < 40 ? 'Naruto OST Vol 1' : i < 80 ? 'Bleach OST' : i < 160 ? 'Filler' : 'Naruto OST Vol 2';
    const { client, prompts } = fakeClient({ pass2: prompt => { parseSummaries(prompt); return JSON.stringify({ relations: [] }); } });
    await proposeOrganization(client, musicInput(162, albumFor).input, {});
    assert.ok(prompts.pass2.length >= 1);
    for (const p of prompts.pass2) {
        assert.ok(p.includes('members') && p.includes('hints'), 'summaries include counts and hints');
        assert.ok(!p.includes('a0.mp3') && !p.includes('a160.mp3'), 'no individual file names');
        assert.ok(!p.includes('C:/Users') && !p.includes('noahp'), 'no private profile');
    }
    // each serialized summary stays within its 1 KiB budget
    for (const p of prompts.pass2) {
        for (const line of p.split('\n')) if (line.startsWith('{"token"')) assert.ok(Buffer.byteLength(line, 'utf8') <= 1024);
    }
});

test('a pass-1 answer cut off mid-JSON keeps its complete proposals instead of failing the preview', async () => {
    const { client } = fakeClient();
    const full = client.ask;
    client.ask = async text => {
        const raw = await full(text);
        return '```json\n' + raw.slice(0, raw.lastIndexOf('{"name"') + 20); // second proposal cut off
    };
    const { input } = musicInput(10, i => (i < 5 ? 'Album A' : 'Album B'));
    const proposals = await proposeOrganization(client, input, {});
    assert.equal(proposals.length, 1, 'the complete first proposal survives');
});

test('a pass-1 answer that is not JSON at all is skipped, not fatal, unless every batch fails', async () => {
    const { client } = fakeClient();
    client.ask = async () => 'Sorry, I cannot do that.';
    const { input } = musicInput(10, () => 'Album A');
    await assert.rejects(() => proposeOrganization(client, input, {}), /Invalid organization proposal: model response/);
});

test('proposals from different batches that clash when combined are filtered so the preview never throws', async () => {
    const groups = [
        { id: 'S1', division: 'music', role: 'set', label: decision('Set One') },
        { id: 'U1', division: 'music', role: 'umbrella', label: decision('Umbrella One') },
        { id: 'U2', division: 'music', role: 'umbrella', label: decision('Umbrella Two') },
    ];
    const { state, input } = musicInput(81, () => '', groups);
    const client = { conn: { id: 'anthropic' }, ask: async text => {
        if (!text.startsWith('Suggest organization changes')) return '{"relations":[]}';
        const listed = JSON.parse(text.slice(text.indexOf('{"files":')));
        const tok = label => listed.groups.find(g => g.label.value === label || g.label === label).id;
        const target = listed.files.length > 1 ? 'Umbrella One' : 'Umbrella Two'; // each batch picks a different parent for Set One
        return JSON.stringify({ proposals: [{ name: 'Nest', why: 'x', evidence: [listed.files[0].id], create: [],
            changes: [{ kind: 'group', id: tok('Set One'), field: 'parent', before: null, after: tok(target) }] }] });
    } };
    const proposals = await proposeOrganization(client, input, {});
    assert.equal(proposals.length, 1, 'the second clashing proposal is dropped');
    assert.equal(proposals.skipped, 1);
    assert.doesNotThrow(() => apply(state, input, proposals, proposals.map(p => ({ id: p.id })), false));
});

test('progress reports real batch counts that never go backwards', async () => {
    const albumFor = i => (i < 80 ? 'Album A' : 'Album B');
    const { input } = musicInput(162, albumFor);
    const calls = [];
    await proposeOrganization(fakeClient().client, input, { onProgress: p => calls.push(p) });
    const one = calls.filter(p => p.phase === 1);
    assert.ok(one.length > 0);
    assert.ok(one.every(p => p.steps > 0));
    for (let i = 1; i < one.length; i++) assert.ok(one[i].step >= one[i - 1].step);
    assert.equal(one.at(-1).step, one.at(-1).steps);
});

test('skipped proposals say why', async () => {
    const { state } = musicInput(2, () => 'A');
    state.placements[0].groupId.origin = 'manual';
    const protectedInput = proposalInput({ revision: 0, state }, new Map(), 'music');
    const proposals = await proposeOrganization({ ask: async prompt => {
        const [a, b] = JSON.parse(prompt.slice(prompt.indexOf('{"files":'))).files;
        return JSON.stringify({ proposals: [{ name: 'P', evidence: [a.id], create: [], changes: [{ kind: 'placement', id: a.id, field: 'groupId', before: a.groupId, after: b.groupId }] }] });
    } }, protectedInput);
    assert.equal(proposals.skipped, 1);
    assert.equal(proposals.skippedWhy.protected, 1);
});

test('two proposals moving the same file are not fatal: the first is kept, the other skipped', async () => {
    const { input } = musicInput(6, i => `Album ${i % 2}`);
    const client = { conn: { id: 'anthropic' }, ask: async text => {
        if (text.startsWith('You are reviewing groups')) return JSON.stringify({ relations: [] });
        const base = JSON.parse(pass1Response(text));
        const first = base.proposals[0];
        // A second proposal that also moves the first album's files, into another new group.
        base.proposals.push({ ...first, name: 'dup', create: [{ ...first.create[0], token: 'new9', label: 'Other' }],
            changes: first.changes.map(c => ({ ...c, after: 'new9' })) });
        return JSON.stringify(base);
    } };
    const result = await proposeOrganization(client, input);
    assert.equal(result.length, 2);
    assert.ok(!result.some(p => p.name === 'dup'));
});

test('the global review call turns provider thinking off like pass 1', async () => {
    const { input } = musicInput(162, i => (i < 80 ? 'Album A' : 'Album B'));
    const efforts = [];
    const client = { conn: { id: 'deepseek' }, ask: async (text, image, n, opts = {}) => {
        if (text.startsWith('You are reviewing groups')) { efforts.push(opts.effort); return JSON.stringify({ relations: [] }); }
        return pass1Response(text);
    } };
    await proposeOrganization(client, input);
    assert.deepEqual(efforts, ['none']);
});
