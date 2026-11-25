const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { tempDir, tempSettings } = require('./helpers');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { createOrganizeRun } = require('../plugin/core/organizerun');
const { createLibrarySetup, createGroupingAdapter } = require('../plugin/core/librarysetup');
const { createMusicDetailsAdapter } = require('../plugin/core/librarydetails');
const { createTaggingAdapter } = require('../plugin/core/librarysetuptags');
const { Tagger } = require('../plugin/core/tagger');
const { Tags } = require('../plugin/core/tags');
const { digest } = require('../plugin/core/organizationjobs');

test('all real stage adapters survive reload, preserve a correction and ingest a future image once', async () => {
    const dir = tempDir(), settings = tempSettings({ aiProvider: 'fake', aiTagging: false, legacyFolderGrouping: true });
    const files = [], metadata = new Map();
    function add(name, kind) {
        const full = path.join(dir, name); fs.writeFileSync(full, `fixture:${name}`);
        const file = { path: full, name, top: dir, root: dir, rel: name, kind };
        files.push(file); return file;
    }
    const tracks = [add('01.mp3', 'audio'), add('02.mp3', 'audio')];
    tracks.forEach((f, i) => metadata.set(f.path, { album: 'Fixture album', album_artist: 'Fixture artist', title: `Track ${i + 1}`, disc: '1', track: String(i + 1) }));
    const picture = add('city.jpg', 'image');
    const snapshot = () => files.map(f => ({ path: f.path, size: fs.statSync(f.path).size,
        mtime: fs.statSync(f.path).mtimeMs, hash: createHash('sha256').update(fs.readFileSync(f.path)).digest('hex') }));
    const originals = snapshot(), tags = new Tags(settings);
    const organization = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    const refresh = () => organization.refresh(files, settings,
        [{ type: 'album', title: 'Folder album', artist: '', kind: 'audio', dir, top: dir, files: tracks }],
        f => folders.asset(f, f.kind === 'audio' ? 'music' : 'image'));
    refresh();
    let providerCalls = 0, catalogCalls = 0, setup;
    const grouped = [];
    const run = createOrganizeRun({ settings, organization, refreshInventory: refresh,
        ai: { connection: () => ({}), AiClient: class { async ask() { providerCalls++; return '{"proposals":[]}'; } } } });
    const tagger = new Tagger({ settings, tags, library: { readIndex: () => ({ items: {} }) },
        folderSource: { allFiles: async () => [] }, localMedia: { thumb: async () => picture.path } });
    tagger.candidates = async () => files.filter(f => f.kind === 'image').map(f => ({ key: folders.fileKey(f),
        asset: { key: folders.fileKey(f), kind: 'image', title: 'City' }, file: f.path, sig: '1' }));
    const grouping = createGroupingAdapter(run, () => ({ sent: 'fixture metadata' }));
    const adapters = { organise: { ...grouping, run: async ctx => {
        grouped.push(ctx.divisions[0]); const result = await grouping.run(ctx); setup.pause(); return result;
    } }, details: createMusicDetailsAdapter({ file: path.join(dir, 'details.json'), organization,
        readMetadata: async file => metadata.get(file), inspectAudio: async () => ({ state: 'measured', duration: 100 }),
        lookupReleases: async () => { catalogCalls++; return { searchState: 'completed', releases: [] }; },
        covers: { manual: () => undefined, hasArt: async () => false } }), tags: createTaggingAdapter(tagger) };
    const options = { file: path.join(dir, 'setup.json'), settings,
        inventory: async divisions => run.setupInventory(divisions), adapters };
    setup = createLibrarySetup(options);
    const selected = { jobs: ['organise', 'details', 'tags'], divisions: ['music', 'image'], future: true };
    await setup.start({ ...selected, authorization: setup.info(selected).authorization });
    assert.equal((await setup.whenIdle()).state, 'paused');
    const callsBeforeReload = providerCalls;
    const group = organization.current().state.groups.find(g => g.division === 'music');
    organization.edit({ action: 'rename', keys: [group.id], label: 'My album', expectedRevision: organization.doc.revision });
    organization.edit({ action: 'rename', keys: [group.id], label: 'Temporary', expectedRevision: organization.doc.revision });
    organization.undo(organization.doc.revision);
    const placements = structuredClone(organization.current().state.placements);
    adapters.organise = { ...grouping, run: ctx => { grouped.push(ctx.divisions[0]); return grouping.run(ctx); } };
    setup = createLibrarySetup(options); await setup.resume();
    // Drive the same local worker lease/save interface as the renderer, with deterministic labels.
    async function finish() {
        for (let n = 0; n < 1000; n++) {
            const status = setup.status();
            if (['completed', 'completed-with-exceptions', 'blocked'].includes(status.state)) break;
            const step = await tagger.step();
            if (step.job) await tagger.saveLocal(step.job.key, ['City'], 1, step.job.lease);
            await new Promise(setImmediate);
        }
        assert.match(setup.status().state, /^completed/);
        return setup.whenIdle();
    }
    await finish();
    assert.deepEqual(grouped, ['image', 'music'], 'each pool groups once; completed image grouping must not replay');
    assert.equal(providerCalls, callsBeforeReload + 1, 'music remains eligible after image recovery');
    assert.equal(catalogCalls, 1);
    assert.equal(organization.current().state.groups.find(g => g.id === group.id).label.value, 'My album');
    assert.deepEqual(organization.current().state.placements, placements);
    assert.equal(tags.done(folders.fileKey(picture), '1'), true);
    assert.deepEqual(snapshot(), originals);
    const later = add('future.jpg', 'image'), allBefore = snapshot(); refresh();
    await setup.discover(); await finish();
    assert.equal(tags.done(folders.fileKey(later), '1'), true);
    const counts = [providerCalls, catalogCalls], revision = setup.status().revision;
    await setup.discover(); await setup.whenIdle();
    assert.deepEqual([providerCalls, catalogCalls], counts);
    assert.equal(setup.status().revision, revision);
    assert.deepEqual(snapshot(), allBefore);
});

for (const count of [1000, 10000]) test(`coordinator scale: ${count} deterministic mixed inventory records`, async () => {
    const dir = tempDir(), settings = tempSettings(), calls = [];
    const divisions = ['music', 'video', 'sfx', 'image', 'texture', 'gif'];
    const items = Array.from({ length: count }, (_, i) => ({ key: `fixture-${divisions[i % 6]}-${i}`, fingerprint: digest(`seed172:${i}`) }));
    const setup = createLibrarySetup({ file: path.join(dir, 'setup.json'), settings, inventory: async selected => items.filter(i => selected.some(d => i.key.startsWith(`fixture-${d}-`))),
        adapters: Object.fromEntries(['organise', 'details', 'tags'].map(id => [id, { run: async ctx => {
            calls.push([ctx.divisions[0], id]); const eligible = items.filter(i => i.key.startsWith(`fixture-${ctx.divisions[0]}-`));
            assert.deepEqual(ctx.inventory, eligible);
            return { state: 'completed', total: eligible.length, processed: eligible.length, exceptions: 0 };
        } }])) });
    const selected = { jobs: ['organise', 'details', 'tags'], divisions };
    const started = performance.now();
    await setup.start({ ...selected, authorization: setup.info(selected).authorization });
    assert.equal((await setup.whenIdle()).state, 'completed');
    assert.deepEqual(calls, ['video', 'image', 'music', 'sfx', 'texture', 'gif'].flatMap(d => selected.jobs.filter(j => j !== 'details' || ['video', 'music'].includes(d)).map(j => [d, j]))); assert.equal(setup.status().total, count);
    assert.equal(setup.status().stages.every(s => s.processed === items.filter(i => i.key.startsWith(`fixture-${s.division}-`)).length), true);
    console.log(`coordinator ${count}: ${Math.round(performance.now() - started)} ms; seed172; fake stage work`);
});
