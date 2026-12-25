const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const D = require('../plugin/core/searchdefaults');
const SF = require('../plugin/core/slashfilters');

function fixture(defaults = null) {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8').replace(/\r\n/g, '\n'); // the anchors below assume LF
    const elements = new Map();
    const $ = selector => {
        if (!elements.has(selector)) elements.set(selector, { value: '', handlers: {}, classList: { toggle() {} }, replaceChildren() {}, setAttribute() {}, addEventListener(event, fn) { const prev = this.handlers[event]; this.handlers[event] = prev ? e => { prev(e); fn(e); } : fn; } });
        return elements.get(selector);
    };
    const state = { site: 'all', kind: 'video', query: '', sources: [], settings: { searchDefaults: defaults },
        filters: { ...D.DEFAULT_FILTERS, hideAi: false, tag: 'keep', project: 'current', libShow: '' } };
    const calls = [];
    const context = { window: { StockSearchDefaults: D, StockSavedSearches: require('../plugin/core/savedsearches') }, editMode: false, StockSlashFilters: SF, document: { activeElement: null }, state, $, paintFilters() {},
        api: { saveSettings: async patch => { calls.push(['save', patch]); } },
        runSearch: reset => { calls.push(['search', reset]); }, savePrefs() {}, syncControls() {}, turnPage: (row, from, to, change) => change(),
        siteKinds: () => ['video', 'gif', 'audio', 'image'], isSound: k => k === 'audio' || k === 'music',
        taggable: () => ['library', 'folders'].includes(state.site), isLink: () => false,
        paintStar() {}, closeSaved() {}, recentList: () => [], storeList() {} };
    vm.createContext(context);
    const run = (start, end) => vm.runInContext(source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start))), context);
    run('    const DEFAULT_FILTERS =', '    // The Tag filter');
    run('    function goSite(', '    function goScope(');
    run('    function siteOn(', '    // Sites that need a key');
    run('    function hasKey(', '    function siteUsable(');
    run('    function siteUsable(', '\n\n');
    run("    $('#kindChips').addEventListener", '    // ---------- saved searches');
    run('    function filtersChanged(', "    $('#filtersBtn').addEventListener");
    run('    function onFilterChange(', "    $('#resultsBar').addEventListener('change'");
    run('    function searchParams(', '    // "All" asks every site');
    run('    function switchTo(', '    function showEmpty(');
    run('    function findSimilar(', '    function openCardMenu(');
    context.Similar = { similarQuery: () => 'similar query' };
    $('#player').hidden = true;
    return { context, state, calls, $, source };
}

test('editing defaults preserves current Video search; future GIF session inherits independent values and explicit edits survive same query/paging', () => {
    const f = fixture(D.seed({ hideAi: true, maxLength: 30 }));
    f.context.beginSearchSession();
    const before = JSON.stringify(f.state.filters);
    f.state.settings.searchDefaults = D.edit(f.state.settings.searchDefaults, {}, { kind: 'gif' }, { hideAi: false });
    assert.equal(JSON.stringify(f.state.filters), before);
    assert.equal(f.calls.length, 0);
    f.$('#kindChips').handlers.click({ target: { closest: () => ({ dataset: { kind: 'gif' }, classList: { remove() {} } }) } });
    assert.equal(f.state.filters.hideAi, false);
    f.state.filters.hideAi = true;
    f.state.filters.maxLength = 0;
    f.context.filtersChanged();
    f.state.settings.searchDefaults = D.edit(f.state.settings.searchDefaults, {}, { kind: 'gif' }, { hideAi: false, sort: 'latest' });
    const first = f.context.searchParams('', 1, 'pixabay');
    const second = f.context.searchParams('', 2, 'pixabay');
    assert.equal(second.filters.hideAi, true);
    assert.equal(second.sort, 'popular', 'saved changes do not replace an active session snapshot');
    assert.deepEqual({ ...first.filters }, { ...second.filters });
    f.$('#searchForm').handlers.submit({ preventDefault() {} });
    assert.equal(f.context.searchParams('', 1).sort, 'popular', 'same-query submit retains session');
    f.$('#q').value = 'changed';
    f.$('#searchForm').handlers.submit({ preventDefault() {} });
    assert.equal(f.state.filters.hideAi, false);
    assert.equal(f.state.filters.sort, 'latest');
    assert.equal(f.state.filters.tag, '', 'the GIF switch dropped the tag');
});

test('All baseline and each provider retain explicit false, zero, cleared text and stable snapshots', () => {
    let defaults = D.seed({ hideAi: true, maxLength: 120, exclude: 'noise' });
    defaults = D.edit(defaults, {}, { source: 'pixabay', kind: 'video' }, { hideAi: false, maxLength: 10, sort: 'latest' });
    const f = fixture(defaults);
    f.context.beginSearchSession();
    assert.equal(f.state.filters.hideAi, true);
    assert.equal(f.state.filters.sort, 'popular');
    assert.equal(f.context.searchParams('', 1, 'pixabay').filters.hideAi, false);
    assert.equal(f.context.searchParams('', 1, 'pixabay').sort, 'latest');
    f.state.filters.hideAi = false;
    f.state.filters.maxLength = 0;
    f.state.filters.exclude = '';
    f.context.filtersChanged();
    const snapshot = f.context.searchParams('', 1, 'pixabay');
    assert.equal(snapshot.filters.maxLength, 0);
    assert.equal(snapshot.filters.exclude, '');
    f.state.filters.hideAi = true;
    f.context.filtersChanged();
    assert.equal(snapshot.filters.hideAi, false, 'already-created provider snapshot cannot mutate');
    assert.equal(f.context.searchParams('', 2, 'pixabay').filters.hideAi, true);
    f.context.goSite('pixabay');
    assert.equal(f.state.filters.hideAi, false, 'site selection starts a new session');
});

test('explicitly selecting the displayed All value also overrides a different provider exception', () => {
    const f = fixture(D.edit(D.seed({ sort: 'popular' }), {}, { source: 'pixabay' }, { sort: 'latest' }));
    f.context.beginSearchSession();
    const input = { dataset: { f: 'sort' }, value: 'popular' };
    f.context.onFilterChange({ target: { closest: () => input } });
    assert.equal(f.context.searchParams('', 1, 'pixabay').sort, 'popular');
});

test('legacy null defaults keep current filters; switching scope resets them; returning online and clearing query start sessions', () => {
    const f = fixture();
    const before = JSON.stringify(f.state.filters);
    f.context.beginSearchSession();
    assert.equal(JSON.stringify(f.state.filters), before);
    assert.equal(f.context.searchParams('', 1).filters.hideAi, false);
    f.state.settings.searchDefaults = D.seed({ hideAi: true });
    f.context.goSite('library');
    assert.equal(f.state.filters.hideAi, true);
    f.context.goSite('all');
    assert.equal(f.state.filters.hideAi, true);
    f.state.filters.hideAi = false;
    f.context.filtersChanged();
    f.state.query = 'old';
    f.$('#q').value = '';
    f.$('#q').handlers.input();
    assert.equal(f.state.filters.hideAi, true);
    assert.equal(f.state.query, '');
});

test('suggested type/site switches and Find Similar start new online sessions', () => {
    const f = fixture(D.edit(D.seed({ hideAi: true }), {}, { kind: 'gif' }, { hideAi: false }));
    f.context.beginSearchSession();
    f.context.switchTo('all', 'gif');
    assert.equal(f.state.filters.hideAi, false);
    f.state.filters.hideAi = true;
    f.context.filtersChanged();
    f.context.findSimilar({});
    assert.equal(f.state.filters.hideAi, false);
});

test('filters and tags are dropped on media, site or scope switch and never saved', () => {
    const f = fixture(D.seed({ hideAi: true }));
    f.context.beginSearchSession(true);
    f.state.filters.tag = 'old tag';
    f.state.filters.exclude = 'cats';
    f.context.filtersChanged('exclude');
    assert.ok(!f.calls.some(([kind, patch]) => kind === 'save' && patch.filters), 'filters are not persisted');
    f.$('#kindChips').handlers.click({ target: { closest: () => ({ dataset: { kind: 'gif' }, classList: { remove() {} } }) } });
    assert.equal(f.state.filters.tag, '');
    assert.equal(f.state.filters.exclude, '');
    assert.equal(f.state.filters.hideAi, true, 'defaults come back');
    f.state.filters.tag = 'again';
    f.context.goSite('library');
    assert.equal(f.state.filters.tag, '');
    f.state.filters.tag = 'again';
    f.context.goSite('all');
    assert.equal(f.state.filters.tag, '');
});

test('a visit to Folders keeps the Library media type; Online sites still clamp it', () => {
    const f = fixture();
    f.context.siteKinds = s => s === 'disk' ? ['video', 'image', 'audio'] : s === 'pixabay' ? ['video', 'image'] : ['video', 'image', 'audio', 'music'];
    f.state.site = 'library'; f.state.kind = 'music';
    f.context.goSite('disk');
    f.context.goSite('library');
    assert.equal(f.state.kind, 'music');
    f.context.goSite('pixabay');
    assert.equal(f.state.kind, 'video');
});

test('"No credit needed" reaches the result filters for Sound and Music only', () => {
    const f = fixture();
    f.state.filters.cc0Only = true;
    for (const [kind, expected] of [['audio', true], ['music', true], ['video', false]]) {
        f.state.kind = kind;
        assert.equal(f.context.searchParams('', 1, 'ccmixter').filters.cc0Only, expected, kind);
    }
});

test('"No credit needed" is not applied where its button is not shown', () => {
    const f = fixture();
    f.state.filters.cc0Only = true;
    f.state.kind = 'audio';
    for (const site of ['library', 'folders', 'disk', 'collections']) {
        const p = f.context.searchParams('', 1, site, { site });
        assert.equal(p.filters.cc0Only, false, site);
        assert.equal(p.cc0Only, false, site);
    }
});
