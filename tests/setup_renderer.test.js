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
    let persisted = saved, rejectSave = '', rejectCredentials = false, picker = null, status = { state: hostState };
    const api = {
        saveSettings: async patch => { calls.push(['save', patch.librarySetup]); if (patch.librarySetup === rejectSave) throw Error('disk full'); persisted = patch.librarySetup; return { ...state.settings, ...patch }; },
        toolStatus: async () => ({}), organizeStatus: async () => ({ ...status }), organizeInfo: async () => ({}),
        organizationOverview: async () => ({ divisions: {}, canUndo: false, organized: 0, ungrouped: 0 }),
        organizeStart: async () => { calls.push(['start']); status = { state: 'running' }; return status; },
        organizePause: async () => { calls.push(['pause']); status = { state: 'paused' }; }, onOrganizationStatus() {},
    };
    const noop = () => {};
    const context = { $, document, Welcome, state, api, ui: {}, AiTagger: { settingsChanged: noop },
        h: (tag, attrs, ...children) => new Element(attrs, children), toast: (...args) => calls.push(['toast', ...args]),
        flushCredentials: async () => { calls.push(['flush']); return !rejectCredentials; },
        addFolder: async () => { calls.push(['picker']); if (picker) state.settings.localFolders.push(picker); },
        paintWelcomeSites: noop, paintWelcomeChips: noop, paintWelcomeAi: noop, runWelcomeDemo: noop, stopWelcomeDemo: noop,
        openSettings: noop, organizeFolders: noop, runSearch: noop, refreshOrganizationActions: noop };
    vm.createContext(context);
    vm.runInContext(source.slice(source.indexOf('    // Welcome flow: shown once'), source.indexOf('    // A run owns one exact scope')), context);
    return { $, state, calls, document, saved: () => persisted, failSave: value => { rejectSave = value; }, failCredentials: value => { rejectCredentials = value; }, picker: value => { picker = value; },
        offer: () => vm.runInContext('offerWelcome()', context), replay: () => vm.runInContext('openWelcome(true)', context),
        next: async n => { for (let i = 0; i < n; i++) { await $('#welcomeNext').emit('click'); await new Promise(setImmediate); } } };
}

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
    assert.equal(f.$('#welcomeNext').textContent, 'Organize library');
    assert.equal(f.calls.filter(c => c[0] === 'start').length, 0);
    await f.next(1); assert.equal(f.calls.filter(c => c[0] === 'start').length, 1);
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
