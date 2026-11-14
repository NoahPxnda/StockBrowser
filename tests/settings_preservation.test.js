const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Settings, DEFAULTS } = require('../plugin/core/settings');
const { tempDir } = require('./helpers');

// Small renderer fixture: real StockSettings, real JSON persistence, no host or credentials.
function renderer(settings, { rejectSave = false } = {}) {
    class Element {
        constructor(tag = 'div', attrs = {}) { Object.assign(this, { tagName: tag.toUpperCase(), value: '', dataset: {}, children: [], listeners: {}, classList: { toggle() {}, add() {}, remove() {} }, style: { setProperty() {}, removeProperty() {} } }, attrs); }
        set value(v) { this._value = String(v); }
        get value() { return this._value || ''; }
        addEventListener(name, callback) { (this.listeners[name] ||= []).push(callback); }
        async fire(name, target = this) { for (const callback of this.listeners[name] || []) await callback({ target, preventDefault() {}, stopPropagation() {} }); }
        append(...children) { this.children.push(...children); }
        replaceChildren(...children) { this.children = children; }
        setAttribute(name, value) { this[name] = value; }
        querySelectorAll() { return []; }
        querySelector() { return null; }
        closest() { return null; }
        showModal() { this.open = true; }
        close() { this.open = false; return this.fire('close'); }
        focus() {}
        contains() { return false; }
    }
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8').split('<dialog id="settings"')[1].split('</dialog>')[0];
    const elements = [...html.matchAll(/<(input|select)\b([^>]*\bname="([^"]+)"[^>]*)>/g)].map(([, tag, attrs, name]) => new Element(tag, { name, type: attrs.match(/type="([^"]+)"/)?.[1] || (tag === 'select' ? 'select-one' : 'text') }));
    for (const el of elements) elements[el.name] = el;
    const nodes = new Map();
    const $ = selector => { if (!nodes.has(selector)) nodes.set(selector, new Element()); return nodes.get(selector); };
    const form = $('#settingsForm'); form.elements = elements;
    const choices = [...html.matchAll(/data-choices="([^"]+)"/g)].map(([, name]) => new Element('div', { dataset: { choices: name } }));
    form.querySelectorAll = selector => selector === '[data-choices]' ? choices : selector === '[name^="sa."]' ? elements.filter(e => e.name.startsWith('sa.')) : [];
    form.querySelector = () => new Element('option');
    const state = { settings: settings.all(), sources: [], resolve: {}, items: [] };
    let saves = 0;
    const api = {
        saveSettings: async patch => { saves++; if (rejectSave) throw Error('Fixture save rejected'); settings.update(patch); return settings.all(); },
        diagnosticsStatus: async () => ({}), knownDownloads: async () => ({}), toolStatus: async () => ({ ffmpeg: { ok: true }, ytdlp: { ok: true } }),
    };
    const noop = () => {};
    const context = vm.createContext({ window: { StockAppearance: require('../plugin/core/appearance') }, document: { documentElement: new Element(), querySelectorAll: () => [], querySelector: () => null, getElementById: id => $('#' + id) },
        localStorage: { getItem: () => null, setItem() {} }, setTimeout: () => 0, clearTimeout: noop, console,
        MutationObserver: class { observe() {} }, Shortcuts: { ACTIONS: [], FIXED: [] }, StockAiPick: { rank: () => [] }, AiTagger: { settingsChanged: noop },
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../plugin/js/settings.js'), 'utf8'), context);
    const ctx = new Proxy({ api, $, ui: { aiInfo: {} }, state, h: (tag, attrs, ...children) => { const el = new Element(tag, attrs); el.children = children; return el; }, devOn: () => true, RESERVED_KEYS: new Set() }, { get: (o, key) => key in o ? o[key] : noop });
    const controller = context.window.StockSettings(ctx);
    return { controller, form, nodes, elements, state, get saves() { return saves; }, retry: () => { rejectSave = false; } };
}

test('144: opening and unrelated edits preserve every persisted value', async () => {
    const file = path.join(tempDir(), 'settings.json');
    const settings = new Settings(file);
    const providers = ['anthropic', 'openai', 'gemini', 'deepseek', 'ollama', 'lmstudio', 'future'];
    settings.update({ accent: '#123456', playheadColor: '#654321', devMode: null, aiTagFolders: false, hoverKey: 'q',
        aiKeys: Object.fromEntries(providers.map(p => [p, 'fixture-' + p])), aiModels: Object.fromEntries(providers.map(p => [p, 'custom-model'])),
        aiServers: { ollama: 'http://fixture.invalid/v1', future: 'http://future.invalid' }, projectBins: { fixture: { bins: { video: 'Shared/Clips' }, current: false } },
        disabledSources: ['future'], notInAll: ['future'], soundAdvanced: { ...DEFAULTS.soundAdvanced, future: 3 } });
    const before = JSON.parse(JSON.stringify(settings.all()));
    const r = renderer(settings); r.controller.openSettings();
    await r.nodes.get('#settings').close();
    assert.equal(r.saves, 0, 'open/close is read-only');
    r.controller.openSettings();
    r.elements.hoverPreviews.checked = !before.hoverPreviews;
    await r.form.fire('change', r.elements.hoverPreviews);
    await r.nodes.get('#settings').close();
    const after = new Settings(file).all();
    const changed = Object.keys(after).filter(k => JSON.stringify(after[k]) !== JSON.stringify(before[k]));
    assert.deepEqual(changed, ['hoverPreviews'], 'only explicit key paths change');
});

test('144: a rejected close keeps the draft available for retry', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    const r = renderer(settings, { rejectSave: true }); r.controller.openSettings();
    r.elements.hoverPreviews.checked = false;
    await r.nodes.get('#settings').close();
    assert.equal(r.nodes.get('#settings').open, true, 'failed close reopens the draft');
    assert.equal(r.elements.hoverPreviews.checked, false);
    r.retry(); await r.nodes.get('#settings').close();
    assert.equal(new Settings(settings.file).get('hoverPreviews'), false);
});

test('144: untouched form fields cannot overwrite a newer nested credential or developer choice', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    settings.update({ aiKeys: { openai: 'fixture-before', future: 'keep' }, devMode: null, aiTagFolders: false });
    const r = renderer(settings); r.controller.openSettings();
    settings.update({ aiKeys: { openai: 'fixture-after', future: 'keep' }, devMode: false });
    r.state.settings = settings.all();
    r.elements.hideHelp.checked = false;
    await r.form.fire('change', r.elements.hideHelp);
    await r.nodes.get('#settings').close();
    assert.equal(settings.get('hideHelp'), true, 'Show help buttons is the inverse of hideHelp');
    assert.equal(settings.get('devMode'), false);
    assert.deepEqual(Object.keys(settings.get('aiKeys')), ['openai', 'future']);
    assert.equal(settings.get('aiKeys').openai === 'fixture-after', true, 'newer nested key survives');
    assert.equal(settings.get('aiTagFolders'), false);
});

test('144: appearance reset preserves an unrelated rejected draft', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    settings.update({ accent: '#123456', hoverKey: 'q' });
    const r = renderer(settings); r.controller.openSettings();
    r.elements.hoverKey.value = 'z';
    await r.nodes.get('#appearanceReset').fire('click');
    assert.equal(settings.get('accent'), '');
    assert.equal(settings.get('hoverKey'), 'q');
    assert.equal(r.elements.hoverKey.value, 'z', 'unrelated draft stays available');
    await r.nodes.get('#settings').close();
    assert.equal(settings.get('hoverKey'), 'z');
});
