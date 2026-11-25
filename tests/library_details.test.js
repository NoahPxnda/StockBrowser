const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, tempSettings } = require('./helpers');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { digest } = require('../plugin/core/organizationjobs');
const { createLibrarySetup } = require('../plugin/core/librarysetup');
const { createMusicDetailsAdapter } = require('../plugin/core/librarydetails');

function fixture(count = 1) {
    const dir = tempDir(), settings = tempSettings({ legacyFolderGrouping: true }), files = [], groups = [], metadata = new Map();
    for (let n = 0; n < count; n++) {
        const albumDir = path.join(dir, `album${n}`); fs.mkdirSync(albumDir);
        const mine = [1, 2].map(track => {
            const full = path.join(albumDir, `${track}.mp3`); fs.writeFileSync(full, 'fixture');
            metadata.set(full, { album: `Album ${n}`, album_artist: `Artist ${n}`, title: `Track ${track}`, disc: '1', track: String(track) });
            return { path: full, top: dir, root: dir, name: `${track}.mp3`, rel: `album${n}/${track}.mp3`, kind: 'audio' };
        });
        files.push(...mine); groups.push({ type: 'album', title: `Folder ${n}`, artist: '', kind: 'audio', dir: albumDir, top: dir, files: mine });
    }
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    org.refresh(files, settings, groups, f => folders.asset(f, 'music'));
    const options = { file: path.join(dir, 'details.json'), organization: org, readMetadata: async p => metadata.get(p),
        inspectAudio: async () => ({ state: 'measured', duration: 100 }),
        lookupReleases: async () => ({ searchState: 'completed', releases: [] }),
        covers: { manual: () => undefined, hasArt: async () => false } };
    const setupOptions = { file: path.join(dir, 'setup.json'), settings,
        inventory: async () => org.proposalInput('music', null, 'automatic').files.map(f => ({ key: f.id, fingerprint: digest(f) })),
        adapters: { details: createMusicDetailsAdapter(options) } };
    return { dir, org, options, setupOptions, files, metadata };
}
async function run(f) {
    const setup = createLibrarySetup(f.setupOptions), selected = { jobs: ['details'], divisions: ['music'] };
    await setup.start({ ...selected, authorization: setup.info(selected).authorization });
    return { setup, status: await setup.whenIdle() };
}

test('cached music details let host events pause work before the whole library finishes', async () => {
    const f = fixture(8), controller = new AbortController();
    const adapter = createMusicDetailsAdapter(f.options);
    const inventory = (await f.setupOptions.inventory()).map(i => ({ ...i }));
    setImmediate(() => controller.abort());
    const result = await adapter.run({ runId: 'responsive', divisions: ['music'], inventory,
        signal: controller.signal, authorized: () => !controller.signal.aborted,
        checkpointTo() {}, progressTo() {} });
    assert.equal(result.state, 'paused');
    assert.ok(result.processed < 8, 'pause must reach cached work before every album is processed');
});

test('details-only processes more than twenty albums, preserves placement and manual choices, and reopens without lookups', async () => {
    const f = fixture(23);
    f.org.change(s => { s.groups[0].label = { origin: 'manual', value: 'My name' }; });
    f.options.covers.manual = id => id === f.org.current().state.groups[0].id ? null : undefined;
    f.setupOptions.adapters.details = createMusicDetailsAdapter(f.options);
    const before = structuredClone(f.org.current().state), bytes = f.files.map(f => fs.readFileSync(f.path));
    const { status } = await run(f);
    assert.equal(status.state, 'completed');
    const after = f.org.current().state;
    assert.deepEqual(after.placements, before.placements);
    assert.deepEqual(after.groups[0].label, before.groups[0].label);
    assert.equal(after.groups[22].label.value, 'Album 22');
    assert.equal(after.groups[22].label.origin, 'ai');
    assert.equal(after.groups[22].enrichment.value.fields.title.source, 'embedded-consensus');
    assert.deepEqual(status.stages[0].outcomes, { changed: 23, unchanged: 0, unmatched: 0, failed: 0, review: 0 });
    assert.deepEqual(f.files.map(f => fs.readFileSync(f.path)), bytes);
    f.setupOptions.adapters.details = createMusicDetailsAdapter({ ...f.options, readMetadata: async () => { throw new Error('replayed'); } });
    const reopened = createLibrarySetup(f.setupOptions); await reopened.resume();
    assert.equal((await reopened.whenIdle()).state, 'completed');
    assert.equal(reopened.status().stages[0].outcomes.changed, 23);
});

const uuid = n => `11111111-2222-3333-4444-${String(n).padStart(12, '0')}`;
const release = n => ({ releaseId: uuid(n), releaseGroupId: uuid(9), title: 'Catalog album', albumArtists: [],
    tracks: [1, 2].map(track => ({ disc: 1, track, title: `Track ${track}`, duration: 100,
        recordingId: uuid(100 + track), artists: [], composers: [], workIds: [] })),
    artwork: [{ imageId: '123', front: true, approved: true, types: ['Front'] }], artworkState: 'completed' });

test('competing editions, fan collections and staged art persist as optional review without accepting identity or artwork', async () => {
    const f = fixture(); let stages = 0;
    f.options.lookupReleases = async () => ({ searchState: 'completed', releases: [release(1), release(2)] });
    f.options.covers = { ...f.options.covers, stage: async () => { stages++; return { blob: `${'a'.repeat(64)}.jpg` }; }, verify: () => true, preview: () => 'fixture' };
    f.metadata.set(f.files[1].path, { ...f.metadata.get(f.files[1].path), title: 'Fan addition', track: '99' });
    f.options.inspectAudio = async p => ({ state: 'measured', duration: p === f.files[1].path ? 800 : 100 });
    f.setupOptions.adapters.details = createMusicDetailsAdapter(f.options);
    const before = structuredClone(f.org.current().state), { status } = await run(f);
    assert.equal(status.state, 'completed-with-exceptions'); assert.equal(stages, 2);
    const saved = JSON.parse(fs.readFileSync(f.options.file));
    assert.equal(saved.records[0].review[0].candidates.length, 2);
    assert.equal(saved.records[0].review[0].candidates[0].supported.length, 1);
    assert.equal(saved.records[0].review[0].candidates[0].unsupported.length, 1);
    assert.equal(saved.records[0].review[0].candidates[0].artwork[0].suitability, 'unreviewed');
    const group = f.org.current().state.groups[0];
    assert.equal(group.albumIdentity, undefined); assert.equal(group.albumEdition, undefined); assert.equal(group.albumArtwork, undefined);
    assert.deepEqual(f.org.current().state.placements, before.placements);
});

test('pause between targets and host restart skip completed catalog requests', async () => {
    const f = fixture(3); let calls = 0, setup;
    f.options.lookupReleases = async () => { calls++; return { searchState: 'completed', releases: [] }; };
    const adapter = createMusicDetailsAdapter(f.options);
    f.setupOptions.adapters.details = { ...adapter, run: ctx => adapter.run({ ...ctx, progressTo: counts => { ctx.progressTo(counts); if (counts.processed) setup.pause(); } }) };
    setup = createLibrarySetup(f.setupOptions);
    const selected = { jobs: ['details'], divisions: ['music'] };
    await setup.start({ ...selected, authorization: setup.info(selected).authorization }); await setup.whenIdle();
    assert.equal(setup.status().state, 'paused'); assert.equal(calls, 1);
    f.setupOptions.adapters.details = createMusicDetailsAdapter(f.options);
    setup = createLibrarySetup(f.setupOptions); await setup.resume();
    assert.equal((await setup.whenIdle()).state, 'completed'); assert.equal(calls, 3);
});

for (const afterCommit of [false, true]) test(`commit interruption reconciles without repeated catalog work (after commit: ${afterCommit})`, async () => {
    const f = fixture(); let calls = 0, once = true;
    f.options.lookupReleases = async () => { calls++; return { searchState: 'completed', releases: [] }; };
    const commit = f.org.commitCandidate.bind(f.org);
    f.org.commitCandidate = (...args) => {
        if (once) { once = false; if (afterCommit) commit(...args); throw new Error('simulated store interruption'); }
        return commit(...args);
    };
    f.setupOptions.adapters.details = createMusicDetailsAdapter(f.options);
    const first = await run(f); assert.equal(first.status.state, 'blocked');
    assert.equal(f.org.current().state.groups[0].label.value, afterCommit ? 'Album 0' : 'Folder 0');
    f.setupOptions.adapters.details = createMusicDetailsAdapter(f.options);
    const next = createLibrarySetup(f.setupOptions); await next.resume();
    assert.equal((await next.whenIdle()).state, 'completed'); assert.equal(calls, 1);
    assert.equal(f.org.current().state.groups[0].label.value, 'Album 0');
});

test('unavailable catalog preserves safe details, blocks successors and retries separately from a genuine no-match', async () => {
    const f = fixture(); let online = false, calls = 0;
    f.options.lookupReleases = async () => { calls++; return { searchState: online ? 'completed' : 'incomplete', releases: [] }; };
    f.setupOptions.adapters.details = createMusicDetailsAdapter(f.options);
    const first = await run(f);
    assert.equal(first.status.reason, 'unavailable'); assert.equal(f.org.current().state.groups[0].label.value, 'Album 0');
    online = true; await first.setup.resume();
    assert.equal((await first.setup.whenIdle()).state, 'completed'); assert.equal(calls, 2);
});

test('loose coherent tracks retain asset-key evidence without creating placements; different artists stay distinct', async () => {
    const f = fixture(2); let calls = 0;
    f.org.change(s => { for (const p of s.placements) p.groupId = { value: null, origin: 'manual' }; });
    for (const meta of f.metadata.values()) meta.album = 'Same album title';
    f.options.lookupReleases = async () => { calls++; return { searchState: 'completed', releases: [] }; };
    f.setupOptions.adapters.details = createMusicDetailsAdapter(f.options);
    const before = structuredClone(f.org.current().state), { status } = await run(f);
    assert.equal(status.state, 'completed-with-exceptions'); assert.equal(calls, 2);
    assert.deepEqual(f.org.current().state, before);
    const rows = f.setupOptions.adapters.details.results();
    assert.equal(rows.length, 2); assert.notEqual(rows[0].embedded[0].found.artist, rows[1].embedded[0].found.artist);
    assert.ok(rows.every(r => r.keys.length === 2 && r.evidence.collections.length === 1));
});

test('changed membership invalidates only its target and preserves old enrichment evidence', async () => {
    const f = fixture(2); let calls = 0;
    f.options.lookupReleases = async () => { calls++; return { searchState: 'completed', releases: [] }; };
    const adapter = createMusicDetailsAdapter(f.options), controller = new AbortController();
    const ctx = { runId: 'fixture', inventory: await f.setupOptions.inventory(), divisions: ['music'], signal: controller.signal,
        authorized: () => true, checkpointTo: () => {}, progressTo: () => {} };
    assert.equal((await adapter.run(ctx)).state, 'completed'); assert.equal(calls, 2);
    const state = f.org.current().state, group = state.groups[0], old = structuredClone(group.enrichment);
    f.org.change(s => { s.placements.find(p => p.groupId.value === group.id).groupId = { value: null, origin: 'manual' }; });
    const resumed = await createMusicDetailsAdapter(f.options).run(ctx);
    assert.equal(resumed.state, 'completed-with-exceptions', JSON.stringify(resumed));
    assert.equal(calls, 4, 'changed set and its new loose target run; other set stays acknowledged');
    assert.deepEqual(f.org.current().state.groups.find(g => g.id === group.id).enrichment, old);
});

test('a pending commit cannot apply stale embedded evidence after the media changes on disk', async () => {
    const f = fixture();
    f.org.commitCandidate = () => { throw new Error('simulated store interruption'); };
    f.setupOptions.adapters.details = createMusicDetailsAdapter(f.options);
    await run(f);
    fs.appendFileSync(f.files[0].path, 'changed');
    const reopenedOrg = new LibraryOrganization({ file: f.org.store.file });
    reopenedOrg.inventory = f.org.inventory;
    f.setupOptions.adapters.details = createMusicDetailsAdapter({ ...f.options, organization: reopenedOrg });
    const next = createLibrarySetup(f.setupOptions); await next.resume();
    assert.equal((await next.whenIdle()).reason, 'conflict');
    assert.equal(reopenedOrg.current().state.groups[0].label.value, 'Folder 0');
});

test('loose albums sharing one directory use album and artist evidence rather than the directory alone', async () => {
    const f = fixture();
    f.org.change(s => { for (const p of s.placements) p.groupId = { value: null, origin: 'manual' }; });
    f.metadata.set(f.files[1].path, { ...f.metadata.get(f.files[1].path), album_artist: 'Another artist' });
    let calls = 0;
    f.options.lookupReleases = async () => { calls++; return { searchState: 'completed', releases: [] }; };
    f.setupOptions.adapters.details = createMusicDetailsAdapter(f.options);
    await run(f);
    assert.equal(calls, 2);
    assert.equal(f.setupOptions.adapters.details.results().length, 2);
});

test('manual identity, edition, artwork, rejections and blank metadata remain byte-identical', async () => {
    const f = fixture(), { memberHash } = require('../plugin/core/enrichment');
    f.org.change(s => {
        const g = s.groups[0], keys = s.placements.map(p => p.assetKey).sort();
        const scope = { memberKeys: keys, memberHash: memberHash(keys) };
        const identity = { version: 1, source: 'musicbrainz', releaseGroupId: uuid(9), title: 'Personal album', ...scope };
        g.albumIdentity = { origin: 'manual', value: identity };
        g.albumEdition = { origin: 'manual', value: { ...identity, releaseId: uuid(1) } };
        g.albumArtwork = { origin: 'manual', value: { version: 1, source: 'musicbrainz', releaseGroupId: uuid(9), releaseId: uuid(1),
            imageId: '123', blob: `${'a'.repeat(64)}.jpg`, suitability: 'album-art', ...scope } };
        g.albumRejections = { origin: 'manual', value: [{ version: 1, kind: 'label', target: { assetKey: keys[0], label: 'Album 0' }, ...scope }] };
        g.metadata = { origin: 'manual', value: { artist: '' } };
    });
    const before = structuredClone(f.org.current().state);
    await run(f);
    assert.deepEqual(f.org.current().state, before);
});

test('corrupt details journals block without a lookup or overwriting evidence', async () => {
    const f = fixture(); fs.writeFileSync(f.options.file, '{"version":99}');
    let calls = 0;
    f.options.lookupReleases = async () => { calls++; throw new Error('must not look up'); };
    f.setupOptions.adapters.details = createMusicDetailsAdapter(f.options);
    const { status } = await run(f);
    assert.equal(status.reason, 'store'); assert.equal(calls, 0);
    assert.equal(fs.readFileSync(f.options.file, 'utf8'), '{"version":99}');
});

test('loose tracks without album and artist tags are not targets and never count as exceptions', async () => {
    const f = fixture(1), loose = path.join(f.dir, 'stock'); fs.mkdirSync(loose);
    const extra = ['a.mp3', 'b.mp3', 'c.mp3'].map(name => {
        const full = path.join(loose, name); fs.writeFileSync(full, 'fixture'); f.metadata.set(full, { title: name });
        return { path: full, top: f.dir, root: f.dir, name, rel: `stock/${name}`, kind: 'audio' };
    });
    f.org.refresh([...f.files, ...extra], tempSettings(), [], x => folders.asset(x, 'music'));
    const inventory = (await f.setupOptions.inventory()).map(i => ({ ...i }));
    const result = await createMusicDetailsAdapter(f.options).run({ runId: 'untagged', divisions: ['music'], inventory,
        signal: new AbortController().signal, authorized: () => true, checkpointTo() {}, progressTo() {} });
    assert.equal(result.exceptions, 0);
    assert.ok(result.total <= 1, 'untagged tracks add no targets');
});
