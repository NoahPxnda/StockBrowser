const test = require('node:test');
const assert = require('node:assert/strict');
const D = require('../plugin/core/searchdefaults');
const fs = require('fs');
const { Settings } = require('../plugin/core/settings');
const { tempSettings } = require('./helpers');
const { buildSetup, readSetup } = require('../plugin/core/setupfile');
const { Searcher, SOURCES, sourceInfo } = require('../plugin/core/search');
const path = require('path');
const vm = require('vm');
const { applyFilters } = require('../plugin/core/filters');

test('layered defaults preserve explicit false/zero and independent parents', () => {
    const defaults = { version: 1, common: { hideAi: true, maxLength: 120 }, media: { gif: { hideAi: false } },
        sites: { pixabay: { sort: 'latest' } }, siteMedia: { pixabay: { gif: { sort: 'popular' } } } };
    assert.equal(D.resolve(defaults, 'gif', 'pixabay').hideAi, false);
    assert.equal(D.resolve(defaults, 'gif', 'pixabay').sort, 'popular');
    assert.equal(D.resolve(defaults, 'gif', 'pixabay', { hideAi: false, maxLength: 0 }).maxLength, 0);
    assert.equal(D.resolve(D.reset(defaults, { kind: 'gif', source: 'pixabay' }), 'gif', 'pixabay').sort, 'latest');
    assert.equal(D.resolve(D.reset(defaults, { kind: 'gif' }), 'gif', 'pixabay').hideAi, true);
    assert.equal(D.resolve(D.reset(defaults, { source: 'pixabay' }), 'video', 'pixabay').sort, 'popular');
});

test('IPC rejects malformed defaults before changing persisted settings or refreshing work', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    const start = source.indexOf("ipcMain.handle('stock:saveSettings'");
    const code = source.slice(start, source.indexOf('\n    }));', start) + '\n    }));'.length);
    const settings = tempSettings();
    const before = fs.readFileSync(settings.file, 'utf8');
    let handler, refreshed = 0;
    vm.runInNewContext(code, { require: name => { assert.equal(name, './core/searchdefaults'); return D; },
        settings, sourceInfo, safeFolderPatch: require('../plugin/core/folderpatch').safeFolderPatch, ipcMain: { handle: (_name, fn) => { handler = fn; } }, wrap: fn => fn,
        resetting: false, KEY_SETTING: {}, affectsOrganization: require('../plugin/core/settingsgate').affectsOrganization, afterSettingsChange() { refreshed++; }, librarySetup: { settingsChanged() {} }, organizationDiscovery: { refresh: async () => {} }, devlog: { info() {} } });
    assert.throws(() => handler({ searchDefaults: { version: 2 } }), /Invalid search defaults/);
    assert.equal(fs.readFileSync(settings.file, 'utf8'), before);
    assert.equal(refreshed, 0);
    handler({ searchDefaults: D.seed({ hideAi: false }) });
    assert.equal(new Settings(settings.file).get('searchDefaults').common.hideAi, false);
});

test('capabilities describe real metadata filtering and keep audio-only rights and texture quality restrictions', () => {
    const candidates = [
        { key: 'ai', kind: 'video', title: 'AI generated', duration: 5, width: 1920, height: 1080 },
        { key: 'nc', kind: 'video', title: 'Real', nc: true, duration: 5, width: 1920, height: 1080 },
        { key: 'long', kind: 'video', title: 'Real', duration: 100, width: 1920, height: 1080 },
        { key: 'small', kind: 'video', title: 'Real', duration: 5, width: 640, height: 360 },
        { key: 'keep', kind: 'video', title: 'Real', duration: 5, width: 1920, height: 1080 },
    ];
    for (const source of sourceInfo().filter(s => s.name !== 'folders')) {
        const support = D.capabilities(source.name, 'video');
        assert.equal(support.hideAi, 'metadata');
        assert.deepEqual(applyFilters(candidates, { hideAi: true, commercialOnly: true, maxLength: 10, minQuality: '1080p' }).map(a => a.key), ['keep']);
    }
    assert.equal(D.capabilities('flickr', 'image').cc0Only, true);
    assert.equal(D.capabilities('openverse', 'image').cc0Only, true);
    assert.equal(D.request({ cc0Only: true }, 'video').cc0Only, true);
    assert.equal(D.capabilities('freesound', 'audio').cc0Only, true);
    assert.equal(D.capabilities('youtube', 'audio').cc0Only, false);
    assert.equal(D.capabilities('openverse', 'image').sort, false);
    assert.equal(D.capabilities('polyhaven', 'texture').minQuality, false);
    assert.equal(D.request(D.resolve(D.seed({ minQuality: '4k', cc0Only: true }), 'texture'), 'texture').filters.minQuality, '');
});

test('every advertised latest-sort provider sends its implemented native value or sorts the local catalog', async () => {
    const native = {
        coverr: ['sort', 'date'], ambientcg: ['sort', 'Latest'], archive: ['sort[]', 'publicdate desc'],
        ccmixter: ['sort', 'date'], flickr: ['sort', 'date-posted-desc'], freesound: ['sort', 'created_desc'],
        jamendo: ['order', 'releasedate_desc'], magnific: ['order_by', '-created_at'], pixabay: ['order', 'latest'],
        shutterstock: ['sort', 'newest'], unsplash: ['order_by', 'latest'], youtube: ['order', 'date'],
    };
    for (const [name, [field, expected]] of Object.entries(native)) {
        assert.equal(D.capabilities(name, SOURCES[name].KINDS[0]).sort, true);
        const requests = [];
        const body = name === 'ccmixter' ? [] : { results: [], items: [], hits: [], data: [], photos: { photo: [] }, response: { docs: [] } };
        await SOURCES[name].search({ query: 'fixture', kind: SOURCES[name].KINDS[0], sort: 'latest', page: 1, perPage: 10 },
            { key: 'fixture', fetchFn: async url => { requests.push(new URL(url)); return { ok: true, status: 200, json: async () => body }; }, settings: { get: () => false } });
        assert.equal(requests[0].searchParams.get(field), expected, name);
    }
    const polyhaven = SOURCES.polyhaven;
    polyhaven._reset();
    try {
        const result = await polyhaven.search({ query: '', sort: 'latest', page: 1, perPage: 10 },
            { fetchFn: async () => ({ ok: true, status: 200, json: async () => ({ older: { date_published: 1, download_count: 99 }, newer: { date_published: 2, download_count: 0 } }) }) });
        assert.deepEqual(result.items.map(a => a.id), ['newer', 'older']);
    } finally { polyhaven._reset(); }
});

test('advertised native rights send existing provider license filters with distinct commercial/no-credit meanings', async () => {
    for (const name of ['archive', 'freesound', 'openverse', 'jamendo', 'youtube', 'flickr']) {
        const requests = [];
        const fetchFn = async url => { requests.push(new URL(url)); return { ok: true, status: 200, json: async () => ({ results: [], items: [], photos: { photo: [] }, response: { docs: [] } }) }; };
        await SOURCES[name].search({ query: 'fixture-rights', kind: name === 'flickr' ? 'image' : 'audio', page: 1, perPage: 10, commercialOnly: true }, { key: 'fixture', fetchFn });
        const p = requests[0].searchParams;
        if (name === 'archive') assert.match(p.get('q'), /-licenseurl/);
        if (name === 'freesound') assert.match(p.get('filter'), /-license/);
        if (name === 'openverse') assert.equal(p.get('license_type'), 'commercial');
        if (name === 'jamendo') assert.equal(p.get('ccnc'), 'false');
        if (name === 'youtube') assert.equal(p.get('videoLicense'), 'creativeCommon');
        if (name === 'flickr') assert.equal(p.get('license'), '4,5,6,7,8,9,10');
        if (D.capabilities(name, 'audio').cc0Only) {
            requests.length = 0;
            await SOURCES[name].search({ query: 'fixture-no-credit', kind: 'audio', page: 1, perPage: 10, cc0Only: true }, { key: 'fixture', fetchFn });
            const cc = requests[0].searchParams;
            if (name === 'archive') assert.match(cc.get('q'), /publicdomain/);
            if (name === 'freesound') assert.match(cc.get('filter'), /Creative Commons 0/);
            if (name === 'openverse') assert.equal(cc.get('license'), 'cc0,pdm');
            if (name === 'flickr') assert.equal(cc.get('license'), '7,8,9,10');
        }
    }
});

test('first edit seeds recognized saved filters once; open/reload and unrelated writes preserve unknown entries', () => {
    const settings = tempSettings({ filters: { hideAi: false, maxLength: 0, exclude: '', tag: 'keep', project: 'project-a', libShow: 'shows', runtimeExtra: 7 } });
    assert.equal(settings.get('searchDefaults'), null);
    const before = fs.readFileSync(settings.file, 'utf8');
    assert.equal(new Settings(settings.file).get('searchDefaults'), null);
    assert.equal(fs.readFileSync(settings.file, 'utf8'), before);
    const edited = D.edit(null, settings.get('filters'), { kind: 'gif' }, { hideAi: false });
    assert.equal(edited.common.hideAi, false);
    assert.equal(edited.common.maxLength, 0);
    assert.equal(edited.common.exclude, '');
    assert.equal('tag' in edited.common, false);
    assert.equal('project' in edited.common, false);
    assert.equal('runtimeExtra' in edited.common, false);
    edited.media.futureMedia = { futureField: true };
    edited.common.futureField = 42;
    settings.update({ searchDefaults: edited });
    settings.update({ hideHelp: true });
    assert.deepEqual(new Settings(settings.file).get('searchDefaults'), edited);
    assert.deepEqual(readSetup(JSON.stringify(buildSetup(settings.all()))).searchDefaults, edited);
    const next = D.edit(edited, { hideAi: true }, { kind: 'gif' }, { sort: 'latest' });
    assert.equal(next.common.hideAi, false);
    assert.deepEqual(next.media.futureMedia, edited.media.futureMedia);
    D.validate(next, sourceInfo(), edited);
    const reset = D.reset(next);
    assert.deepEqual(reset.common, D.DEFAULT_FILTERS);
    assert.deepEqual(reset.media, next.media);
});

test('validation bounds new fields, source IDs, enum values and payload sizes', () => {
    const valid = D.seed({ hideAi: false, maxLength: 0 });
    assert.deepEqual(D.validate(valid, sourceInfo()), valid);
    for (const [field, value] of [['hideAi', 'false'], ['sort', 'random'], ['maxLength', -1], ['minQuality', '8k'], ['project', 'all'], ['exclude', 'a'.repeat(2001)]]) {
        const next = structuredClone(valid); next.common[field] = value;
        assert.throws(() => D.validate(next, sourceInfo()), /Invalid search defaults/);
    }
    assert.throws(() => D.validate({ ...valid, sites: { unknown: {} } }, sourceInfo()), /Invalid search defaults/);
    assert.throws(() => D.validate({ ...valid, media: { illustration: {} } }, sourceInfo()), /Invalid search defaults/);
    assert.throws(() => D.validate({ ...valid, common: [] }, sourceInfo()), /Invalid search defaults/);
    assert.throws(() => D.validate({ ...valid, future: 'a'.repeat(65536) }, sourceInfo()), /Invalid search defaults/);
});

test('core aggregate and renderer-shaped source calls use the same per-source requests and post-filters', async () => {
    const original = { pexels: SOURCES.pexels.search, pixabay: SOURCES.pixabay.search };
    const calls = [];
    for (const name of Object.keys(original)) SOURCES[name].search = async params => {
        calls.push([name, params]);
        return { items: [
            { key: `${name}:ai`, source: name, kind: 'video', title: 'AI generated', duration: 50 },
            { key: `${name}:real`, source: name, kind: 'video', title: 'Real', duration: 5 },
        ], hasMore: true };
    };
    try {
        const settings = tempSettings({ pexelsKey: 'fixture', pixabayKey: 'fixture', disabledSources: Object.keys(SOURCES).filter(n => !Object.hasOwn(original, n)) });
        const searcher = new Searcher(settings);
        const defaults = D.edit(D.edit(D.seed({ hideAi: true }), {}, { kind: 'video', source: 'pixabay' }, { hideAi: false, maxLength: 10 }), {}, { source: 'pexels' }, { sort: 'latest' });
        const context = { defaults, explicit: {} };
        const result = await searcher.search({ site: 'all', kind: 'video', query: 'fixture', defaultsContext: context });
        assert.deepEqual(result.items.map(a => a.key).sort(), ['pexels:real', 'pixabay:real']);
        assert.equal(calls.find(([n]) => n === 'pexels')[1].sort, 'latest');
        const single = await searcher.search({ site: 'pixabay', kind: 'video', query: 'fixture', ...D.request(D.resolve(defaults, 'video', 'pixabay'), 'video') });
        assert.deepEqual(single.items.map(a => a.key), ['pixabay:real']);
        const manual = await searcher.search({ site: 'all', kind: 'video', query: 'fixture', defaultsContext: { defaults, explicit: { hideAi: false, maxLength: 0 } } });
        assert.equal(manual.items.length, 4);
        assert.equal(calls.length, 4, 'different effective params have distinct cache identities; equivalent source call reuses cache');
    } finally { for (const [name, search] of Object.entries(original)) SOURCES[name].search = search; }
});

test('delayed defaults-context searches retain captured filters and cancelled responses never cache', async () => {
    const original = SOURCES.pixabay.search;
    let finish;
    SOURCES.pixabay.search = () => new Promise(resolve => { finish = resolve; });
    try {
        const searcher = new Searcher(tempSettings({ pixabayKey: 'fixture' }));
        const defaults = D.seed({ hideAi: true });
        const context = { defaults, explicit: {} };
        const pending = searcher.search({ site: 'pixabay', kind: 'video', query: 'slow', defaultsContext: context });
        context.defaults.common.hideAi = false;
        context.explicit.hideAi = false;
        finish({ items: [{ key: 'ai', source: 'pixabay', kind: 'video', title: 'AI generated' }], hasMore: false });
        assert.deepEqual((await pending).items, []);
        const controller = new AbortController();
        const cancelled = searcher.search({ site: 'pixabay', kind: 'video', query: 'cancel', defaultsContext: context, signal: controller.signal });
        controller.abort();
        finish({ items: [{ key: 'cancelled', source: 'pixabay', kind: 'video' }], hasMore: false });
        assert.equal((await cancelled).cancelled, true);
        assert.equal(searcher.cache.size, 1, 'only the completed first request is cached');
    } finally { SOURCES.pixabay.search = original; }
});
