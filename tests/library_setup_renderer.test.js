const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./library_setup_guide_fixture');

test('guide acknowledges Start before a delayed host reply and blocks duplicate submission', async () => {
    let release; const wait = new Promise(r => { release = r; });
    const f = fixture({ api: { librarySetupStart: async opts => { f.calls.push(['start', opts]); await wait; return { state: 'running', runId: 'new', revision: 1, division: 'video', stages: [], percent: 0 }; } } });
    await f.controller.enter({ advanced: true }); await f.consent();
    const starting = f.controller.start();
    assert.match(f.text(), /Starting/);
    await f.controller.start(); await new Promise(setImmediate);
    assert.equal(f.calls.filter(c => c[0] === 'start').length, 1);
    assert.doesNotMatch(f.text(), /previous organisation/);
    release(); await starting;
    assert.match(f.text(), /Preparing your library/);
    assert.equal('restart' in f.calls.find(c => c[0] === 'start')[1], false);
});

test('six ordered pools preserve light defaults, engine, notes and explicit future choices without starting', async () => {
    const f = fixture({ settings: { aiEngine: 'hybrid', aiTagDetail: 'lots', aiTagMinFiles: '5', aiExtraTags: 'Coastal' } });
    await f.controller.enter({ advanced: true }); await f.consent(); await f.controller.start();
    const request = f.calls.find(c => c[0] === 'start')[1];
    assert.deepEqual(Object.keys(request.pools), ['video', 'image', 'music', 'sfx', 'texture', 'gif']);
    assert.equal(request.pools.image.organisation.depth, 'light');
    assert.equal(request.pools.music.tagging.detail, 'lots');
    assert.equal(request.pools.image.tagging.detail, 'few');
    assert.equal(request.pools.music.tagging.minFiles, '5');
    assert.equal(request.pools.music.tagging.extraTags, 'Coastal');
    assert.equal(request.pools.music.organisation.notes, 'My retained notes');
    assert.equal(request.pools.music.future, false);
    assert.equal(f.settings.aiEngine, 'hybrid');
});

test('root/job/scope changes invalidate consent; empty selection cannot start', async () => {
    const f = fixture(); await f.controller.enter({ advanced: true }); await f.consent();
    await f.find('root-video-library').emit('change', false);
    assert.equal(f.controller.canStart(), false);
    assert.match(f.text(), /Final cost is unknown/);
    assert.match(f.text(), /3 files/);
    await f.consent(); await f.controller.start();
    assert.deepEqual(f.calls.find(c => c[0] === 'start')[1].pools.video.roots, ['root-fixture']);
    const empty = fixture(); await empty.controller.enter({ advanced: true });
    for (const id of ['video', 'image', 'music', 'sfx', 'texture', 'gif']) await empty.find('media-' + id).emit('change', false);
    await empty.controller.start(); assert.equal(empty.calls.some(c => c[0] === 'start'), false);
});

test('zero processed results retain real filename/activity and identical host progress bars', async () => {
    const f = fixture(); await f.controller.enter({ advanced: true }); await f.consent(); await f.controller.start();
    const status = f.controller.getStatus();
    await f.event({ ...status, revision: 2, phase: 'grouping', filename: 'Coast.mp4', processed: 0, totalWork: 200, percent: 0 });
    f.controller.progress({ label: 'Grouping video · batch 3 of 104', processedFiles: 160 });
    assert.match(f.text(), /Coast.mp4/); assert.match(f.text(), /batch 3 of 104/); assert.match(f.text(), /0 of 200/);
    const bars = f.descendants().filter(n => n.tag === 'progress');
    assert.deepEqual(bars.map(n => n.value), [0, 0]);
    assert.doesNotMatch(f.text(), /Continue browsing/);
});

test('saved unknown request needs explicit renewed consent and Retry, never Start', async () => {
    const f = fixture({ status: { runId: 'saved', revision: 9, state: 'blocked', reason: 'request-unknown', retryNotice: 'Explicit Retry may incur extra cost.', jobs: ['tags'], divisions: ['image'], stages: [] } });
    await f.controller.enter({ advanced: true }); assert.match(f.text(), /extra cost/);
    await f.click('Retry · possible extra cost'); assert.equal(f.calls.some(c => c[0] === 'resume'), false);
    await f.consent(); await f.click('Retry · possible extra cost');
    const req = f.calls.find(c => c[0] === 'resume')[1];
    assert.equal(req.retry, true); assert.equal(req.expectedRevision, 9); assert.equal(req.runId, 'saved');
    assert.equal(f.calls.some(c => c[0] === 'start'), false);
});

test('advanced setup drops a stuck legacy organizer job and starts at the choose screen', async () => {
    const f = fixture({ organization: { state: 'blocked', pending: 12, divisions: ['video'], retryNotice: 'Explicit Retry may incur extra cost.' } });
    await f.controller.enter({ advanced: true });
    assert.ok(f.calls.some(c => c[0] === 'organize-cancel'));
    assert.doesNotMatch(f.text(), /Recover previous organisation/);
    assert.match(f.text(), /How would you like to set up/);
    assert.equal(f.calls.some(c => c[0] === 'organize-start'), false);
});

test('safe close pauses running work; failed pause keeps the guide open', async () => {
    const f = fixture(); await f.controller.enter({ advanced: true }); await f.consent(); await f.controller.start();
    assert.equal(await f.controller.close(), true);
    assert.equal(f.calls.filter(c => c[0] === 'pause').length, 1);
    assert.ok(f.calls.find(c => c[0] === 'library'));
    const failed = fixture({ api: { librarySetupPause: async () => { throw Error('store unavailable'); } } });
    await failed.controller.enter({ advanced: true }); await failed.consent(); await failed.controller.start();
    assert.equal(await failed.controller.close(), false);
    assert.match(failed.text(), /store unavailable/); assert.equal(failed.calls.some(c => c[0] === 'library'), false);
});

test('cancel requires confirmation and waits for settled host work before partial review', async () => {
    const f = fixture(); await f.controller.enter({ advanced: true }); await f.consent(); await f.controller.start();
    await f.click('Cancel'); await f.click('Apply confirmed change');
    assert.equal(f.calls.some(c => c[0] === 'cancel'), false);
    await f.find('reset-confirm').emit('change', true); await f.click('Apply confirmed change');
    assert.match(f.text(), /waiting for requests to settle/); assert.equal(f.calls.some(c => c[0] === 'review'), false);
    await f.event({ ...f.controller.getStatus(), revision: 3, state: 'cancelled', reviewAvailable: true });
    assert.match(f.text(), /Organisation cancelled/); await f.click('Review organisation');
    assert.equal(f.calls.filter(c => c[0] === 'review').length, 1);
});

test('guided completion precedes scoped review and explicit next-pool continuation', async () => {
    const f = fixture(); await f.controller.enter({ advanced: true }); await f.click('Advanced'); await f.consent();
    await f.click('Start guided setup'); await f.click('Organisation choices'); await f.consent(); await f.click('Prepare video');
    const previous = f.controller.getStatus();
    await f.event({ ...previous, revision: 2, state: 'review', reviewDivision: 'video', division: 'image', reviewAvailable: true });
    assert.match(f.text(), /Organisation complete/); assert.equal(f.calls.some(c => c[0] === 'review'), false);
    await f.click('Review organisation'); assert.deepEqual(f.calls.find(c => c[0] === 'review')[1].divisions, ['video']);
    await f.click('Continue with Images'); await f.click('Organisation choices'); await f.click('Prepare images');
    assert.equal(f.calls.filter(c => c[0] === 'continue').length, 1);
    assert.equal(f.calls.find(c => c[0] === 'continue')[1].authorization, undefined, 'unchanged guided pools reuse host-owned run-wide consent');
});

test('reset uses exact root/pool keys and preview-bound confirmation, with manual protection default', async () => {
    const f = fixture(); await f.controller.enter({ pool: 'video', reset: true });
    const scope = f.calls.find(c => c[0] === 'scope')[1]; assert.deepEqual(Object.keys(scope.pools), ['video']);
    const preview = f.calls.find(c => c[0] === 'preview')[1]; assert.equal(preview.includeProtected, false);
    assert.deepEqual(preview.target.assetKeys, ['folders:fixture-1', 'folders:fixture-2']);
    assert.match(f.text(), /1 protected manual placement kept/);
    await f.click('Apply confirmed change'); assert.equal(f.calls.some(c => c[0] === 'apply'), false);
    await f.find('include-protected').emit('change', true);
    assert.equal(f.calls.filter(c => c[0] === 'preview').at(-1)[1].includeProtected, true);
    assert.equal(f.find('reset-confirm').checked, false);
    await f.find('reset-confirm').emit('change', true); await f.click('Apply confirmed change');
    assert.equal(f.calls.find(c => c[0] === 'apply')[1].id, 'preview-1');
});

test('tag maintenance is scoped and confirmed; unavailable worker/model and no matching roots block start', async () => {
    const f = fixture(); await f.controller.enter({ advanced: true }); await f.click('Tidy automatic tags…');
    await f.find('reset-confirm').emit('change', true); await f.click('Apply confirmed change');
    const req = f.calls.filter(c => c[0] === 'maintenance').at(-1)[1];
    assert.equal(req.apply, true); assert.equal(req.confirmation, 'tag-preview'); assert.deepEqual(Object.keys(req.choices.pools), ['video']);
    const local = fixture({ settings: { aiProvider: '', aiModels: {} } }); await local.controller.enter({ advanced: true });
    assert.equal(local.find('job-video-organise').disabled, true); assert.equal(local.find('job-video-tags').disabled, false);
    assert.doesNotMatch(local.text(), /API.key/i);
    const unavailable = fixture(), baseInfo = unavailable.api.librarySetupInfo;
    unavailable.api.librarySetupInfo = async opts => ({ ...await baseInfo(opts), disclosures: [{ id: 'tags', available: false }] });
    await unavailable.controller.enter({ advanced: true }); await unavailable.consent(); assert.equal(unavailable.controller.canStart(), false);
    assert.match(unavailable.text(), /worker or catalogue is unavailable/);
});

test('developer browsing reopens the same run without new starts; stale status is ignored', async () => {
    const f = fixture({ dev: true }); await f.controller.enter({ advanced: true }); await f.consent(); await f.controller.start();
    await f.click('Continue browsing'); assert.ok(f.calls.find(c => c[0] === 'browse'));
    await f.controller.enter({ advanced: true });
    assert.equal(f.calls.filter(c => c[0] === 'start').length, 1); assert.equal(f.calls.filter(c => c[0] === 'subscribe').length, 1);
    await f.event({ runId: 'obsolete', revision: 0, state: 'completed' }); assert.equal(f.controller.getStatus().runId, 'run-1');
});

test('credential failure and changed authorization prevent dispatch; review has no legacy fallback', async () => {
    const f = fixture({ noReview: true }); await f.controller.enter({ advanced: true }); await f.consent();
    f.fail(true); await f.controller.start(); assert.equal(f.calls.some(c => c[0] === 'start'), false);
    f.fail(false); await f.consent(); f.settings.aiEngine = 'provider'; await f.controller.start();
    assert.equal(f.calls.some(c => c[0] === 'start'), false); assert.match(f.text(), /changed/);
    await f.consent(); await f.controller.start();
    await f.event({ ...f.controller.getStatus(), revision: 3, state: 'completed', reviewAvailable: true });
    await f.click('Review organisation'); assert.match(f.text(), /Review is unavailable/);
    assert.equal(f.calls.some(c => c[0] === 'preview'), false);
});

const media = { settings: { localFolders: ['D:/Fixture media'], folderTypes: {} }, api: { folderCounts: async () => ({ 'D:/Fixture media': { shown: 5, skipped: 0 } }) } };
const simple = (extra = {}) => fixture({ ...media, ...extra, settings: { ...media.settings, ...extra.settings }, api: { ...media.api, ...extra.api } });

test('opening setup shows Choose with folders, type selects and media checkboxes and none of the advanced controls', async () => {
    const f = simple(); await f.controller.enter();
    assert.match(f.text(), /Files never move/); assert.match(f.text(), /D:\/Fixture media/); assert.match(f.text(), /5 files/);
    assert.ok(f.find('simple-type-0')); assert.equal(f.find('simple-type-0').children.length, 7);
    for (const id of ['video', 'image', 'music', 'sfx', 'texture', 'gif']) assert.ok(f.find('simple-media-' + id), id);
    assert.equal(f.find('simple-media-video').checked, true);
    assert.equal(f.descendants().some(n => n.class === 'flow-toggle'), false);
    for (const id of ['video-depth', 'video-notes', 'video-rules', 'provider', 'model', 'consent']) assert.equal(f.find(id), undefined, id);
});

test('Organize without an AI provider saves choices without organise, rescans and reaches Done', async () => {
    const f = simple({ settings: { aiProvider: '', aiModels: {} }, api: { rescanFolders: async () => { seen.push('rescan'); return {}; }, organizationOverview: async () => overview } });
    const seen = [], overview = { organized: 0, ungrouped: 0, needsLook: 0, divisions: { video: [] } };
    await f.controller.enter(); await f.click('Organize');
    const request = f.calls.find(c => c[0] === 'start')[1];
    assert.deepEqual(seen, ['rescan']);
    assert.equal(Object.values(request.pools).some(p => p.jobs.includes('organise')), false);
    assert.deepEqual(request.pools.video.jobs, ['details', 'tags']);
    assert.deepEqual(request.pools.video.roots, ['library', 'root-fixture']);
    assert.equal(Object.keys(request.pools).includes('image'), true);
    assert.equal(f.settings.librarySetupChoices.pools.video.jobs.includes('organise'), false);
    assert.match(f.text(), /Organize your library/);
});

const questionOverview = () => ({ organized: 40, ungrouped: 22, needsLook: 2, divisions: {
    music: [{ key: 'fr1', id: 'fr1', name: 'JoJo', role: 'umbrella', parentId: null, files: [], more: 0 },
        { key: 'al1', id: 'al1', name: 'Steel Ball Run Fan OST', role: 'set', parentId: 'fr1', folder: '~/fan', needsLook: true, why: 'folder-name', files: [{}], more: 13 },
        { key: 'al2', id: 'al2', name: 'Chiptune Pack', role: 'set', parentId: null, needsLook: true, why: 'folder-name', files: [], more: 29 },
        { name: 'Ungrouped files', unassigned: true, files: [{}, {}], more: 20 }], video: [], image: [] } });

test('Chunk 217: after a run the guide asks one question at a time and keys answer it', async () => {
    const overview = questionOverview(), edits = [], music = () => overview.divisions.music;
    const f = simple({ api: { organizationOverview: async () => overview,
        confirmGroup: async key => { edits.push(['confirm', key]); music().find(g => `folders:audio:${g.key}` === key).needsLook = false; return true; },
        groupEditChoices: async () => ({ revision: 7, groups: [] }), previewGroupEdit: async () => ({ confirmation: 'ok' }),
        editGroups: async r => { edits.push(['edit', r]); music().find(g => `folders:audio:${g.key}` === r.keys[0]).needsLook = false; return true; } } });
    await f.controller.enter(); await f.click('Organize');
    assert.match(f.text(), /Organize your library/); assert.match(f.text(), /1 of 2/);
    assert.match(f.text(), /Is this part of JoJo\?/); assert.match(f.text(), /22 files fit no group/);
    assert.equal(f.controller.key({ key: '2', preventDefault() {} }), true);
    await new Promise(setImmediate); await new Promise(setImmediate);
    assert.equal(edits[0][1].action, 'remove'); assert.deepEqual(edits[0][1].keys, ['folders:audio:al1']);
    assert.match(f.text(), /Is this one album\?/); assert.match(f.text(), /1 of 1/);
    f.controller.key({ key: '1', preventDefault() {} }); await new Promise(setImmediate); await new Promise(setImmediate);
    assert.deepEqual(edits[1], ['confirm', 'folders:audio:al2']);
    assert.match(f.text(), /Nothing to ask/);
    await f.click('Done'); assert.equal(f.calls.find(c => c[0] === 'library')[1].cancelled, false);
});

test('Chunk 217: question screen offers Sort with AI from the estimate, or Set up AI without a model', async () => {
    const asked = [];
    const organizeStart = async opts => { asked.push(opts); return opts.estimate ? { requests: 2, tokens: 3400, sent: 'Names go to your AI.' } : { requests: 2, applied: 1 }; };
    const api = { organizeStart, organizationOverview: async () => questionOverview() };
    const f = simple({ api });
    await f.controller.enter(); await f.click('Organize');
    assert.deepEqual(asked, [{ mode: 'leftovers', estimate: true }], 'estimating sends nothing to the AI');
    await f.click('Sort with AI');
    assert.deepEqual(asked[1], { mode: 'leftovers' });
    const none = simple({ settings: { aiProvider: '', aiModels: {} }, api });
    await none.controller.enter(); await none.click('Organize');
    assert.doesNotMatch(none.text(), /Sort with AI/); assert.match(none.text(), /Set up AI/);
});

test('Settings Advanced still renders the pool options and the old mode toggle', async () => {
    const f = simple(); await f.controller.enter({ advanced: true });
    assert.ok(f.find('job-video-tags')); assert.ok(f.find('video-depth')); assert.ok(f.descendants().some(n => n.class === 'flow-toggle'));
    assert.equal(f.find('simple-media-video'), undefined);
});

test('Organize asks for confirmation only when the rebuild checkbox is checked', async () => {
    const seen = [], overview = { organized: 3, divisions: { video: [{ name: 'A' }] } };
    const api = { organizationOverview: async () => overview, startOver: async () => { seen.push(['rebuild']); }, rescanFolders: async () => { seen.push(['rescan']); return {}; } };
    const f = simple({ api });
    await f.controller.enter(); assert.equal(f.find('simple-rebuild-layout').checked, false);
    await f.click('Organize'); assert.deepEqual(seen.map(s => s[0]), ['rescan']);
    seen.length = 0;
    const g = simple({ api });
    await g.controller.enter(); await g.find('simple-media-video').emit('change', false);
    await g.find('simple-rebuild-layout').emit('change', true);
    assert.doesNotMatch(g.text(), /Are you sure/);
    await g.click('Organize');
    assert.match(g.text(), /Are you sure/);
    assert.match(g.text(), /manual and AI edits/); assert.deepEqual(seen, []);
    await g.click('Go back'); assert.deepEqual(seen, []);
    await g.click('Organize'); await g.click('Rebuild entire library');
    assert.deepEqual(seen.map(s => s[0]), ['rebuild', 'rescan']);
    assert.ok(g.calls.find(c => c[0] === 'start')[1].pools.video);
});

test('simple setup exposes unfinished organizer work even after a completed setup run', async () => {
    let pending = true;
    const f = simple({ api: {
        librarySetupStatus: async () => ({ state: 'completed', runId: 'old-setup', revision: 3 }),
        organizeStatus: async () => ({ state: 'paused', canDiscardPending: pending }),
        organizeCancel: async options => { assert.equal(options.discardPending, true); pending = false; },
    } });
    await f.controller.enter();
    await f.click('Organize');
    assert.equal(f.calls.some(c => c[0] === 'start'), false);
    await f.click('Discard unfinished run');
    await f.click('Organize');
    assert.equal(f.calls.some(c => c[0] === 'start'), true);
});

test('Set up library opens its controls during an existing run and can stop that run', async () => {
    const f = simple({ api: { organizationOverview: async () => questionOverview() } });
    const running = { state: 'running', runId: 'previous-setup', revision: 7, job: 'tags', percent: 0, stages: [] };
    await f.event(running);
    await f.controller.enter();
    assert.match(f.text(), /Set up your library/);
    assert.ok(f.find('simple-rebuild-layout').disabled);
    await f.click('Review current run');
    assert.match(f.text(), /Organize your library/);
    await f.click('Back to setup');
    await f.click('Stop current run');
    assert.deepEqual(f.calls.find(c => c[0] === 'cancel')[1], { runId: 'previous-setup', expectedRevision: 7 });
    assert.match(f.text(), /Stopping the current setup/);
    await f.event({ ...running, revision: 9, state: 'cancelled' });
    assert.equal(f.find('simple-rebuild-layout').disabled, false);
    assert.equal(f.calls.some(c => c[0] === 'start'), false);
});
