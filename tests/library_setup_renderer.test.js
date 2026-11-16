const test = require('node:test');
const assert = require('node:assert/strict');
const { fixture } = require('./library_setup_guide_fixture');

test('guide acknowledges Start before a delayed host reply and blocks duplicate submission', async () => {
    let release; const wait = new Promise(r => { release = r; });
    const f = fixture({ api: { librarySetupStart: async opts => { f.calls.push(['start', opts]); await wait; return { state: 'running', runId: 'new', revision: 1, division: 'video', stages: [], percent: 0 }; } } });
    await f.controller.enter(); await f.consent();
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
    await f.controller.enter(); await f.consent(); await f.controller.start();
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
    const f = fixture(); await f.controller.enter(); await f.consent();
    await f.find('root-video-library').emit('change', false);
    assert.equal(f.controller.canStart(), false);
    assert.match(f.text(), /Final cost is unknown/);
    assert.match(f.text(), /3 files/);
    await f.consent(); await f.controller.start();
    assert.deepEqual(f.calls.find(c => c[0] === 'start')[1].pools.video.roots, ['root-fixture']);
    const empty = fixture(); await empty.controller.enter();
    for (const id of ['video', 'image', 'music', 'sfx', 'texture', 'gif']) await empty.find('media-' + id).emit('change', false);
    await empty.controller.start(); assert.equal(empty.calls.some(c => c[0] === 'start'), false);
});

test('zero processed results retain real filename/activity and identical host progress bars', async () => {
    const f = fixture(); await f.controller.enter(); await f.consent(); await f.controller.start();
    const status = f.controller.getStatus();
    await f.event({ ...status, revision: 2, phase: 'grouping', filename: 'Coast.mp4', processed: 0, totalWork: 200, percent: 0 });
    f.controller.progress({ label: 'Grouping video · batch 3 of 104', processedFiles: 160 });
    assert.match(f.text(), /Coast.mp4/); assert.match(f.text(), /batch 3 of 104/); assert.match(f.text(), /0 of 200/);
    const bars = f.descendants().filter(n => n.tag === 'progress');
    assert.deepEqual(bars.map(n => n.value), [0, 0]);
    assert.equal(f.$('#setupDock').hidden, true);
    assert.doesNotMatch(f.text(), /Continue browsing/);
});

test('saved unknown request needs explicit renewed consent and Retry, never Start', async () => {
    const f = fixture({ status: { runId: 'saved', revision: 9, state: 'blocked', reason: 'request-unknown', retryNotice: 'Explicit Retry may incur extra cost.', jobs: ['tags'], divisions: ['image'], stages: [] } });
    await f.controller.enter(); assert.match(f.text(), /extra cost/);
    await f.click('Retry · possible extra cost'); assert.equal(f.calls.some(c => c[0] === 'resume'), false);
    await f.consent(); await f.click('Retry · possible extra cost');
    const req = f.calls.find(c => c[0] === 'resume')[1];
    assert.equal(req.retry, true); assert.equal(req.expectedRevision, 9); assert.equal(req.runId, 'saved');
    assert.equal(f.calls.some(c => c[0] === 'start'), false);
});

test('legacy organizer recovery stays separate and repeats no request without consent', async () => {
    const f = fixture({ organization: { state: 'blocked', pending: 12, divisions: ['video'], retryNotice: 'Explicit Retry may incur extra cost.' } });
    await f.controller.enter(); assert.match(f.text(), /Recover previous organisation/);
    await f.controller.start(); assert.equal(f.calls.some(c => c[0] === 'start'), false);
    await f.consent(); await f.click('Retry · possible extra cost');
    assert.deepEqual(f.calls.find(c => c[0] === 'organize-start')[1], { retry: true });
});

test('safe close pauses running work; failed pause keeps the guide open', async () => {
    const f = fixture(); await f.controller.enter(); await f.consent(); await f.controller.start();
    assert.equal(await f.controller.close(), true);
    assert.equal(f.calls.filter(c => c[0] === 'pause').length, 1);
    assert.ok(f.calls.find(c => c[0] === 'library'));
    const failed = fixture({ api: { librarySetupPause: async () => { throw Error('store unavailable'); } } });
    await failed.controller.enter(); await failed.consent(); await failed.controller.start();
    assert.equal(await failed.controller.close(), false);
    assert.match(failed.text(), /store unavailable/); assert.equal(failed.calls.some(c => c[0] === 'library'), false);
});

test('cancel requires confirmation and waits for settled host work before partial review', async () => {
    const f = fixture(); await f.controller.enter(); await f.consent(); await f.controller.start();
    await f.click('Cancel'); await f.click('Apply confirmed change');
    assert.equal(f.calls.some(c => c[0] === 'cancel'), false);
    await f.find('reset-confirm').emit('change', true); await f.click('Apply confirmed change');
    assert.match(f.text(), /waiting for requests to settle/); assert.equal(f.calls.some(c => c[0] === 'review'), false);
    await f.event({ ...f.controller.getStatus(), revision: 3, state: 'cancelled', reviewAvailable: true });
    assert.match(f.text(), /Organisation cancelled/); await f.click('Review organisation');
    assert.equal(f.calls.filter(c => c[0] === 'review').length, 1);
});

test('guided completion precedes scoped review and explicit next-pool continuation', async () => {
    const f = fixture(); await f.controller.enter(); await f.click('Guide me through it'); await f.consent();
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
    const f = fixture(); await f.controller.enter(); await f.click('Start fresh · Video…');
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
    const f = fixture(); await f.controller.enter(); await f.click('Tidy automatic tags…');
    await f.find('reset-confirm').emit('change', true); await f.click('Apply confirmed change');
    const req = f.calls.filter(c => c[0] === 'maintenance').at(-1)[1];
    assert.equal(req.apply, true); assert.equal(req.confirmation, 'tag-preview'); assert.deepEqual(Object.keys(req.choices.pools), ['video']);
    const local = fixture({ settings: { aiProvider: '', aiModels: {} } }); await local.controller.enter();
    assert.equal(local.find('job-video-organise').disabled, true); assert.equal(local.find('job-video-tags').disabled, false);
    assert.doesNotMatch(local.text(), /API.key/i);
    const unavailable = fixture(), baseInfo = unavailable.api.librarySetupInfo;
    unavailable.api.librarySetupInfo = async opts => ({ ...await baseInfo(opts), disclosures: [{ id: 'tags', available: false }] });
    await unavailable.controller.enter(); await unavailable.consent(); assert.equal(unavailable.controller.canStart(), false);
    assert.match(unavailable.text(), /worker or catalogue is unavailable/);
});

test('developer browsing reopens the same run without new starts; stale status is ignored', async () => {
    const f = fixture({ dev: true }); await f.controller.enter(); await f.consent(); await f.controller.start();
    await f.click('Continue browsing'); assert.ok(f.calls.find(c => c[0] === 'browse')); assert.equal(f.$('#setupDock').hidden, false);
    await f.$('#setupDockOpen').emit('click'); await f.controller.enter();
    assert.equal(f.calls.filter(c => c[0] === 'start').length, 1); assert.equal(f.calls.filter(c => c[0] === 'subscribe').length, 1);
    await f.event({ runId: 'obsolete', revision: 0, state: 'completed' }); assert.equal(f.controller.getStatus().runId, 'run-1');
});

test('credential failure and changed authorization prevent dispatch; review has no legacy fallback', async () => {
    const f = fixture({ noReview: true }); await f.controller.enter(); await f.consent();
    f.fail(true); await f.controller.start(); assert.equal(f.calls.some(c => c[0] === 'start'), false);
    f.fail(false); await f.consent(); f.settings.aiEngine = 'provider'; await f.controller.start();
    assert.equal(f.calls.some(c => c[0] === 'start'), false); assert.match(f.text(), /changed/);
    await f.consent(); await f.controller.start();
    await f.event({ ...f.controller.getStatus(), revision: 3, state: 'completed', reviewAvailable: true });
    await f.click('Review organisation'); assert.match(f.text(), /Review is unavailable/);
    assert.equal(f.calls.some(c => c[0] === 'preview'), false);
});
