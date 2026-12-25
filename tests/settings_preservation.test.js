const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Settings, DEFAULTS } = require('../plugin/core/settings');
const { tempDir } = require('./helpers');

// Small renderer fixture: real StockSettings, real JSON persistence, no host or credentials.
function renderer(settings, { rejectSave = false, enableReset = false, rejectPatch = () => false, toolApi = {}, siteUsable = () => true } = {}) {
    class Element {
        constructor(tag = 'div', attrs = {}) { Object.assign(this, { tagName: tag.toUpperCase(), value: '', dataset: {}, children: [], listeners: {}, classList: { toggle() {}, add() {}, remove() {} }, style: { setProperty() {}, removeProperty() {} } }, attrs); }
        set value(v) { this._value = String(v); }
        get value() { return this._value || ''; }
        addEventListener(name, callback) { (this.listeners[name] ||= []).push(callback); }
        async fire(name, target = this) { for (const callback of this.listeners[name] || []) await callback({ target, currentTarget: this, preventDefault() {}, stopPropagation() {} }); }
        append(...children) { this.children.push(...children); }
        replaceChildren(...children) { this.children = children; }
        setAttribute(name, value) { this[name] = value; }
        querySelectorAll() { return []; }
        querySelector(selector) { return selector === '.folder-path' ? new Element() : null; }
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
    let saves = 0, searches = 0;
    const api = {
        saveSettings: async patch => { saves++; if (rejectSave || rejectPatch(patch)) throw Error('Fixture save rejected'); settings.update(patch); return settings.all(); },
        state: async () => ({ indexFolder: '' }), diagnosticsStatus: async () => ({}), knownDownloads: async () => ({}), toolStatus: async () => ({ ffmpeg: { ok: true }, ytdlp: { ok: true } }),
        ...toolApi,
    };
    if (enableReset) {
        const dialog = $('#devResetDlg'), resetForm = new Element('form');
        dialog.querySelector = () => resetForm;
        resetForm.reset = () => {
            const markup = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
            for (const [, id, attrs] of markup.matchAll(/<input id="(devResetKeep\w+)"([^>]*)>/g)) {
                $('#' + id).checked = attrs.includes('checked');
            }
        };
        api.resetToDefaults = async options => settings.resetToDefaults(options);
    }
    const noop = () => {};
    const pages = [...html.matchAll(/<main data-page="([^"]+)"/g)].map(([, page]) => new Element('main', { dataset: { page } }));
    const document = { addEventListener: noop, documentElement: new Element(), body: new Element(), querySelectorAll: selector => selector === '#settings [data-page]' ? pages : [], querySelector: () => null, getElementById: id => $('#' + id) };
    const context = vm.createContext({ window: { StockAppearance: require('../plugin/core/appearance'), StockSearchDefaults: require('../plugin/core/searchdefaults'), addEventListener: noop }, document,
        localStorage: { getItem: () => null, setItem() {} }, setTimeout: () => 0, clearTimeout: noop, console,
        MutationObserver: class { observe() {} }, Shortcuts: require('../plugin/core/shortcuts'), Welcome: require('../plugin/js/welcome'), StockAiPick: { rank: () => [] }, AiTagger: { settingsChanged: noop },
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../plugin/js/settings.js'), 'utf8'), context);
    const h = (tag, attrs = {}, ...children) => {
        const el = new Element(tag, attrs); el.children = children.flat().filter(child => child != null);
        for (const [key, value] of Object.entries(attrs)) if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
        if (tag === 'select') el.value = el.children.find(option => option.selected)?.value || el.children[0]?.value || '';
        return el;
    };
    const ctx = new Proxy({ api, $, ui: { aiInfo: {} }, state, h, siteUsable: name => siteUsable(name, state), devOn: () => true, RESERVED_KEYS: new Set(), runSearch: () => { searches++; } }, { get: (o, key) => key in o ? o[key] : noop });
    const controller = context.window.StockSettings(ctx);
    return { controller, form, nodes, elements, state, document, $, settled: () => new Promise(setImmediate), get saves() { return saves; }, get searches() { return searches; }, retry: () => { rejectSave = false; }, reject: () => { rejectSave = true; } };
}

test('missing download tools can be installed and become ready without reopening Settings', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    const tools = { ffmpeg: false, ytdlp: false };
    let finishFfmpeg;
    let attempts = 0;
    const r = renderer(settings, { toolApi: {
        toolStatus: async () => Object.fromEntries(Object.entries(tools).map(([tool, ok]) => [tool, { ok }])),
        installYtdlp: async () => { tools.ytdlp = true; },
        installFfmpeg: async () => {
            if (++attempts === 1) throw new Error('WinGet could not install ffmpeg.');
            await new Promise(resolve => { finishFfmpeg = () => { tools.ffmpeg = true; resolve(); }; });
        },
    } });
    const ffmpeg = r.$('#ffmpegInstall'), ytdlp = r.$('#ytdlpInstall'), update = r.$('#ytdlpUpdate');
    r.controller.openSettings();
    await r.settled();
    assert.equal(ffmpeg.hidden, false);
    assert.equal(ytdlp.hidden, false);
    assert.equal(update.hidden, true);
    await ffmpeg.fire('click');
    assert.equal(ffmpeg.disabled, false);
    assert.equal(ffmpeg.hidden, false);
    assert.equal(r.$('#ffmpegState').textContent, 'WinGet could not install ffmpeg.');
    const installing = ffmpeg.fire('click');
    assert.equal(ffmpeg.disabled, true);
    assert.equal(r.$('#ffmpegState').textContent, 'Installing ffmpeg…');
    finishFfmpeg();
    await installing;
    assert.equal(ffmpeg.hidden, true);
    assert.equal(r.$('#ffmpegState').textContent, 'ffmpeg found');
    await ytdlp.fire('click');
    assert.equal(ytdlp.hidden, true);
    assert.equal(update.hidden, false);
    assert.equal(r.$('#toolsReady').textContent, 'Both ready');
});

test('developer reset dialog cancels without changes and submits the selected keep options', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    settings.update({ pixabayKey: 'fixture-key', localFolders: ['fixture-folder'], hoverKey: 'q' });
    const r = renderer(settings, { enableReset: true });
    const open = r.nodes.get('#devResetOpen'), dialog = r.nodes.get('#devResetDlg');
    const keys = r.nodes.get('#devResetKeepKeys'), library = r.nodes.get('#devResetKeepLibrary');
    assert.equal(open.hidden, false);
    await open.fire('click');
    assert.equal(dialog.open, true);
    assert.equal(keys.checked, true);
    keys.checked = false;
    await r.nodes.get('#devResetCancel').fire('click');
    assert.equal(dialog.open, false);
    assert.equal(settings.get('hoverKey'), 'q');
    await open.fire('click');
    assert.equal(keys.checked, true);
    assert.equal(library.checked, true);
    assert.equal(r.$('#devResetKeepWebsites').checked, true);
    await dialog.querySelector('form').fire('submit');
    assert.equal(settings.get('pixabayKey'), 'fixture-key');
    assert.deepEqual(settings.get('localFolders'), ['fixture-folder']);
    assert.equal(settings.get('hoverKey'), DEFAULTS.hoverKey);
});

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
    settings.update({ freesoundToken: { access_token: 'fixture-before', future: 'keep' }, devMode: null, tagsOnCards: false });
    const r = renderer(settings); r.controller.openSettings();
    settings.update({ freesoundToken: { access_token: 'fixture-after', future: 'keep' }, devMode: false });
    r.state.settings = settings.all();
    r.elements.hideHelp.checked = false;
    await r.form.fire('change', r.elements.hideHelp);
    await r.nodes.get('#settings').close();
    assert.equal(settings.get('hideHelp'), true, 'Show help buttons is the inverse of hideHelp');
    assert.equal(settings.get('devMode'), false);
    assert.deepEqual(Object.keys(settings.get('freesoundToken')), ['access_token', 'future']);
    assert.equal(settings.get('freesoundToken').access_token === 'fixture-after', true, 'newer nested key survives');
    assert.equal(settings.get('tagsOnCards'), false);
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

function descendant(root, predicate) {
    if (root && predicate(root)) return root;
    for (const child of root?.children || []) { const found = descendant(child, predicate); if (found) return found; }
    return null;
}

test('157: public group editor preserves false and sibling types through selection, edits and reload', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    settings.update({ groupAppearance: { regular: { artwork: 'folder', size: 'compact', details: false }, album: { artwork: 'cover', size: 'comfortable', details: true } },
        coverOverrides: { album: '/fixture/chosen.jpg' }, cardSize: { music: 1 }, musicLayout: 'grid', albumTracks: 'grid' });
    const r = renderer(settings); r.controller.openSettings('appearance');
    const editor = r.nodes.get('#groupAppearanceEditor');
    const details = descendant(editor, el => el['aria-label'] === 'Groups Show details');
    assert.equal(details.checked, false);
    const albums = descendant(editor, el => el.text === 'Albums'); await albums.fire('click');
    assert.equal(r.saves, 0, 'changing group type is UI state only');
    const size = descendant(editor, el => el['aria-label'] === 'Albums Card size'); size.value = 'compact'; await size.fire('change');
    const regular = descendant(editor, el => el.text === 'Groups'); await regular.fire('click');
    assert.equal(descendant(editor, el => el['aria-label'] === 'Groups Show details').checked, false);
    await r.nodes.get('#settings').close();
    const saved = new Settings(settings.file).all();
    assert.deepEqual(saved.groupAppearance.regular, { artwork: 'folder', size: 'compact', details: false });
    assert.deepEqual(saved.groupAppearance.album, { artwork: 'cover', size: 'compact', details: true });
    assert.deepEqual(saved.cardSize, { music: 1 }); assert.deepEqual(saved.coverOverrides, { album: '/fixture/chosen.jpg' });
    assert.equal(saved.musicLayout, 'grid'); assert.equal(saved.albumTracks, 'grid');
});

test('148/157: opening Settings preserves legacy aliases, unknown overrides and sparse group preferences', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    const shortcuts = { palette: 'Ctrl+J', 'player.fwd': 'M', 'player.next': 'Alt+N', future: 'Ctrl+Alt+F' };
    settings.update({ shortcuts, groupAppearance: { regular: { details: false } } });
    const before = JSON.stringify(settings.all());
    const r = renderer(settings); r.controller.openSettings('shortcuts'); await r.nodes.get('#settings').close();
    assert.equal(r.saves, 0); assert.equal(JSON.stringify(new Settings(settings.file).all()), before);
    assert.equal(require('../plugin/core/shortcuts').actionFor({ key: 'm' }, new Settings(settings.file).all()), 'player.fwd');
});

test('145: public Search editor preserves inherited false/zero, exact site resets and current results through restart', async () => {
    const D = require('../plugin/core/searchdefaults');
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    const defaults = D.seed({ hideAi: true, maxLength: 60 });
    defaults.common.futureField = { keep: true };
    defaults.media.futureKind = { keep: 9 };
    defaults.sites.futureSite = { sort: 'future-sort' };
    defaults.sites.giphy = { exclude: 'loop' };
    settings.update({ searchDefaults: defaults, filters: { hideAi: false, maxLength: 90, tag: 'current-tag', project: 'fixture-project', extraRuntime: 7 } });
    const r = renderer(settings);
    r.state.filters = { ...settings.get('filters') };
    r.state.items = [{ key: 'fixture:current', title: 'Current result' }];
    const filters = JSON.stringify(r.state.filters), results = JSON.stringify(r.state.items);
    r.controller.openSettings('search');
    r.state.sources = [{ name: 'giphy', label: 'GIPHY', kinds: ['gif'] }];
    const editor = r.nodes.get('#searchDefaultsEditor');
    const control = id => descendant(editor, el => el.id === id);
    const button = label => descendant(editor, el => el.tagName === 'BUTTON' && el.text === label);
    assert.equal(r.saves, 0, 'opening editor is read-only');
    control('search-default-maxLength').value = '0'; await control('search-default-maxLength').fire('change');
    await button('GIFs').fire('click');
    assert.equal(control('search-default-hideAi').value, '__inherit');
    control('search-default-hideAi').value = 'false'; await control('search-default-hideAi').fire('change');
    assert.equal(settings.get('searchDefaults').media.gif.hideAi, false);
    control('search-site').value = 'giphy'; await control('search-site').fire('change');
    assert.equal(control('search-default-sort').disabled, true, 'unsupported provider sort is visibly disabled');
    control('search-default-hideAi').value = 'true'; await control('search-default-hideAi').fire('change');
    assert.equal(D.resolve(settings.get('searchDefaults'), 'gif', 'giphy').hideAi, true);
    await button('Remove site exception').fire('click');
    assert.equal(Object.hasOwn(settings.get('searchDefaults').siteMedia.giphy, 'gif'), false);
    assert.equal(D.resolve(settings.get('searchDefaults'), 'gif', 'giphy').hideAi, false);
    assert.equal(settings.get('searchDefaults').sites.giphy.exclude, 'loop', 'reset exact scope preserves site parent');
    assert.equal(JSON.stringify(r.state.filters), filters);
    assert.equal(JSON.stringify(r.state.items), results);
    assert.equal(r.searches, 0, 'saving defaults does not search or repaint results');
    await r.nodes.get('#settings').close();
    const saved = new Settings(settings.file);
    assert.equal(saved.get('searchDefaults').common.maxLength, 0);
    assert.equal(saved.get('searchDefaults').media.gif.hideAi, false);
    assert.deepEqual(saved.get('searchDefaults').common.futureField, { keep: true });
    assert.deepEqual(saved.get('searchDefaults').media.futureKind, { keep: 9 });
    assert.deepEqual(saved.get('searchDefaults').sites.futureSite, { sort: 'future-sort' });
    assert.deepEqual(saved.get('filters'), JSON.parse(filters));
    const reopened = renderer(saved); reopened.controller.openSettings('search');
    const fresh = reopened.nodes.get('#searchDefaultsEditor');
    assert.equal(descendant(fresh, el => el.id === 'search-default-maxLength').value, '0');
    await descendant(fresh, el => el.tagName === 'BUTTON' && el.text === 'GIFs').fire('click');
    assert.equal(descendant(fresh, el => el.id === 'search-default-hideAi').value, 'false');
    assert.equal(reopened.saves, 0);
});

test('Search settings save short-form, shape, duration and excluded words for new searches', async () => {
    const D = require('../plugin/core/searchdefaults');
    const { applyFilters } = require('../plugin/core/filters');
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    const r = renderer(settings);
    r.controller.openSettings('search');
    const editor = r.nodes.get('#searchDefaultsEditor');
    const button = (label, field) => descendant(field || editor, el => el.tagName === 'BUTTON' && el.text === label);
    const row = label => descendant(editor, el => el['data-setting'] === label);
    const words = () => descendant(editor, el => el.id === 'search-default-exclude');
    words().value = '  render, cartoon  ';
    await words().fire('change');
    await button('Video').fire('click');
    await button('Hide short-form').fire('click');
    await button('10 s').fire('click');
    await button('Square').fire('click');
    assert.equal(words().value, 'render, cartoon');
    words().value = '';
    await words().fire('change');
    assert.equal(settings.get('searchDefaults').media.video.exclude, '');
    await button('Use Common default', row('Hide results with these words')).fire('click');
    const saved = new Settings(settings.file).get('searchDefaults');
    const video = D.resolve(saved, 'video', 'pixabay');
    assert.equal(video.hideShortForm, true);
    assert.equal(video.maxLength, 10);
    assert.equal(video.orientation, 'square');
    assert.equal(video.exclude, 'render, cartoon');
    const clips = [{ kind: 'video', width: 1080, height: 1920 }, { kind: 'video', width: 1080, height: 1080 }];
    assert.deepEqual(applyFilters(clips, { hideShortForm: video.hideShortForm }), [clips[1]]);
    assert.equal(D.resolve(saved, 'image').hideShortForm, false);
    assert.equal(r.searches, 0);
});

test('Search settings list only usable sites and preserve hidden site defaults', async () => {
    const D = require('../plugin/core/searchdefaults');
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    settings.update({ searchDefaults: D.edit(D.seed(), {}, { source: 'pixabay' }, { maxLength: 30 }) });
    const usable = new Set(['coverr', 'folders']);
    const r = renderer(settings, { siteUsable: name => usable.has(name) });
    r.controller.openSettings('search');
    r.state.sources = [
        { name: 'pixabay', label: 'Pixabay', kinds: ['video'] },
        { name: 'coverr', label: 'Coverr', kinds: ['video'] },
        { name: 'flickr', label: 'Flickr', kinds: ['image'] },
        { name: 'folders', label: 'Folders', kinds: ['video'] },
    ];
    const editor = r.nodes.get('#searchDefaultsEditor');
    const site = name => descendant(editor, el => el['data-site'] === name);
    const common = () => descendant(editor, el => el.tagName === 'BUTTON' && el.text === 'Common').fire('click');
    await common();
    assert.ok(site('coverr'));
    for (const name of ['pixabay', 'flickr', 'folders']) assert.equal(site(name), null);
    assert.equal(descendant(editor, el => el.tagName === 'OPTION' && el.value === 'pixabay'), null);
    usable.add('pixabay');
    await common();
    await site('pixabay').fire('click');
    assert.equal(descendant(editor, el => el.id === 'search-default-maxLength').value, '30');
    usable.delete('pixabay');
    r.state.sources.pop();
    r.controller.openSettings('search');
    assert.ok(site('all').class === 'on');
    assert.equal(settings.get('searchDefaults').sites.pixabay.maxLength, 30);
    assert.equal(r.saves, 0);
});

test('145: all-media site exceptions expose supported fields and update their summary without replacing the editor', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    const r = renderer(settings);
    r.state.sources = [{ name: 'pixabay', label: 'Pixabay', kinds: ['video', 'image'] }];
    r.controller.openSettings('search');
    const host = r.nodes.get('#searchDefaultsEditor');
    const choose = descendant(host, el => el.id === 'search-site');
    choose.value = 'pixabay'; await choose.fire('change');
    assert.equal(descendant(host, el => el.id === 'search-default-maxLength').disabled, false);
    const sort = descendant(host, el => el.id === 'search-default-sort');
    sort.value = '"latest"'; await sort.fire('change');
    assert.equal(descendant(host, el => el.id === 'search-default-sort'), sort, 'focused control stays mounted');
    assert.ok(descendant(host, el => el.tagName === 'SMALL' && el.text === 'Sort results by: Latest'));
    assert.equal(r.searches, 0);
});

test('145: first explicit inherited reset seeds saved filters; returning to inherit removes only the edited field', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    settings.update({ filters: { hideAi: false, maxLength: 0, sort: 'latest', exclude: '', tag: 'keep-current' } });
    const r = renderer(settings); r.controller.openSettings('search');
    const editor = r.nodes.get('#searchDefaultsEditor');
    await descendant(editor, el => el.tagName === 'BUTTON' && el.text === 'GIFs').fire('click');
    assert.equal(settings.get('searchDefaults'), null);
    await descendant(editor, el => el.tagName === 'BUTTON' && el.text === 'Use common defaults').fire('click');
    assert.equal(settings.get('searchDefaults').common.hideAi, false);
    assert.equal(settings.get('searchDefaults').common.maxLength, 0);
    assert.equal(settings.get('searchDefaults').common.sort, 'latest');
    assert.equal(Object.hasOwn(settings.get('searchDefaults').common, 'tag'), false);
    const pick = descendant(editor, el => el.id === 'search-default-hideAi');
    pick.value = 'true'; await pick.fire('change');
    assert.equal(settings.get('searchDefaults').media.gif.hideAi, true);
    pick.value = '__inherit'; await pick.fire('change');
    assert.equal(Object.hasOwn(settings.get('searchDefaults').media.gif, 'hideAi'), false);
    assert.equal(require('../plugin/core/searchdefaults').resolve(settings.get('searchDefaults'), 'gif').hideAi, false);
    assert.equal(r.searches, 0);
});

test('157: failed second group edit restores the latest saved choice', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    const r = renderer(settings); r.controller.openSettings('appearance');
    const size = descendant(r.nodes.get('#groupAppearanceEditor'), el => el['aria-label'] === 'Groups Card size');
    size.value = 'compact'; await size.fire('change');
    assert.equal(settings.get('groupAppearance').regular.size, 'compact');
    r.reject(); size.value = 'comfortable'; await size.fire('change');
    assert.equal(size.value, 'compact', 'rejected edit restores latest persisted choice');
    assert.equal(settings.get('groupAppearance').regular.size, 'compact');
});

test('145: failed search edits restore saved values and media inheritance', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    const r = renderer(settings); r.controller.openSettings('search');
    const host = r.nodes.get('#searchDefaultsEditor');
    const hideAi = descendant(host, el => el['aria-label'] === 'AI-generated results');
    hideAi.value = 'false'; await hideAi.fire('change');
    assert.equal(settings.get('searchDefaults').common.hideAi, false);
    r.reject(); hideAi.value = 'true'; await hideAi.fire('change');
    assert.equal(hideAi.value, 'false', 'rejected common edit restores latest saved value');
    await descendant(host, el => el.text === 'Video').fire('click');
    const inherited = descendant(host, el => el['aria-label'] === 'AI-generated results');
    assert.equal(inherited.value, '__inherit');
    inherited.value = 'true'; await inherited.fire('change');
    assert.equal(inherited.value, '__inherit', 'rejected media override restores inheritance');
    assert.equal(settings.get('searchDefaults').media.video, undefined);
});

test('144: invalid imported playhead colour stays stored without entering preview markup', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    const invalid = '"><img src=x onerror="fixture-marker">';
    settings.update({ playheadColor: invalid });
    const r = renderer(settings); r.controller.openSettings('appearance');
    for (const choice of r.form.querySelectorAll('[data-choices]')) {
        assert.equal(descendant(choice, el => String(el.innerHTML || '').includes('onerror')), null, 'untrusted colour never becomes HTML');
    }
    await r.nodes.get('#settings').close();
    assert.equal(new Settings(settings.file).get('playheadColor'), invalid, 'viewing Settings does not rewrite imported data');
    assert.equal(r.saves, 0);
});

test('chunk 219 settings default, reject bad values and keep older files intact', () => {
    const dir = tempDir();
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ uiScale: 'larger', textureTab: 'bogus', musicCoverTitles: 7 }));
    const s = new Settings(file);
    assert.equal(s.get('uiScale'), 'larger');
    assert.equal(s.get('textureTab'), 'own');
    assert.equal(s.get('illustrationTab'), 'own');
    assert.equal(s.get('musicCoverTitles'), 'always');
    assert.equal(s.get('showAppearancePage'), false);
    s.update({ illustrationTab: 'image', musicCoverTitles: 'hover', showAppearancePage: true });
    assert.equal(s.get('illustrationTab'), 'image');
    assert.equal(s.get('musicCoverTitles'), 'hover');
    assert.equal(s.get('showAppearancePage'), true);
    s.update({ illustrationTab: 'nope' });
    assert.equal(s.get('illustrationTab'), 'own');
    assert.equal(s.get('pageColors'), false);
    s.update({ pageColors: true });
    assert.equal(s.get('pageColors'), true);
    s.update({ pageColors: 'yes' });
    assert.equal(s.get('pageColors'), false);
    assert.equal(s.get('swapClip'), false);
    s.update({ swapClip: true });
    assert.equal(s.get('swapClip'), true);
    s.update({ swapClip: 'yes' });
    assert.equal(s.get('swapClip'), false);
});

test('246: markers count from the values at open time and reset restores them', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    settings.update({ updateChecks: false });
    const r = renderer(settings);
    // One General row stands in for the page so the real counting code has something to count.
    const input = r.elements.updateChecks, row = { classList: { toggle() {} }, querySelector: () => input };
    const badge = { dataset: { tab: 'general' }, querySelector: () => null, append(el) { this.count = el; } };
    r.document.querySelectorAll = selector => selector === '#settings main[data-page="general"] .row' ? [row]
        : selector === '#setTabs button[data-tab]' ? [badge] : [];
    r.document.querySelector = selector => selector === '#settings main[data-page]:not([hidden])' ? { dataset: { page: 'general' } } : null;
    const reset = r.nodes.get('#setResetPage') || r.$('#setResetPage');

    r.controller.openSettings();
    assert.equal(reset.hidden, true, 'a value that differs from the default is not a change');
    input.checked = true; await r.form.fire('change', input); await r.settled();
    assert.equal(reset.hidden, false);
    assert.equal(reset.textContent, 'Reset changes (1)');
    assert.equal(badge.count.textContent, '1');

    await r.$('#settings').close(); r.controller.openSettings();
    assert.equal(reset.hidden, true, 'reopening clears the markers');
    assert.equal(settings.get('updateChecks'), true, 'saved value stays');

    input.checked = false; await r.form.fire('change', input); await r.settled();
    await reset.fire('click');
    assert.equal(r.$('#resetChangesDlg').open, true, 'asks first');
    assert.equal(settings.get('updateChecks'), false);
    await r.$('#resetChangesGo').fire('click'); await r.settled();
    assert.equal(settings.get('updateChecks'), true, 'open-time value is back');
    assert.equal(reset.hidden, true);
});

test('246: skip silence is on by default', () => {
    assert.equal(DEFAULTS.skipSilence, true);
});

test('a rejected ffmpeg path neither blocks other saves nor traps Settings open', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    const r = renderer(settings, { rejectPatch: patch => !!patch.ffmpegPath });
    r.controller.openSettings();
    const tool = r.elements.ffmpegPath;
    tool.value = 'C:/not-ffmpeg.exe';
    await tool.fire('change'); await r.form.fire('change', tool);
    assert.equal(tool.value, '', 'the rejected path goes back to the saved one');
    r.elements.hoverPreviews.checked = false;
    await r.form.fire('change', r.elements.hoverPreviews);
    await r.$('#settings').close();
    assert.equal(r.$('#settings').open, false);
    assert.equal(settings.get('hoverPreviews'), false);
    assert.equal(settings.get('ffmpegPath'), '');
});

test('Space cannot become the preview key: it is Play / pause', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    const r = renderer(settings);
    r.controller.openSettings();
    const key = r.$('#hoverKey'), target = { value: 'p', dispatchEvent() { this.changed = true; } };
    for (const listener of key.listeners.keydown) listener({ key: ' ', target, preventDefault() {}, stopPropagation() {} });
    assert.equal(target.value, 'p');
    assert.equal(target.changed, undefined);
});

test('switching "bins for this project only" off keeps the shared bins', async () => {
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    settings.update({ poolBins: { ...DEFAULTS.poolBins, video: 'Shared/Videos' }, projectBins: { P1: { bins: { video: 'Mine/Videos' }, current: false } } });
    const r = renderer(settings);
    r.state.resolve = { projectId: 'P1', project: 'Fixture' };
    r.controller.openSettings();
    // The bin fields show this project's own bins while they are being edited.
    r.document.querySelectorAll = selector => selector === '#poolBins [data-bin]' ? [{ dataset: { bin: 'video' }, value: 'Mine/Videos' }] : [];
    r.$('#binsProject').checked = false;
    await r.$('#binsProject').fire('change'); await r.settled();
    assert.equal(settings.get('poolBins').video, 'Shared/Videos');
    assert.deepEqual(Object.keys(settings.get('projectBins')), []);
});

test('316: health previews every entry, allows cancel and requires explicit offline forgetting', async () => {
    const calls = [];
    const missing = ['a','b','c','d'].map(key => ({ key, title: key, file: key + '.mp4' }));
    const r = renderer(new Settings(path.join(tempDir(), 'settings.json')), { toolApi: {
        healthScan: async () => ({ missing, offline: [{ root: 'gone', keys: ['x'], entries: [{ key: 'x', title: 'X', file: 'offline.mp4' }] }], poolBroken: [] }),
        healthFix: async opts => { calls.push(opts); return { canceled: true }; },
    } });
    const body = r.$('#healthBody');
    const all = el => [el, ...(el.children || []).flatMap(all)];
    const click = label => all(body).find(el => el.tagName === 'BUTTON' && el.children.includes(label)).fire('click');
    await r.$('#healthOpen').fire('click');
    await click('Remove from library');
    assert.equal(calls.length, 0);
    for (const m of missing) assert.ok(all(body).some(v => typeof v === 'string' && v.includes(m.file)));
    await click('Cancel');
    await click('Forget offline entries');
    assert.equal(calls.length, 0);
    assert.ok(all(body).some(v => typeof v === 'string' && v.includes('offline.mp4')));
    await click('Confirm forget');
    assert.deepEqual(Array.from(calls[0].keys), ['x']);
    await r.$('#healthOpen').fire('click');
    await click('Remove from library');
    await click('Confirm removal');
    assert.deepEqual(Array.from(calls[1].keys), ['a','b','c','d']);
});

test('316: duplicate results stay visible but removal requires checked Pool usage', async () => {
    for (const poolChecked of [false, true]) {
        const copies = ['a','b'].map(key => ({ key, title: key, used: [] }));
        const r = renderer(new Settings(path.join(tempDir(), 'settings.json')), { toolApi: {
            dupScan: async () => ({ poolChecked, groups: [{ copies, suggest: { keep: 'a', remove: ['b'] } }] }),
        } });
        await r.$('#dupOpen').fire('click');
        const [message, group] = r.$('#dupBody').children;
        assert.match(message.children[0], /current project/i);
        assert.equal(group.children.at(-1).children[0].disabled, !poolChecked);
    }
});

test('316: reset clears preferences but only clears Websites on explicit opt-out', async () => {
    const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    for (const keepWebsites of [undefined, true, false]) {
        const saved = JSON.stringify({ categories: ['Studio'], links: [{ url: 'https://example.org' }] });
        const localStorage = { 'websites-list-v1': saved, preference: 'old' };
        Object.defineProperty(localStorage, 'removeItem', { value: key => { delete localStorage[key]; } });
        const sender = { mainFrame: {}, session: { clearStorageData: () => Object.keys(localStorage).forEach(key => delete localStorage[key]) },
            executeJavaScript: code => vm.runInNewContext(code, { localStorage }) };
        let reset, restarted = false;
        vm.runInNewContext(main.slice(main.indexOf('let resetting = false'), main.indexOf("ipcMain.handle('stock:saveSettings'")), {
            mainWindow: { webContents: sender }, restarting: false, cancels: new Map(), settings: { resetToDefaults() {} },
            restartApp: () => { restarted = true; }, wrap: fn => (_, ...args) => fn(...args),
            ipcMain: { handle: (_, fn) => { reset = fn; } },
        });
        await reset({ sender, senderFrame: sender.mainFrame }, { keepWebsites, keepLibrary: false, keepKeys: true });
        assert.ok(restarted);
        assert.equal(localStorage.preference, undefined);
        assert.equal(localStorage['websites-list-v1'], keepWebsites === false ? undefined : saved);
    }
});

test('a reset that keeps the library keeps saved searches, not recent ones', () => {
    const file = path.join(tempDir(), 'settings.json');
    const settings = new Settings(file);
    settings.update({ savedSearches: [{ id: 'a', name: 'Rain', q: 'rain', site: 'all', kind: 'video' }], recentSearches: ['rain'] });
    settings.resetToDefaults({ keepKeys: true, keepLibrary: true });
    assert.strictEqual(settings.get('savedSearches').length, 1);
    assert.deepStrictEqual(settings.get('recentSearches'), []);
    settings.resetToDefaults({ keepKeys: true, keepLibrary: false });
    assert.deepStrictEqual(settings.get('savedSearches'), []);
});
