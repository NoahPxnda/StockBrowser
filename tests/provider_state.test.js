const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Welcome = require('../plugin/js/welcome');
const { Searcher, sourceInfo } = require('../plugin/core/search');
const source = fs.readFileSync(require('node:path').join(__dirname, '../plugin/js/settings.js'), 'utf8');
const defer = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };

test('disabled sources cannot issue direct requests while not-in-All sources remain directly usable', async () => {
    const values = { disabledSources: ['pixabay'], notInAll: ['pexels'], pexelsKey: 'dummy-key' };
    const searcher = new Searcher({ get: key => values[key] }, async () => { throw Error('Disabled provider must not fetch'); });
    const result = await searcher.search({ site: 'pixabay', kind: 'video', query: 'sea' });
    assert.deepEqual(result.errors, []);
    assert.deepEqual(searcher.sourcesFor('pixabay', 'video'), []);
    assert.deepEqual(searcher.sourcesFor('pexels', 'video'), ['pexels']);
});

function fixture(settings = {}, localStorage) {
    class Element {
        constructor(tag, attrs = {}, children = []) {
            this.tagName = tag.toUpperCase(); this.children = children.flat().filter(Boolean); this.listeners = {}; this.dataset = {}; this.style = {}; this.value = ''; this.className = attrs.class || ''; this.textContent = attrs.text || '';
            this.classList = { toggle() {}, add() {}, remove() {} };
            Object.assign(this, attrs);
            for (const [k, v] of Object.entries(attrs)) if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
            for (const child of this.children) if (typeof child === 'object') child.parentElement = this;
        }
        append(...children) { for (const child of children.flat().filter(Boolean)) { this.children.push(child); if (typeof child === 'object') child.parentElement = this; } }
        replaceChildren(...children) { this.children = []; this.append(...children); }
        addEventListener(name, callback) { (this.listeners[name] ||= []).push(callback); }
        async emit(name) { const event = { target: this, preventDefault() {} }; if (this['on' + name]) await this['on' + name](event); for (const callback of this.listeners[name] || []) await callback(event); }
        querySelector(selector) { return nodes(this).find(n => selector.startsWith('[data-') ? n.dataset[selector.slice(6, -1)] !== undefined : n.className.split(' ').includes(selector.slice(1))) || null; }
        closest(selector) { return selector.includes('credential') ? this.parentElement?.parentElement : null; }
        setAttribute(k, v) { this[k] = v; }
        focus() { document.activeElement = this; }
        scrollIntoView() {}
    }
    const nodes = el => el.children.filter(c => typeof c === 'object').flatMap(c => [c, ...nodes(c)]);
    const elements = new Map();
    const $ = id => { if (!elements.has(id)) elements.set(id, new Element('div')); return elements.get(id); };
    const h = (tag, attrs, ...children) => new Element(tag, attrs, children);
    const state = { settings: { disabledSources: [], notInAll: [], ...settings }, sources: [{ name: 'pexels', label: 'Pexels', needsKey: true, keySetting: 'pexelsKey', keyUrl: 'https://www.pexels.com/api/' }, { name: 'nasa', label: 'NASA' }], site: 'all' };
    const document = { activeElement: null };
    const calls = [], api = { saveSettings: async patch => { calls.push(['save', patch]); return { ...state.settings, ...patch }; }, testKey: async () => { calls.push(['test']); return { ok: true }; }, aiTest: async () => { calls.push(['aiTest']); return { models: [{ id: 'listed-model' }] }; } };
    let queue = Promise.resolve();
    const saveSettings = patch => { const write = queue.then(() => api.saveSettings(typeof patch === 'function' ? patch() : patch)); queue = write.catch(() => {}); return write; };
    const noop = () => {}, autoChecks = [];
    const context = vm.createContext({ $, h, state, document, api, Welcome, URL, localStorage, setTimeout: () => 0, clearTimeout: noop, queueMicrotask: fn => autoChecks.push(fn),
        SITE_WHAT: {}, SITE_LABEL: {}, status: (el, ok, text) => { el.textContent = text; }, icon: () => '', toast: noop, saveSettings, flashSaved: noop,
        siteOn: name => !state.settings.disabledSources.includes(name), buildTabs: noop, syncControls: noop, runSearch: noop, showSettingsPage: noop,
        paintKeyReminder: noop, fieldBaseline: new WeakMap(), ui: {}, applying: Promise.resolve(), StockAiPick: { rank: (id, models) => models || [] } });
    const aiStart = source.indexOf('    const AI_KEYS =');
    vm.runInContext(source.slice(aiStart, source.indexOf('    // What the chosen', aiStart)), context);
    const start = source.indexOf('    // ---------- sites and keys ----------');
    vm.runInContext(source.slice(start, source.indexOf('    // Remote checks require', start)), context);
    const checks = source.indexOf('    // Remote checks require');
    vm.runInContext(source.slice(checks, source.indexOf('    // A reminder above', checks)), context);
    const aiSave = source.indexOf('    async function saveAiField(');
    vm.runInContext(source.slice(aiSave, source.indexOf("    $('#aiPause').addEventListener", aiSave)), context);
    const controller = vm.runInContext('({ paintSites, paintKeys, flushCredentials, buildAiCards, aiCards, credentialRows })', context);
    return { $, state, api, controller, nodes, document, calls, autoChecks };
}

test('configured off site keeps stable identity, usable On and retained disabled In All', () => {
    const f = fixture({ pexelsKey: 'dummy-a', disabledSources: ['pexels'], notInAll: ['pexels'] });
    f.controller.paintSites();
    const before = f.$('#siteToggles').children;
    const row = before.find(n => n.dataset.site === 'pexels');
    assert.equal(row.className, 'provider site-off');
    assert.equal(f.nodes(row).find(n => n.dataset.on === 'pexels').disabled, false);
    const membership = f.nodes(row).find(n => n.dataset.all === 'pexels');
    assert.equal(membership.disabled, true);
    assert.equal(membership.checked, false);
    f.state.settings.disabledSources = [];
    f.controller.paintSites();
    assert.equal(f.$('#siteToggles').children.find(n => n.dataset.site === 'pexels'), row);
    assert.equal(membership.disabled, false);
    assert.equal(membership.checked, false);
});

test('failed save keeps secret draft, blocks Test and retries without exposing the secret', async () => {
    const f = fixture({ pexelsKey: 'dummy-a' }); f.controller.paintKeys();
    const c = f.controller.credentialRows.get('pexels');
    let tests = 0; f.api.testKey = async () => { tests++; return { ok: true }; };
    f.api.saveSettings = async () => { throw Error('failure containing dummy-b'); };
    c.input.value = 'dummy-b'; await c.input.emit('input');
    await c.test.emit('click');
    assert.equal(tests, 0);
    assert.equal(f.state.settings.pexelsKey, 'dummy-a');
    assert.equal(c.input.value, 'dummy-b');
    assert.equal(c.retry.hidden, false);
    assert.equal(c.out.textContent, 'Save failed');
    assert.ok(!c.error.textContent.includes('dummy-b'));
    f.api.saveSettings = async patch => ({ ...f.state.settings, ...patch });
    await c.retry.emit('click');
    assert.equal(f.state.settings.pexelsKey, 'dummy-b');
    assert.equal(c.out.textContent, '');
});

test('late tests cannot verify edited or cleared keys and configured disabled tests never enable', async () => {
    for (const replacement of ['dummy-b', '']) {
        const f = fixture({ pexelsKey: 'dummy-a' }); f.controller.paintKeys();
        const c = f.controller.credentialRows.get('pexels'), response = defer(), started = defer();
        f.api.testKey = async () => { started.resolve(); return response.promise; };
        const checking = c.test.emit('click'); await started.promise;
        assert.equal(c.out.textContent, 'Checking');
        c.input.value = replacement; await c.input.emit('input');
        response.resolve({ ok: true }); await checking;
        assert.equal(c.out.textContent, replacement ? '' : 'Needs a key'); // cleared: the row says there is no key, never Connected
    }
    const f = fixture({ pexelsKey: 'dummy-a', disabledSources: ['pexels'] }); f.controller.paintKeys();
    await f.controller.credentialRows.get('pexels').test.emit('click');
    assert.deepEqual(f.state.settings.disabledSources, ['pexels']);
});

test('later explicit Off wins over first-key test and failures retain honest categories', async () => {
    const f = fixture({ disabledSources: ['pexels'] }); f.controller.paintKeys(); f.controller.paintSites();
    const c = f.controller.credentialRows.get('pexels'); c.input.value = 'dummy-a'; await c.input.emit('input');
    await f.controller.flushCredentials();
    const response = defer(), started = defer();
    f.api.testKey = async () => { started.resolve(); return response.promise; };
    const checking = c.test.emit('click'); await started.promise;
    const on = f.nodes(f.$('#siteToggles')).find(n => n.dataset.on === 'pexels');
    on.checked = false; await on.emit('change');
    response.resolve({ ok: true }); await checking;
    assert.deepEqual(f.state.settings.disabledSources, ['pexels']);
    for (const [result, text] of [[{ ok: false, status: 401 }, 'Key rejected'], [{ ok: false, status: 503 }, 'Service unavailable'], [{ ok: false, message: '401 guessed text' }, 'Connection failed']]) {
        f.api.testKey = async () => result;
        await c.test.emit('click'); assert.equal(c.out.textContent, text);
    }
});

test('serialized saves finish with newer typing and merge six AI maps against fresh state', async () => {
    const f = fixture({ pexelsKey: 'dummy-a', aiKeys: { anthropic: 'keep-anthropic', extra: 'keep-unknown' } });
    f.controller.paintKeys(); f.controller.buildAiCards();
    const c = f.controller.credentialRows.get('pexels'), response = defer(), started = defer();
    let writes = 0;
    f.api.saveSettings = async patch => { writes++; if (writes === 1) { started.resolve(); await response.promise; } return { ...f.state.settings, ...patch }; };
    c.input.value = 'dummy-b'; await c.input.emit('input');
    const saving = f.controller.flushCredentials(); await started.promise;
    c.input.value = 'dummy-c'; await c.input.emit('input');
    f.controller.aiCards.openai.key.value = 'new-openai'; await f.controller.aiCards.openai.key.emit('input');
    f.controller.aiCards.deepseek.key.value = 'new-deepseek'; await f.controller.aiCards.deepseek.key.emit('input');
    response.resolve(); await saving;
    assert.equal(f.state.settings.pexelsKey, 'dummy-c');
    assert.deepEqual({ ...f.state.settings.aiKeys }, { anthropic: 'keep-anthropic', extra: 'keep-unknown', openai: 'new-openai', deepseek: 'new-deepseek' });
    assert.equal(Object.keys(f.controller.aiCards).length, 6);
});

test('late AI discovery cannot overwrite custom model or verify a newer endpoint', async () => {
    for (const field of ['server', 'model']) {
        const f = fixture(); f.controller.buildAiCards();
        const c = f.controller.aiCards.ollama, response = defer(), started = defer();
        f.api.aiTest = async () => { started.resolve(); return response.promise; };
        const checking = c.test.emit('click'); await started.promise;
        c[field].value = field === 'model' ? 'my-custom-model' : 'http://localhost:11435/v1'; await c[field].emit('input');
        response.resolve({ models: [{ id: 'discovered' }] }); await checking;
        assert.notEqual(c.out.textContent, 'Connected');
        assert.equal(f.state.settings.aiModelLists, undefined);
        if (field === 'model') assert.equal(c.model.value, 'my-custom-model');
    }
});

test('endpoint edited during discovery model save is never marked Connected', async () => {
    const f = fixture(); f.controller.buildAiCards();
    const c = f.controller.aiCards.ollama, saving = defer(), started = defer();
    let count = 0;
    f.api.saveSettings = async patch => { if (++count === 1) { started.resolve(); await saving.promise; } return { ...f.state.settings, ...patch }; };
    const checking = c.test.emit('click'); await started.promise;
    c.server.value = 'http://localhost:11435/v1'; await c.server.emit('input');
    saving.resolve(); await checking;
    assert.notEqual(c.out.textContent, 'Connected');
});

test('typing saves without remote test, preserves input and flushes latest credential', async () => {
    const f = fixture({ pexelsKey: 'dummy-a' });
    f.controller.paintKeys();
    const c = f.controller.credentialRows.get('pexels');
    const input = c.input;
    input.value = 'dummy-b'; await input.emit('input');
    f.controller.paintKeys();
    assert.equal(f.controller.credentialRows.get('pexels').input, input);
    assert.equal(input.value, 'dummy-b');
    await f.controller.flushCredentials();
    assert.equal(f.state.settings.pexelsKey, 'dummy-b');
    assert.equal(f.calls.filter(c => c[0] === 'save').length, 1);
    assert.equal(f.calls.filter(c => c[0] === 'test').length, 0);
    assert.equal(c.out.textContent, '');
});

test('full runtime catalog has stable provider rows, all masked key fields and nested API extras without requests', () => {
    const f = fixture(); f.state.sources = sourceInfo();
    f.controller.paintSites(); f.controller.paintKeys(); f.controller.buildAiCards();
    const providers = f.$('#siteToggles').children.filter(n => n.dataset.site);
    assert.deepEqual(new Set(providers.map(n => n.dataset.site)), new Set(f.state.sources.filter(s => s.name !== 'folders').map(s => s.name)));
    assert.equal(f.controller.credentialRows.size, 18);
    for (const c of f.controller.credentialRows.values()) {
        assert.equal(c.input.type, 'password');
        assert.equal(c.row.tagName, 'DETAILS');
        assert.equal(c.row.className, 'credential');
        assert.ok(c.row.children.findIndex(n => n?.attrs?.class === 'tutorial' || n?.className === 'tutorial') > c.row.children.findIndex(n => n?.className === 'key-row'));
    }
    assert.ok(f.nodes(f.controller.credentialRows.get('freesound').row).includes(f.$('#freesoundExtras')));
    assert.ok(f.nodes(f.controller.credentialRows.get('shutterstock').row).includes(f.$('#shutterstockExtras')));
    assert.equal(f.calls.length, 0);
});

test('a checked key keeps its connection status across restarts until the key changes', async () => {
    const data = new Map(), store = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, String(v)) };
    const first = fixture({ pexelsKey: 'dummy-a' }, store); first.controller.paintKeys();
    await first.controller.credentialRows.get('pexels').test.emit('click');
    assert.equal(first.controller.credentialRows.get('pexels').out.textContent, 'Connected');
    assert.ok(![...data.values()].join('').includes('dummy-a'));
    const again = fixture({ pexelsKey: 'dummy-a' }, store); again.controller.paintKeys();
    assert.equal(again.controller.credentialRows.get('pexels').out.textContent, 'Connected');
    const changed = fixture({ pexelsKey: 'dummy-b' }, store); changed.controller.paintKeys();
    assert.equal(changed.controller.credentialRows.get('pexels').out.textContent, '');
});

test('a saved key nobody has checked is tested once on paint, without any typing', async () => {
    const f = fixture({ pexelsKey: 'dummy-a' });
    f.controller.paintKeys(); f.controller.paintKeys();
    assert.equal(f.autoChecks.length, 1);
    await f.autoChecks[0]();
    await new Promise(r => setImmediate(r));
    assert.equal(f.calls.filter(c => c[0] === 'test').length, 1);
    assert.equal(f.controller.credentialRows.get('pexels').out.textContent, 'Connected');
});
