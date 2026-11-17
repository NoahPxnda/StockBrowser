const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./helpers');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { prepareAlbumCandidates } = require('../plugin/core/albumcandidates');
const { createAlbumResearch } = require('../plugin/core/albumresearch');

const id = n => `11111111-2222-3333-4444-${String(n).padStart(12, '0')}`;
const d = (value, origin = 'source') => ({ value, origin });
const BLOB = 'b'.repeat(64) + '.jpg';
const TITLES = ['Alpha', 'Beta', 'Gamma'];

function fixture() {
    const dir = tempDir();
    const assets = TITLES.map((title, i) => {
        const file = path.join(dir, `0${i + 1} ${title}.mp3`);
        fs.writeFileSync(file, `audio ${i}`);
        return { key: `a${i}`, source: 'local', kind: 'audio', division: 'music', path: file };
    });
    const state = { assets, groups: [{ id: 'g', division: 'music', role: 'set', label: d('Mystery Album') }], sections: [],
        placements: assets.map(a => ({ assetKey: a.key, groupId: d('g') })), exclusions: [], pending: [] };
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    org.store.write({ schemaVersion: 1, revision: 0, state, undo: null, migration: { version: 1, original: {}, groupIds: {} } });
    org.inventory = new Map(assets.map(a => [a.key, { ...a, title: path.basename(a.path) }]));
    const release = (n, over = {}) => ({ releaseId: id(n), releaseGroupId: id(9), title: 'Real Album', date: '2001', country: 'US', status: 'Official', albumArtists: [],
        tracks: TITLES.map((title, i) => ({ disc: 1, track: i + 1, title, duration: 100 + i, recordingId: id(100 + i), artists: [], composers: [], workIds: [] })),
        artwork: [{ imageId: '42', front: true, approved: true, types: ['Front'], comment: '' }], artworkState: 'completed', ...over });
    const f = { dir, org, assets, release, hints: [], manual: undefined, stageOk: true, lookupResult: null };
    const covers = { manual: () => f.manual, verify: blob => blob === BLOB, preview: () => 'data:image/jpeg;base64,eA==',
        stage: async () => (f.stageOk ? { blob: BLOB } : { reason: 'The cover could not be downloaded.' }) };
    f.research = createAlbumResearch({ organization: org, covers,
        prepareCandidates: (input, options) => {
            f.hints.push(options.hint);
            return prepareAlbumCandidates(input, { ...options,
                readMetadata: async file => ({ title: path.basename(file).slice(3, -4), track: path.basename(file).slice(0, 2), disc: '1' }),
                inspectAudio: async file => ({ state: 'measured', duration: 100 + Number(path.basename(file)[1]) - 1 }),
                lookup: async () => f.lookupResult || { searchState: 'completed', releases: [release(1)] } });
        } });
    f.go = (extra = {}, options) => f.research.research(new Set(['g']), { groupId: 'g', album: 'Real Album', artist: 'Someone', ...extra }, options);
    f.propose = (r, over = {}) => f.research.propose({ researchId: r.researchId, candidateToken: r.candidates[0].candidateToken, fields: ['identity'], ...over });
    f.stats = () => assets.map(a => { const s = fs.statSync(a.path); return [fs.readFileSync(a.path, 'utf8'), s.size, s.mtimeMs]; });
    return f;
}

test('an invented candidate token or MBID rejects the whole proposal and changes nothing', async () => {
    const f = fixture(), before = f.org.current().revision;
    const r = await f.go();
    assert.deepEqual(f.hints[0], { album: 'Real Album', artist: 'Someone' });
    for (const candidateToken of ['invented', id(7), id(1)]) await assert.rejects(f.propose(r, { candidateToken }), /candidate/i);
    await assert.rejects(f.propose(r, { researchId: id(5) }), /research/i);
    await assert.rejects(f.propose(r, { extra: 1 }), /invalid/i);
    assert.equal(f.org.current().revision, before);
});

test('the model view carries tokens and counts only: no URLs, paths or bytes, and stays small', async () => {
    const f = fixture();
    const r = await f.go();
    const text = JSON.stringify(r);
    assert.ok(text.length < 8192);
    assert.ok(!/https?:|[\\/]|\.jpg|data:/.test(text), text);
    assert.equal(r.candidates[0].supported, 3);
    assert.equal(r.candidates[0].artwork[0].staged, true);
    assert.equal(r.ambiguity, 'none');
    await assert.rejects(f.research.research(new Set(['g']), { groupId: 'other' }), /selected/i);
    await assert.rejects(f.research.research(new Set(['g']), { groupId: 'g', extra: 1 }), /invalid/i);
    await assert.rejects(f.research.research(new Set(), { groupId: 'g' }), /selected/i);
});

test('a fabricated album whose tracks do not match has no support and gets no proposal', async () => {
    const f = fixture();
    f.lookupResult = { searchState: 'completed', releases: [f.release(2, { tracks: [{ disc: 1, track: 1, title: 'Invented', duration: 999, recordingId: id(1), artists: [], composers: [], workIds: [] }] })] };
    const r = await f.go({ album: 'Invented Album' });
    assert.equal(r.candidates[0].supported, 0);
    await assert.rejects(f.propose(r), /support/i);
});

test('missing sources are reported as incomplete and give no artwork proposal', async () => {
    const f = fixture();
    f.lookupResult = { searchState: 'incomplete', releases: [] };
    const none = await f.go();
    assert.equal(none.searchState, 'incomplete');
    assert.deepEqual(none.candidates, []);
    f.lookupResult = { searchState: 'incomplete', releases: [f.release(1, { artwork: [], artworkState: 'incomplete' })] };
    const r = await f.go();
    assert.equal(r.searchState, 'incomplete');
    assert.deepEqual(r.candidates[0].artwork, []);
    await assert.rejects(f.propose(r, { fields: ['identity', 'artwork'], artworkToken: id(3) }), /artwork|picture/i);
    assert.match((await f.propose(r)).sourceState, /incomplete/i);
});

test('an unreachable or invalid picture is never offered as artwork', async () => {
    const f = fixture();
    f.stageOk = false;
    const r = await f.go();
    assert.equal(r.candidates[0].artwork[0].staged, false);
    assert.ok(r.candidates[0].artwork[0].reason);
    await assert.rejects(f.propose(r, { fields: ['identity', 'artwork'], artworkToken: r.candidates[0].artwork[0].artworkToken }), /picture|artwork/i);
});

test('equal-support editions allow identity only and different albums allow nothing', async () => {
    const f = fixture();
    f.lookupResult = { searchState: 'completed', releases: [f.release(1), f.release(2)] };
    const e = await f.go();
    assert.equal(e.ambiguity, 'editions');
    await assert.rejects(f.propose(e, { fields: ['identity', 'edition'] }), /edition|ambig/i);
    await assert.rejects(f.propose(e, { fields: ['identity', 'artwork'], artworkToken: e.candidates[0].artwork[0].artworkToken }), /edition|ambig/i);
    assert.equal((await f.propose(e)).type, 'album_correction');
    f.lookupResult = { searchState: 'completed', releases: [f.release(1), f.release(2, { releaseGroupId: id(10) })] };
    const albums = await f.go();
    assert.equal(albums.ambiguity, 'albums');
    await assert.rejects(f.propose(albums), /ambig|album/i);
});

test('a manual cover blocks artwork proposals and a personal identity blocks a different identity', async () => {
    const f = fixture();
    f.manual = { choice: 'mine' };
    const r = await f.go();
    assert.equal(r.candidates[0].artwork[0].staged, false);
    await assert.rejects(f.propose(r, { fields: ['identity', 'artwork'], artworkToken: r.candidates[0].artwork[0].artworkToken }), /picture|artwork|manual/i);
    f.manual = undefined;
    const ok = await f.go();
    await f.research.apply((await f.propose(ok)).apply, {});
    f.lookupResult = { searchState: 'completed', releases: [f.release(3, { releaseGroupId: id(11) })] };
    await assert.rejects(f.propose(await f.go()), /protected|personal|reset/i);
});

test('stale revision, membership change, file drift and a consumed proposal all fail without a write', async () => {
    const make = async () => { const f = fixture(); return { f, p: await f.propose(await f.go()) }; };
    let { f, p } = await make();
    f.org.edit({ action: 'remove', keys: ['a2'], expectedRevision: f.org.current().revision });
    let rev = f.org.current().revision;
    await assert.rejects(f.research.apply(p.apply, {}), /changed/i);
    assert.equal(f.org.current().revision, rev);
    ({ f, p } = await make());
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(f.assets[0].path, later, later);
    rev = f.org.current().revision;
    await assert.rejects(f.research.apply(p.apply, {}), /files changed/i);
    assert.equal(f.org.current().revision, rev);
    ({ f, p } = await make());
    await f.research.apply(p.apply, {});
    await assert.rejects(f.research.apply(p.apply, {}), /no longer/i);
});

test('artwork Apply needs the user to confirm the picture', async () => {
    const f = fixture(), rev = f.org.current().revision;
    const r = await f.go();
    const p = await f.propose(r, { fields: ['identity', 'artwork'], artworkToken: r.candidates[0].artwork[0].artworkToken });
    assert.equal(p.needsArtConfirm, true);
    assert.ok(p.thumb && p.links.length && p.links.every(l => /^https:\/\/(musicbrainz|coverartarchive)\.org\/[\w/-]+$/.test(l)));
    await assert.rejects(f.research.apply(p.apply, {}), /confirm/i);
    await assert.rejects(f.research.apply(p.apply, { confirmAlbumArt: 'yes' }), /confirm/i);
    assert.equal(f.org.current().revision, rev);
});

test('identity and artwork apply as one reversible commit and never touch the source files', async () => {
    const f = fixture(), before = f.stats(), original = structuredClone(f.org.current().state);
    const r = await f.go();
    const p = await f.propose(r, { fields: ['identity', 'edition', 'artwork'], artworkToken: r.candidates[0].artwork[0].artworkToken });
    assert.equal(f.org.current().revision, 0);
    assert.equal((await f.research.apply(p.apply, { confirmAlbumArt: true })).ok, true);
    const doc = f.org.current(), g = doc.state.groups.find(x => x.id === 'g');
    assert.equal(doc.revision, 1);
    assert.equal(g.albumIdentity.value.releaseGroupId, id(9));
    assert.equal(g.albumArtwork.value.blob, BLOB);
    assert.deepEqual(f.stats(), before);
    f.org.undo(doc.revision);
    assert.deepEqual(f.org.current().state, original);
});

test('cancelling mid-research stores nothing and a late answer is ignored', async () => {
    const f = fixture(), controller = new AbortController();
    const research = createAlbumResearch({ organization: f.org, covers: { manual: () => undefined, verify: () => true, preview: () => null, stage: async () => ({ blob: BLOB }) },
        prepareCandidates: (input, options) => prepareAlbumCandidates(input, { ...options, readMetadata: async () => ({ track: '1', disc: '1' }), inspectAudio: async () => ({ state: 'measured', duration: 100 }),
            lookup: async () => { controller.abort(); return { searchState: 'completed', releases: [f.release(1)] }; } }) });
    await assert.rejects(research.research(new Set(['g']), { groupId: 'g' }, { signal: controller.signal }), /cancel/i);
    assert.equal(research.size, 0);
});
