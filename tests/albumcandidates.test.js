const test = require('node:test');
const assert = require('node:assert/strict');
const { prepareAlbumCandidates } = require('../plugin/core/albumcandidates');
const { proposalInput } = require('../plugin/core/organizationproposals');

const id = n => `11111111-2222-3333-4444-${String(n).padStart(12, '0')}`;
const decision = value => ({ value, origin: 'source' });
function fixture(n = 21) {
    const assets = Array.from({ length: n }, (_, i) => ({ key: `a${i}`, source: 'local', kind: 'audio', division: 'music', path: `C:/music/${String(i + 1).padStart(2, '0')} Local.mp3` }));
    const state = { assets, groups: [{ id: 'g', division: 'music', role: 'set', label: decision('Collection') }], sections: [], placements: assets.map(a => ({ assetKey: a.key, groupId: decision('g') })), exclusions: [], pending: [] };
    const input = proposalInput({ revision: 1, state }, new Map(), 'music');
    const options = { stat: () => ({ size: 10, mtimeMs: 1 }),
        inspectAudio: async file => ({ state: 'measured', duration: 120 + Number(file.match(/\/(\d+) /)[1]) }),
        readMetadata: async file => ({ track: file.match(/\/(\d+) /)[1], disc: '1' }) };
    const release = (number, count = 16) => ({ releaseId: id(number), title: 'Album', albumArtists: [],
        tracks: Array.from({ length: count }, (_, i) => ({ disc: 1, track: i + 1, title: '別の表記', duration: 121 + i, recordingId: id(100 + i), artists: [], composers: [], workIds: [] })), artwork: [], artworkState: 'completed' });
    return { input, options, release };
}

test('two editions preserve the same 16 supported files and five leftovers without mutating the catalog', async () => {
    const f = fixture();
    const before = structuredClone(f.input);
    let calls = 0;
    const result = await prepareAlbumCandidates(f.input, { ...f.options, lookup: async () => { calls++; return { searchState: 'completed', releases: [f.release(1), f.release(2)] }; } });
    assert.equal(calls, 1);
    assert.equal(result.collections.length, 1);
    const c = result.collections[0];
    assert.equal(c.memberKeys.length, 21);
    assert.match(c.memberHash, /^[0-9a-f]{64}$/);
    assert.equal(c.candidates.length, 2);
    for (const candidate of c.candidates) {
        assert.equal(candidate.positionDurationMatches.length, 16);
        assert.equal(candidate.exactTitleMatches.length, 0);
        assert.deepEqual(candidate.unmatchedKeys, ['a16', 'a17', 'a18', 'a19', 'a20']);
        assert.equal(candidate.source, 'musicbrainz');
        assert.ok(candidate.token);
        assert.equal(candidate.state, 'candidate');
    }
    assert.notEqual(c.candidates[0].token, c.candidates[1].token);
    assert.deepEqual(f.input, before);
});

test('Japanese release positions work independently of English filenames; missing lengths are unmeasured', async () => {
    const f = fixture(24), release = f.release(1, 24);
    release.tracks[0].duration = null;
    const result = await prepareAlbumCandidates(f.input, { ...f.options, lookup: async () => ({ searchState: 'completed', releases: [release] }) });
    const c = result.collections[0].candidates[0];
    assert.equal(c.positionDurationMatches.length, 23);
    assert.ok(c.missingEvidenceKeys.includes('a0'));
    assert.equal(c.exactTitleMatches.length, 0);
});

test('one remote track cannot support different local files through different evidence channels', async () => {
    const f = fixture(2), release = f.release(1, 1);
    release.tracks[0].title = 'Theme';
    const result = await prepareAlbumCandidates(f.input, { ...f.options,
        inspectAudio: async () => ({ state: 'measured', duration: 121 }),
        readMetadata: async file => ({ disc: '1', track: file.includes('/01 ') ? '1' : '2', title: file.includes('/02 ') ? 'Theme' : 'Different language' }),
        lookup: async () => ({ searchState: 'completed', releases: [release] }) });
    const candidate = result.collections[0].candidates[0];
    assert.deepEqual(candidate.unmatchedKeys, ['a0', 'a1']);
    assert.deepEqual(candidate.credits, []);
});

test('duplicate positions stay ambiguous even when only one duration agrees', async () => {
    const f = fixture(2), release = f.release(1, 2);
    release.tracks[1].track = 1;
    release.tracks[1].duration = 900;
    const result = await prepareAlbumCandidates(f.input, { ...f.options, lookup: async () => ({ searchState: 'completed', releases: [release] }) });
    assert.equal(result.collections[0].candidates[0].positionDurationMatches.length, 0);
});

test('wrong division, partial targets and oversized collections never inspect or query media', async () => {
    for (const type of ['division', 'partial', 'oversize']) {
        const f = fixture(type === 'oversize' ? 201 : 3);
        if (type === 'division') f.input.keys.clear();
        if (type === 'partial') f.input.keys.delete('a1');
        let calls = 0;
        const result = await prepareAlbumCandidates(f.input, { ...f.options,
            inspectAudio: async () => { calls++; throw Error('must not inspect'); }, lookup: async () => { calls++; throw Error('must not query'); } });
        assert.equal(calls, 0);
        assert.deepEqual(result.collections, []);
    }
});

test('file drift during lookup invalidates the candidate snapshot and aborted lookups propagate cancellation', async () => {
    const f = fixture(1);
    let size = 10;
    const result = await prepareAlbumCandidates(f.input, { ...f.options, stat: () => ({ size, mtimeMs: 1 }), lookup: async () => {
        size = 20; return { searchState: 'completed', releases: [f.release(1, 1)] };
    } });
    assert.equal(result.collections[0].searchState, 'incomplete');
    assert.deepEqual(result.collections[0].candidates, []);
    const controller = new AbortController();
    await assert.rejects(prepareAlbumCandidates(f.input, { ...f.options, signal: controller.signal, lookup: async () => { controller.abort(); return {}; } }), error => error.cancelled === true);
});

test('missing dependencies and malformed results do not certify a completed search', async () => {
    const f = fixture(1);
    assert.equal((await prepareAlbumCandidates(f.input)).outcomes.unavailable, 1);
    const result = await prepareAlbumCandidates(f.input, { ...f.options, lookup: async () => ({ searchState: 'completed', releases: 'bad' }) });
    assert.equal(result.collections[0].searchState, 'incomplete');
});

test('query hints exclude paths and artwork remains unreviewed independently of its front flag', async () => {
    const f = fixture(1), release = f.release(1, 1);
    release.artwork = [{ imageId: '42', front: true, approved: true, types: ['Front'], comment: '<img src=x onerror=alert(1)>' }];
    const queries = [];
    const lookup = async request => { queries.push(...request.queries); return { searchState: 'completed', releases: [release] }; };
    const result = await prepareAlbumCandidates(f.input, { ...f.options, lookup });
    assert.equal(queries.length, 1);
    assert.ok(queries.every(q => !q.includes('C:') && !/[\\/]/.test(q)));
    assert.equal(result.collections[0].candidates[0].artwork[0].suitability, 'unreviewed');
    assert.doesNotMatch(result.collections[0].candidates[0].artwork[0].comment, /</);
    f.input.state.groups[0].label.value = 'C:/Private/Collection';
    queries.length = 0;
    await prepareAlbumCandidates(f.input, { ...f.options, lookup });
    assert.deepEqual(queries, []);
});

test('collection and total-track limits skip whole sets and metadata readers stay bounded', async () => {
    for (const [perGroup, groups, expected] of [[81, 5, 324], [101, 4, 303]]) {
        const f = fixture(perGroup * groups);
        f.input.state.groups = Array.from({ length: groups }, (_, i) => ({ id: `g${i}`, role: 'set', division: 'music', label: decision(`Album ${i}`) }));
        f.input.state.placements.forEach((p, i) => { p.groupId = decision(`g${Math.floor(i / perGroup)}`); });
        let active = 0, max = 0, reads = 0;
        const result = await prepareAlbumCandidates(f.input, { ...f.options,
            inspectAudio: async () => { reads++; active++; max = Math.max(max, active); await new Promise(resolve => setImmediate(resolve)); active--; return { state: 'measured', duration: 120 }; },
            lookup: async () => ({ searchState: 'completed', releases: [] }) });
        assert.equal(reads, expected);
        assert.ok(max <= 4);
        assert.equal(result.outcomes.skipped, 1);
    }
});

test('missing disc evidence never turns a source branch or leading number into a disc identity', async () => {
    const f = fixture(1), release = f.release(1, 1);
    f.input.state.assets[0].path = 'C:/music/Part 2/4.1.01 Local.mp3';
    const result = await prepareAlbumCandidates(f.input, { ...f.options, readMetadata: async () => ({}),
        inspectAudio: async () => ({ state: 'measured', duration: 121 }), lookup: async () => ({ searchState: 'completed', releases: [release] }) });
    assert.deepEqual(result.collections[0].candidates[0].positionDurationMatches, []);
    assert.deepEqual(result.collections[0].candidates[0].missingEvidenceKeys, ['a0']);
});

test('opaque asset keys remain own entries in captured file evidence', async () => {
    const f = fixture(1);
    f.input.state.assets[0].key = '__proto__';
    f.input.state.placements[0].assetKey = '__proto__';
    f.input.keys = new Set(['__proto__']);
    const result = await prepareAlbumCandidates(f.input, { ...f.options, lookup: async () => ({ searchState: 'completed', releases: [] }) });
    assert.equal(Object.hasOwn(result.collections[0].stats, '__proto__'), true);
});

test('an unavailable header is counted and remains unmeasured rather than a duration mismatch', async () => {
    const f = fixture(1);
    const result = await prepareAlbumCandidates(f.input, { ...f.options,
        inspectAudio: async () => ({ state: 'unavailable', reason: 'header' }),
        lookup: async () => ({ searchState: 'completed', releases: [f.release(1, 1)] }) });
    assert.equal(result.outcomes.unavailable, 1);
    assert.deepEqual(result.collections[0].unmeasuredKeys, ['a0']);
    assert.deepEqual(result.collections[0].candidates[0].missingEvidenceKeys, ['a0']);
    assert.deepEqual(result.collections[0].candidates[0].positionDurationMatches, []);
});

test('a hint adds one sanitised query and the query count stays at two', async () => {
    const f = fixture(3);
    const run = async hint => {
        let queries;
        await prepareAlbumCandidates(f.input, { ...f.options, hint, lookup: async request => { queries = request.queries; return { searchState: 'completed', releases: [] }; } });
        return queries;
    };
    assert.deepEqual(await run({ album: 'Real "Album"', artist: 'The "Band"' }), ['release:"Real Album" AND artist:"The Band"', 'release:"Collection"']);
    assert.deepEqual(await run({ album: 'Real Album' }), ['release:"Real Album"', 'release:"Collection"']);
    for (const hint of [{ album: 'http://evil.example/x', artist: 'B' }, { album: 'a/b' }, { album: 'a\\b' }, {}, undefined]) {
        assert.deepEqual(await run(hint), ['release:"Collection"']);
    }
});
