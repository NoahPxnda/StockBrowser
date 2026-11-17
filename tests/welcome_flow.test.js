const test = require('node:test');
const assert = require('node:assert/strict');
const { STEPS, DOTS, nextStep, prevStep, replayView, keyHowTo, firstButton, miniTabs } = require('../plugin/js/welcome.js');

test('step order and dots', () => {
    assert.deepEqual(STEPS.map(s => s.id), ['welcome', 'searching', 'sites', 'credits', 'first', 'ready']);
    assert.equal(DOTS, 6);
    assert.deepEqual(STEPS.map(s => s.dot), [0, 1, 2, 3, 4, 5]);
});

const id = i => STEPS[i].id, at = n => STEPS.findIndex(s => s.id === n);

test('setup leads directly to usable result without proposal acceptance', () => {
    assert.equal(id(nextStep(at('credits'))), 'first');
    assert.equal(id(nextStep(at('first'))), 'ready');
    assert.equal(id(prevStep(at('first'))), 'credits');
});

test('nextStep and prevStep stay within bounds', () => {
    assert.equal(nextStep(0), 1);
    assert.equal(nextStep(STEPS.length - 1), STEPS.length - 1);
    assert.equal(prevStep(3), 2);
    assert.equal(prevStep(0), 0);
});

test('replayView reflects current settings without changing them', () => {
    const settings = { disabledSources: ['nasa'], pexelsKey: 'abc', localFolders: ['D:/Music'] };
    const sources = [{ name: 'nasa', label: 'NASA' }, { name: 'archive', label: 'Internet Archive' },
        { name: 'pexels', label: 'Pexels', needsKey: true, keySetting: 'pexelsKey' }, { name: 'pixabay', label: 'Pixabay', needsKey: true, keySetting: 'pixabayKey' }];
    const before = JSON.stringify(settings);
    const v = replayView({ settings, sources, keyResults: new Map([['pexels', { ok: true, text: '✓ Works' }]]), tools: { ytdlp: { ok: true, version: '2026.11.01' } } });
    assert.deepEqual(v.free.map(s => [s.name, s.on]), [['nasa', false], ['archive', true]]);
    assert.deepEqual(v.keyed.map(s => [s.name, s.hasKey, s.test]), [['pexels', true, 'works'], ['pixabay', false, 'none']]);
    assert.deepEqual(v.folders, ['D:/Music']);
    assert.deepEqual(v.ytdlp, { found: true, version: '2026.11.01' });
    assert.equal(JSON.stringify(settings), before);
});

test('failed key test is reported and unknown ytdlp is not found', () => {
    const sources = [{ name: 'pexels', label: 'Pexels', needsKey: true, keySetting: 'pexelsKey' }];
    const v = replayView({ settings: { pexelsKey: 'x' }, sources, keyResults: new Map([['pexels', { ok: false, text: '✗ no' }]]), tools: {} });
    assert.equal(v.keyed[0].test, 'fails');
    assert.deepEqual(v.ytdlp, { found: false, version: '' });
});

test('every key site has numbered how-to steps and an https key page', () => {
    for (const site of ['pexels', 'pixabay', 'unsplash', 'flickr', 'smithsonian', 'shutterstock', 'giphy', 'klipy', 'jamendo', 'freesound', 'youtube', 'lastfm']) {
        const k = keyHowTo(site);
        assert.ok(k.steps.length >= 3, site);
        assert.match(k.url, /^https:\/\//, site);
    }
    assert.equal(keyHowTo('nope'), null);
});

test('explicit start and host running state replace mandatory acceptance', () => {
    assert.deepEqual(firstButton('idle'), { label: 'Organize library', disabled: false });
    assert.equal(firstButton('running').disabled, true);
    assert.equal(firstButton('loading').disabled, true);
    assert.equal(firstButton('completed').label, 'Continue browsing');
});

test('host results report partial work and recovery honestly', () => {
    const { organizationView } = require('../plugin/js/welcome.js');
    for (const state of ['partial', 'paused', 'blocked']) {
        const v = organizationView({ state, total: 6, processed: 3, pending: 3, failed: 1 });
        assert.equal(v.complete, false); assert.equal(v.resumable, true);
        assert.match(v.counts, /3 unprocessed/);
    }
    assert.equal(organizationView({ state: 'completed', pending: 1 }).complete, false);
    assert.equal(organizationView({ state: 'completed' }).complete, true);
    assert.match(organizationView({ retryNotice: 'Retry may incur extra cost.' }).retryNotice, /extra cost/);
});

test('miniTabs drops empty divisions and keeps order', () => {
    const g = [{ id: 'a' }];
    assert.deepEqual(miniTabs({ divisions: { sfx: g, video: g, music: [] } }).map(t => t.id), ['video', 'sfx']);
    assert.deepEqual(miniTabs({ divisions: { video: [], music: [], sfx: [] } }), []);
    assert.deepEqual(miniTabs({ divisions: { music: g } }), [{ id: 'music', label: 'Music' }]);
});

test('all six populated media divisions remain visible in order', () => {
    assert.deepEqual(miniTabs({ divisions: Object.fromEntries(['gif', 'texture', 'image', 'sfx', 'music', 'video'].map(k => [k, [{}]])) }).map(t => t.label), ['Video', 'Music', 'Sound', 'Images', 'Textures', 'GIFs']);
});

// Exercise the real setup handlers without Resolve or provider requests.
function setupFixture(initial = {}, options = {}) {
    const fs = require('node:fs'), vm = require('node:vm');
    const source = fs.readFileSync(require('node:path').join(__dirname, '../plugin/js/app.js'), 'utf8');
    const elements = new Map(), calls = [];
    const document = { activeElement: null };
    class Element {
        constructor(attrs = {}, children = []) { Object.assign(this, attrs); this.children = children.flat(); this.style = {}; this.handlers = {}; }
        addEventListener(name, fn) { this.handlers[name] = fn; }
        replaceChildren(...children) { this.children = children; }
        focus() { document.activeElement = this; }
        close() { this.open = false; }
        showModal() { this.open = true; }
        emit(name, event = {}) { return this.handlers[name]?.(event); }
    }
    const $ = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
    let status = { state: 'idle', pending: 0, ...initial }, listener;
    let revision = options.revision || 5;
    const overview = () => ({ revision, canUndo: true, organized: 6, ungrouped: 0,
        divisions: Object.fromEntries(['video', 'music', 'sfx', 'image', 'texture', 'gif'].map(k => [k, [{ id: k, key: k, name: k, files: [{ key: k + '-file', name: k + '.fixture' }] }]])) });
    const api = {
        organizeStatus: async opts => { calls.push(['status', opts]); return { ...status }; },
        organizeInfo: async () => ({ sent: 'Names and bounded metadata go to your AI; media stays local.' }),
        organizationOverview: async () => overview(),
        organizeStart: async opts => { calls.push(['start', opts]); if (options.start) await options.start(); status = { ...status, state: 'running' }; return { ...status }; },
        organizePause: async () => { calls.push(['pause']); status.state = 'paused'; },
        undoOrganization: async rev => { calls.push(['undo', rev]); status.state = 'paused'; },
        onOrganizationStatus: fn => { listener = fn; },
    };
    const context = { $, document, api, Welcome: require('../plugin/js/welcome.js'), state: { settings: { aiProvider: options.provider === undefined ? 'deepseek' : options.provider, autoFileNew: options.autoFileNew } },
        h: (tag, attrs, ...children) => new Element(attrs, children), welcomeAt: at('first'), welcomeReplay: true,
        openWelcome() {}, showWelcomeStep() {}, endWelcome: value => calls.push(['end', value]),
        refreshOrganizationActions: () => calls.push(['refresh']), runSearch: () => calls.push(['search']), openSettings: page => calls.push(['settings', page]) };
    vm.runInNewContext(source.slice(source.indexOf('    // Organization mutations still refresh Library cards'), source.indexOf('    // Album decisions render')), context);
    return { $, context, calls, change: next => { status = { ...status, ...next }; }, revision: next => { revision = next; }, notify: next => listener(next) };
}

test('automatic commits refresh browsing once per new revision while setup is closed', async () => {
    const f = setupFixture({ state: 'completed', undoRevision: 5 });
    f.context.state.site = 'folders';
    await f.notify({ state: 'completed', undoRevision: 5 });
    await f.notify({ state: 'completed', undoRevision: 5 });
    await f.notify({ state: 'completed', undoRevision: 6 });
    assert.equal(f.calls.filter(c => c[0] === 'search').length, 2);
});

test('cancelling library setup from the welcome flow returns to the step before it', () => {
    const fs = require('node:fs'), vm = require('node:vm');
    const app = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const el = () => ({ setAttribute() {}, children: [], focus() {}, showModal() {}, close() {}, scrollTop: 0 });
    const els = new Map(), $ = sel => { if (!els.has(sel)) els.set(sel, el()); return els.get(sel); };
    const context = { $, Welcome: require('../plugin/js/welcome.js'), document: {}, ui: {}, api: { toolStatus: () => Promise.resolve({}) },
        stopWelcomeDemo() {}, paintWelcomeChips() {}, paintWelcomeSites() {}, runWelcomeDemo() {}, enterWelcomeFirst() {} };
    vm.runInNewContext(app.slice(app.indexOf('    let welcomeOpener = null;'), app.indexOf("    $('#welcomeSkip').addEventListener")) + '\nglobalThis.w = { showWelcomeStep, resumeWelcome, at: () => welcomeAt };', context);
    context.w.showWelcomeStep(at('first'));
    context.w.resumeWelcome({ cancelled: true });
    assert.equal(id(context.w.at()), 'credits');
    context.w.showWelcomeStep(at('first'));
    context.w.resumeWelcome({ cancelled: false });
    assert.equal(id(context.w.at()), 'ready');
});
