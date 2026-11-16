const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../plugin/js/app.js'), 'utf8');
const Welcome = require('../plugin/js/welcome');

// Exercise the public setup flow against the current host-owned organization contract.
function fixture(saved = 'pending', hostState = 'idle') {
    const document = { activeElement: null }, elements = new Map(), calls = [];
    class Element {
        constructor(attrs = {}, children = []) { Object.assign(this, attrs); this.children = children.flat().filter(Boolean); this.style = {}; this.listeners = {}; }
        addEventListener(name, fn) { this.listeners[name] = fn; }
        emit(name) { return this.listeners[name]?.({ preventDefault() {} }); }
        replaceChildren(...children) { this.children = children; }
        append(...children) { this.children.push(...children); }
        setAttribute(k, v) { this[k] = v; }
        focus() { document.activeElement = this; }
        showModal() { this.open = true; }
        close() { this.open = false; return this.emit('close'); }
    }
    const $ = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
    const state = { settings: { librarySetup: saved, localFolders: [], aiProvider: '' }, site: 'folders' };
    let persisted = saved, rejectSave = '', rejectCredentials = false, picker = null, status = { state: hostState, revision: 0, stages: [], ...(hostState !== 'idle' ? { runId: 'saved-run', jobs: ['organise', 'details', 'tags'], divisions: ['video', 'music', 'sfx', 'image', 'texture', 'gif'] } : {}) }, statusListener;
    const api = {
        saveSettings: async patch => { calls.push(['save', patch.librarySetup]); if (patch.librarySetup === rejectSave) throw Error('disk full'); persisted = patch.librarySetup; return { ...state.settings, ...patch }; },
        toolStatus: async () => ({}), organizeStatus: async () => ({ ...status }), organizeInfo: async () => ({}),
        librarySetupStatus: async () => ({ ...status }), librarySetupInfo: async opts => ({ ...opts, authorization: JSON.stringify(opts), disclosures: [], provider: '', engine: 'local' }),
        librarySetupStart: async opts => { calls.push(['start', opts]); return status = { ...opts, runId: 'new-run', state: 'running', revision: 1, stages: [] }; },
        librarySetupPause: async () => { calls.push(['pause']); return status = { ...status, state: 'paused' }; },
        librarySetupResume: async opts => { calls.push(['resume', opts]); return status = { ...status, state: 'running' }; },
        onLibrarySetupStatus: fn => { statusListener = fn; },
        organizationOverview: async () => ({ divisions: {}, canUndo: false, organized: 0, ungrouped: 0 }),
        organizeStart: async opts => { calls.push(['start', opts]); status = { state: 'running' }; return status; },
        organizePause: async () => { calls.push(['pause']); status = { state: 'paused' }; }, onOrganizationStatus() {},
    };
    const noop = () => {};
    const context = { $, document, Welcome, LibrarySetupUI: require('../plugin/js/librarysetup'), LibraryReviewUI: require('../plugin/js/libraryreview'), state, api, ui: {}, AiTagger: { settingsChanged: noop },
        h: (tag, attrs, ...children) => new Element(attrs, children), toast: (...args) => calls.push(['toast', ...args]),
        flushCredentials: async () => { calls.push(['flush']); return !rejectCredentials; },
        addFolder: async () => { calls.push(['picker']); if (picker) state.settings.localFolders.push(picker); },
        paintWelcomeSites: noop, paintWelcomeChips: noop, paintWelcomeAi: noop, runWelcomeDemo: noop, stopWelcomeDemo: noop,
        undoGroupEdit: noop, openSettings: noop, organizeFolders: noop, goSite: site => { state.site = site; calls.push(['site', site]); }, runSearch: noop, refreshOrganizationActions: noop };
    vm.createContext(context);
    vm.runInContext(source.slice(source.indexOf('    // Welcome flow: shown once'), source.indexOf('    // A run owns one exact scope')), context);
    return { $, state, calls, document, saved: () => persisted, failSave: value => { rejectSave = value; }, failCredentials: value => { rejectCredentials = value; }, picker: value => { picker = value; },
        offer: () => vm.runInContext('offerWelcome()', context), replay: () => vm.runInContext('openWelcome(true)', context),
        organize: () => vm.runInContext('openOrganizationSetup()', context),
        consent: () => { $('#setupConsent').checked = true; return $('#setupConsent').emit('change'); },
        hostStatus: async next => { status = next; await statusListener(next); await new Promise(setImmediate); },
        next: async n => { for (let i = 0; i < n; i++) { await $('#welcomeNext').emit('click'); await new Promise(setImmediate); } } };
}

test('Settings setup only starts selected preserving jobs after explicit consent', async () => {
    const f = fixture('completed', 'completed'); f.organize(); await new Promise(setImmediate);
    assert.equal(f.$('#reorganizeDlg').open, true);
    assert.ok(!f.$('#welcomeDlg').open);
    assert.ok(f.$('#reorganizeBody').children.includes(f.$('#welcomeStep-first')));
    assert.equal(f.calls.some(c => c[0] === 'start'), false);
    await f.consent(); await f.$('#reorganizeStart').emit('click');
    const start = f.calls.find(c => c[0] === 'start')[1];
    assert.deepEqual(start.jobs, ['organise', 'details', 'tags']);
    assert.equal('restart' in start, false);
});

test('standalone Close and Escape save credentials, restore focus and keep setup untouched', async () => {
    const f = fixture('completed', 'blocked'); f.$('#opener').focus();
    f.organize(); await new Promise(setImmediate);
    f.failCredentials(true); await f.$('#reorganizeClose').emit('click');
    assert.equal(f.$('#reorganizeDlg').open, true);
    f.failCredentials(false); await f.$('#reorganizeDlg').emit('cancel');
    assert.equal(f.$('#reorganizeDlg').open, false);
    assert.equal(f.document.activeElement, f.$('#opener'));
    assert.ok(f.$('#welcomeOrganizationHome').children.includes(f.$('#welcomeStep-first')));
    assert.equal(f.saved(), 'completed');
    await f.replay(); await f.next(4);
    assert.equal(f.$('#welcomeDlg').open, true);
    assert.equal(f.calls.some(c => c[0] === 'start'), false);
});

test('standalone progress events refresh its run controls and closing never pauses work', async () => {
    const f = fixture('completed', 'running'); f.organize(); await new Promise(setImmediate);
    assert.equal(f.$('#welcomeRun').hidden, false);
    await f.hostStatus({ runId: 'saved-run', jobs: ['organise'], divisions: ['music'], stages: [], state: 'blocked', total: 2, reason: 'provider' });
    assert.equal(f.$('#welcomeResume').hidden, false);
    assert.match(f.$('#welcomeFirstErr').textContent, /Connect your AI/);
    await f.$('#reorganizeClose').emit('click');
    assert.equal(f.calls.some(c => c[0] === 'pause'), false);
});

test('Resume saves newly entered AI credentials before starting and stops if saving fails', async () => {
    const f = fixture('completed', 'blocked');
    f.organize(); await new Promise(setImmediate);
    f.failCredentials(true);
    await f.$('#welcomeResume').emit('click');
    assert.equal(f.calls.some(c => c[0] === 'start'), false);
    f.failCredentials(false);
    await f.$('#welcomeResume').emit('click');
    const start = f.calls.findIndex(c => c[0] === 'resume');
    assert.ok(start > f.calls.findIndex(c => c[0] === 'flush'));
});

test('media checkboxes select the scope sent to preserving setup and empty selection blocks Start', async () => {
    const f = fixture('completed', 'completed'); f.organize(); await new Promise(setImmediate);
    const labels = f.$('#welcomeMediaChoices').children;
    assert.equal(labels.length, 6);
    for (let i = 0; i < labels.length; i++) if (i !== 1) labels[i].children[0].onchange({ target: { checked: false } });
    await new Promise(setImmediate); await f.consent(); await f.$('#reorganizeStart').emit('click');
    assert.deepEqual(Array.from(f.calls.find(c => c[0] === 'start')[1].divisions), ['music']);
    const empty = fixture('completed', 'completed'); empty.organize(); await new Promise(setImmediate);
    for (const label of empty.$('#welcomeMediaChoices').children) label.children[0].onchange({ target: { checked: false } });
    await empty.$('#reorganizeStart').emit('click');
    assert.equal(empty.calls.some(c => c[0] === 'start'), false);
    assert.equal(empty.$('#reorganizeStart').disabled, true);
});

test('fresh setup offers once, folder cancellation stays open, and Skip survives restart without AI', async () => {
    const f = fixture(); await f.offer();
    assert.equal(f.saved(), 'offered'); assert.equal(f.$('#welcomeDlg').open, true);
    await f.$('#welcomeAddFolder').emit('click'); assert.equal(f.$('#welcomeDlg').open, true);
    f.picker('D:/Sample music'); await f.$('#welcomeAddFolder').emit('click');
    assert.deepEqual(f.state.settings.localFolders, ['D:/Sample music']);
    await f.$('#welcomeSkip').emit('click'); assert.equal(f.saved(), 'skipped');
    const restart = fixture(f.saved()); await restart.offer(); assert.ok(!restart.$('#welcomeDlg').open);
    assert.equal(f.calls.filter(c => c[0] === 'start').length, 0);
});

test('Escape flushes credentials, dismisses setup and restores focus', async () => {
    const f = fixture(); f.$('#opener').focus(); await f.offer();
    await f.$('#welcomeDlg').emit('cancel');
    assert.equal(f.saved(), 'skipped'); assert.equal(f.$('#welcomeDlg').open, false);
    assert.equal(f.document.activeElement, f.$('#opener'));
    assert.ok(f.calls.some(c => c[0] === 'flush'));
});

test('old installations and offered state suppress setup; failed offered write prevents opening', async () => {
    for (const saved of ['legacy', 'offered', 'completed', 'skipped']) { const f = fixture(saved); await f.offer(); assert.ok(!f.$('#welcomeDlg').open); }
    const f = fixture(); f.failSave('offered'); await f.offer();
    assert.equal(f.saved(), 'pending'); assert.ok(!f.$('#welcomeDlg').open);
});

test('navigation reads organization state without authorizing; only explicit Start starts work', async () => {
    const f = fixture(); await f.offer(); await f.next(4);
    assert.equal(f.$('#welcomeNext').textContent, 'Start setup');
    assert.equal(f.$('#setupJobs').children.length, 3);
    assert.ok(f.$('#setupJobs').children.every(row => row.children[0].checked));
    assert.equal(f.calls.filter(c => c[0] === 'start').length, 0);
    await f.consent(); await f.next(1); assert.equal(f.calls.filter(c => c[0] === 'start').length, 1);
    assert.equal(f.saved(), 'offered');
});

test('replay preserves setup state and never starts completed work; completion failures still close honestly', async () => {
    for (const saved of ['completed', 'skipped', 'legacy']) {
        const f = fixture(saved, 'completed'); await f.replay(); await f.next(5);
        assert.equal(f.$('#welcomeDlg').open, false); assert.equal(f.saved(), saved);
        assert.equal(f.calls.filter(c => c[0] === 'save' || c[0] === 'start').length, 0);
    }
    const f = fixture('pending', 'completed'); await f.offer(); f.failSave('completed'); await f.next(5);
    assert.equal(f.saved(), 'offered'); assert.equal(f.$('#welcomeDlg').open, false);
    assert.ok(f.calls.some(c => c[0] === 'toast' && /Could not save library setup/.test(c[1])));
});

test('rejected credential flush retains the setup step and blocks navigation, Skip and Escape', async () => {
    const f = fixture(); await f.offer(); f.failCredentials(true);
    await f.next(1); assert.equal(f.$('#welcomeNext').textContent, 'Get started');
    await f.$('#welcomeSkip').emit('click'); await f.$('#welcomeDlg').emit('cancel');
    assert.equal(f.$('#welcomeDlg').open, true); assert.equal(f.saved(), 'offered');
    f.failCredentials(false); await f.$('#welcomeSkip').emit('click'); assert.equal(f.saved(), 'skipped');
});
