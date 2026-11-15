const test = require('node:test');
const assert = require('node:assert/strict');
const create = require('../plugin/js/librarysetup');
function fixture(saved = {}, initial = { state: 'idle', stages: [] }) {
    const nodes = new Map(), calls = []; let listener, status = initial, fail = false;
    class Element {
        constructor(attrs = {}, children = []) { Object.assign(this, attrs); this.children = children.flat().filter(Boolean); this.listeners = {}; this.textContent = attrs.text || ''; }
        replaceChildren(...children) { this.children = children; }
        addEventListener(k, fn) { this.listeners[k] = fn; }
        setAttribute(k, v) { this[k] = String(v); }
        removeAttribute(k) { delete this[k]; }
        focus() { calls.push(['focus']); }
        emit(k) { return this.listeners[k]?.(); }
    }
    const $ = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
    const api = {
        librarySetupStatus: async () => { calls.push(['status']); return status; },
        librarySetupInfo: async opts => ({ ...opts, provider: 'fixture-ai', engine: 'local', model: 'fixture-model', budgetK: 20,
            authorization: JSON.stringify(opts), disclosures: opts.jobs.map(id => ({ id, available: true, sent: id + ' sharing', recipients: ['fixture-catalog'] })) }),
        librarySetupStart: async opts => { calls.push(['start', opts]); return status = { ...opts, runId: 'run-1', revision: 1, state: 'running', stages: opts.jobs.map(id => ({ id, state: 'pending', total: 0, processed: 0, exceptions: 0 })) }; },
        librarySetupPause: async opts => { calls.push(['pause', opts]); return status = { ...status, state: 'paused' }; },
        librarySetupResume: async opts => { calls.push(['resume', opts]); return status = { ...status, state: 'running' }; },
        groupEditChoices: async () => { calls.push(['undo-info']); return { canUndo: true }; },
        onLibrarySetupStatus: fn => { calls.push(['subscribe']); listener = fn; },
    };
    const controller = create({ $, h: (tag, attrs, ...children) => new Element(attrs, children), api,
        settings: () => ({ librarySetupChoices: saved.jobs ? saved : null }),
        flushCredentials: async () => !fail, changed: () => {}, browse: async () => { calls.push(['browse', 'all']); return true; },
        open: () => calls.push(['open']), library: async () => calls.push(['library', 'folders']), review: () => calls.push(['review']) });
    return { $, calls, controller, fail: v => { fail = v; }, event: async s => { status = s; listener(s); await Promise.resolve(); },
        consent: () => { $('#setupConsent').checked = true; return $('#setupConsent').emit('change'); } };
}
const settle = () => new Promise(setImmediate);
test('defaults select three ordered jobs, six divisions, TV copy and real disclosures without starting', async () => {
    const f = fixture(); await f.controller.enter();
    assert.equal(f.$('#setupJobs').children.length, 3);
    assert.ok(f.$('#setupJobs').children.every(n => n.children[0].checked));
    assert.equal(f.$('#welcomeMediaChoices').children.length, 6);
    assert.match(JSON.stringify(f.$('#setupJobs').children), /TV shows/);
    assert.match(f.$('#welcomeDisclosure').textContent, /details sharing/);
    assert.match(f.$('#welcomeSpend').textContent, /20/);
    assert.equal(f.$('#setupDock').hidden, true);
    assert.equal(f.calls.some(c => c[0] === 'start'), false);
    assert.equal(f.controller.canStart(), false);
});
test('start, homepage browsing and reopening retain run without additional starts or subscriptions', async () => {
    const f = fixture(); await f.controller.enter(); await f.consent(); await f.controller.start();
    await f.$('#welcomeBrowse').emit('click');
    assert.ok(f.calls.some(c => c[0] === 'browse' && c[1] === 'all'));
    assert.equal(f.$('#setupDock').hidden, false);
    assert.equal(f.$('#setupDock').dataset.runId, 'run-1');
    await f.$('#setupDockOpen').emit('click'); await f.controller.enter();
    assert.equal(f.calls.filter(c => c[0] === 'start').length, 1);
    assert.equal(f.calls.filter(c => c[0] === 'subscribe').length, 1);
    assert.equal('restart' in f.calls.find(c => c[0] === 'start')[1], false);
});
test('credential failure, empty jobs and empty divisions block Start; Video-only details remain selected', async () => {
    const f = fixture({ jobs: ['details'], divisions: ['video'], future: false }); await f.controller.enter(); await f.consent();
    f.fail(true); await f.controller.start(); assert.equal(f.calls.some(c => c[0] === 'start'), false);
    f.fail(false); await f.controller.start();
    assert.deepEqual(f.calls.find(c => c[0] === 'start')[1].jobs, ['details']);
    const empty = fixture(); await empty.controller.enter();
    for (const row of empty.$('#setupJobs').children) await row.children[0].onchange({ target: { checked: false } });
    await empty.consent(); await empty.controller.start(); assert.equal(empty.calls.some(c => c[0] === 'start'), false);
    const scope = fixture(); await scope.controller.enter();
    for (const row of scope.$('#welcomeMediaChoices').children) await row.children[0].onchange({ target: { checked: false } });
    await scope.consent(); await scope.controller.start(); assert.equal(scope.calls.some(c => c[0] === 'start'), false);
});
test('reload restores paused run; retry needs explicit warning and refreshed consent', async () => {
    const initial = { runId: 'saved', revision: 9, state: 'blocked', reason: 'request-unknown', retryNotice: 'Explicit Retry may incur extra cost.', jobs: ['tags'], divisions: ['image'], future: false, stages: [] };
    const f = fixture({}, initial); await f.controller.ready; await f.controller.enter();
    assert.equal(f.$('#setupDock').dataset.runId, 'saved');
    assert.match(f.$('#welcomeFirstErr').textContent, /extra cost/);
    f.fail(true); await f.$('#welcomeResume').emit('click'); assert.equal(f.calls.some(c => c[0] === 'resume'), false);
    f.fail(false); await f.$('#welcomeResume').emit('click');
    assert.equal(f.calls.find(c => c[0] === 'resume')[1].retry, true);
    assert.equal(f.calls.find(c => c[0] === 'resume')[1].expectedRevision, 9);
    assert.equal(f.calls.some(c => c[0] === 'start'), false);
});
test('background completion updates summary without focus, inventory reads or navigation; dismissal is session local', async () => {
    const f = fixture(); await f.controller.enter(); await f.consent(); await f.controller.start();
    const before = f.calls.length;
    await f.event({ runId: 'run-1', revision: 8, state: 'completed-with-exceptions', jobs: ['details'], divisions: ['video'], stages: [{ id: 'details', state: 'completed-with-exceptions', total: 5, processed: 5, exceptions: 1, outcomes: { changed: 4, review: 1 } }] });
    assert.equal(f.calls.slice(before).filter(c => c[0] !== 'undo-info').length, 0);
    assert.equal(f.$('#welcomeUndo').disabled, false);
    assert.match(f.$('#setupDockTitle').textContent, /ready/);
    assert.match(JSON.stringify(f.$('#setupStages').children), /4/);
    await f.$('#setupDockDismiss').emit('click'); assert.equal(f.$('#setupDock').hidden, true);
    await f.$('#setupOpenLibrary').emit('click'); assert.ok(f.calls.some(c => c[0] === 'library'));
});
test('changed connection blocks authorization; resume cannot bypass renewed consent', async () => {
    const saved = { runId: 'saved', revision: 5, state: 'blocked', reason: 'authorization', jobs: ['tags'], divisions: ['image'], stages: [] };
    const f = fixture({}, saved); await f.controller.enter();
    await f.$('#welcomeResume').emit('click');
    assert.equal(f.calls.some(c => c[0] === 'resume'), false);
    await f.consent(); await f.$('#welcomeResume').emit('click');
    assert.ok(f.calls.find(c => c[0] === 'resume')[1].authorization);
    await f.event({ ...saved, runId: 'obsolete', revision: 1 });
    assert.equal(f.$('#setupDock').dataset.runId, 'saved');
});
test('changing scope invalidates consent and keeps non-applicable details selected', async () => {
    const f = fixture({ jobs: ['details'], divisions: ['image'], future: false }); await f.controller.enter();
    assert.match(f.$('#setupApplicability').textContent, /no applicable media/);
    assert.equal(f.$('#setupJobs').children[1].children[0].checked, true);
    await f.consent(); assert.equal(f.controller.canStart(), true);
    await f.$('#welcomeMediaChoices').children[0].children[0].onchange({ target: { checked: true } });
    assert.equal(f.controller.canStart(), false);
});
