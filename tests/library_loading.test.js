const test = require('node:test');
const { fakeDevlog } = require('./helpers');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { Library } = require('../plugin/core/library');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { tempDir } = require('./helpers');

// Synthetic downloads isolate the request path from scanning and Resolve; no user media or network.
function fixture(t, count) {
    const dir = tempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'sample.mp4');
    fs.writeFileSync(file, 'fixture');
    const settings = require('./helpers').settingsFor(dir);
    const library = new Library(settings);
    const organization = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    const items = {}, assets = [], placements = [];
    for (let i = 0; i < count; i++) {
        const key = `fixture:video:${i}`;
        const asset = { key, source: 'fixture', kind: i % 2 ? 'audio' : 'video', category: i % 2 ? 'music' : undefined, title: `Item ${i}`, tags: '', author: '' };
        items[key] = { asset, files: { original: { file } }, projects: { sample: 'Sample' } };
        assets.push({ key, division: i % 2 ? 'music' : 'video' });
        placements.push({ assetKey: key, groupId: { value: i % 2 ? 'music' : 'video' } });
    }
    fs.mkdirSync(path.dirname(library.indexFile), { recursive: true });
    fs.writeFileSync(library.indexFile, JSON.stringify({ version: 1, items }));
    organization.doc = { revision: 0, state: { assets, placements, groups: [
        { id: 'video', label: { value: 'Videos' }, aliases: { value: ['Moving pictures'] } },
        { id: 'music', label: { value: 'Music' }, aliases: { value: ['Tracks'] } },
    ], sections: [] } };
    library.organization = organization;
    return { library, organization, settings };
}

test('Library listing keeps organization lookup work linear at 1k and 10k items', t => {
    const scans = [];
    for (const count of [1000, 10000]) {
        const { library, organization } = fixture(t, count);
        let visits = 0;
        let presentFilesMs = 0;
        const presentFiles = library.presentFiles.bind(library);
        library.presentFiles = entry => {
            const start = performance.now();
            try { return presentFiles(entry); } finally { presentFilesMs += performance.now() - start; }
        };
        for (const rows of [organization.doc.state.assets, organization.doc.state.placements, organization.doc.state.groups]) {
            rows.find = predicate => { visits++; return Array.prototype.find.call(rows, predicate); };
        }
        const start = performance.now();
        const all = library.list();
        const cold = performance.now() - start;
        const warmStart = performance.now();
        assert.equal(library.list({ kind: 'video' }).length, count / 2);
        const warm = performance.now() - warmStart;
        const searchStart = performance.now();
        assert.equal(library.list({ query: 'Moving pictures' }).length, count / 2);
        const search = performance.now() - searchStart;
        assert.equal(library.list({ kind: 'music' }).length, count / 2);
        assert.equal(library.list({ kind: 'video', project: 'sample' }).length, count / 2);
        assert.equal(library.list({ project: '-none-' }).length, 0);
        assert.equal(all.length, count);
        assert.equal(all[0].organizationPath, 'Videos');
        t.diagnostic(JSON.stringify({ count, coldMs: Math.round(cold), warmMs: Math.round(warm), searchMs: Math.round(search), presentFilesMs: Math.round(presentFilesMs), visits }));
        scans.push(visits);
    }
    assert.ok(scans.every(n => n <= 6), `per-item linear searches of inventory: ${scans.join(', ')}`);
});

// Warm-up presence: one listing per directory instead of one stat per file (chunk 82).
// Downloads added through the library and index files rewritten elsewhere must remain visible.
test('Warm library listings stop re-statting every file; new downloads and external rewrites stay visible', t => {
    const dir = tempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = name => {
        const p = path.join(dir, 'media', name);
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, 'media');
        return { file: p };
    };
    const entries = {};
    for (let i = 0; i < 60; i++) {
        const key = `fixture:video:${i}`;
        entries[key] = { asset: { key, source: 'fixture', kind: 'video', title: `Item ${i}`, tags: '', author: '' }, files: { original: file(`v${i}.mp4`) } };
    }
    const settings = require('./helpers').settingsFor(dir);
    const library = new Library(settings);
    fs.mkdirSync(path.dirname(library.indexFile), { recursive: true });
    fs.writeFileSync(library.indexFile, JSON.stringify({ version: 1, items: entries }));

    library.list();
    const realStat = fs.statSync;
    let statCalls = 0;
    fs.statSync = (...args) => { statCalls++; return realStat(...args); };
    try {
        assert.equal(library.list().length, 60);
        assert.ok(statCalls < 60, `warm listing still stats per entry: ${statCalls} calls for 60 files`);
    } finally { fs.statSync = realStat; }

    // a download finished: recorded through the library, listed right away
    fs.writeFileSync(path.join(dir, 'media', 'new.mp4'), 'media');
    library.mutate(idx => {
        idx.items['fixture:video:new'] = { asset: { key: 'fixture:video:new', source: 'fixture', kind: 'video', title: 'Newest', tags: '', author: '' }, files: { original: file('new.mp4') } };
    });
    assert.ok(library.list().some(i => i.key === 'fixture:video:new'));

    // an index written by another panel (new mtime) is re-read, not served from cache
    fs.writeFileSync(library.indexFile, JSON.stringify({ version: 1, items: entries }));
    assert.equal(library.list().length, 60);
});

test('Library IPC waits for inventory and the actual current project; unavailable Resolve matches nothing', async t => {
    const { library, settings } = fixture(t, 1000);
    const handlers = new Map();
    let release;
    const project = new Promise(resolve => { release = resolve; });
    let scanDone;
    const inventory = new Promise(resolve => { scanDone = resolve; });
    let projectCalls = 0;
    const stages = [];
    const bridge = { status: () => { projectCalls++; return project; }, poolMap: async () => null };
    const { register } = require('../plugin/core/ipc/library');
    register({ handle: (name, fn) => handlers.set(name, fn) }, { library, organization: { groupItems: items => items }, settings,
        folderSource: { groupList: () => inventory }, bridge,
        applyFilters: items => items, tagNames: () => [], remember() {}, decorate: async items => items,
        wrap: fn => fn, tags: { missingSite: () => [], setSiteMany() {} }, siteTagsFor: () => [], withCategory: asset => asset, devlog: fakeDevlog({ checks: true, time: async (area, name, fn) => {
            const start = performance.now();
            try { return await fn(); } finally { stages.push({ name, ms: Math.round(performance.now() - start) }); }
        } }) });
    let settled = false;
    const pending = handlers.get('stock:library')({ project: 'current', query: 'Item' }).then(result => { settled = true; return result; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false, 'Do not publish an empty Library while the inventory is loading');
    assert.equal(projectCalls, 0);
    scanDone([]);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false, 'This project must await its real identity');
    release({ projectId: 'sample', project: 'Sample' });
    assert.equal((await pending).items.length, 120);
    bridge.status = async () => { throw new Error('Resolve unavailable'); };
    assert.equal((await handlers.get('stock:library')({ project: 'current' })).items.length, 0);
    assert.equal((await handlers.get('stock:library')({ project: 'all' })).items.length, 120);
    assert.deepEqual(stages.slice(0, 5).map(s => s.name), ['entry.inventory', 'entry.project', 'entry.reconcile', 'entry.list', 'entry.decorate']);
    t.diagnostic(JSON.stringify({ stages }));
});

// Chunk 327: a warm listing reuses each entry's resolved path instead of joining it again, and every
// listing still matches a fresh Library (cold caches) after root switches, other writers and file changes.
test('Warm listings reuse resolved paths and match a fresh Library after every change', async t => {
    const { pageOf } = require('../plugin/core/librarypage');
    const { countsOf } = require('../plugin/core/libraryview');
    const dir = tempDir();
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const settings = require('./helpers').settingsFor(path.join(dir, 'a'));
    const write = (root, rel, body = 'media') => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
    const items = {}, overrides = {};
    for (const root of ['a', 'b']) {
        for (let i = 0; i < 300; i++) {
            const rel = path.join('Videos', `src ${i % 7}`, i % 5 ? `v${i}.mp4` : `ciel é ${i}.mp4`);
            if (i % 23) write(path.join(dir, root), rel, i % 41 || root === 'b' ? 'media' : ''); // missing and empty files
            if (i % 2) write(path.join(dir, root), path.join('.thumbs', `t${i}.jpg`));
            const key = `fixture:${i % 4 ? 'video' : 'audio'}:${i}`;
            const files = { '1080p': { file: rel } };
            if (i % 11 === 0) files['720p'] = { file: rel };
            if (i % 13 === 0) files['1080p@10-20'] = { file: rel };
            if (i % 37 === 0) files['4k'] = { file: `Q:\\gone drive\\clip-${i}.mp4` };
            if (i % 17 === 0) overrides[key] = 'sfx';
            items[key] = { asset: { key, source: 'fixture', kind: i % 4 ? 'video' : 'audio', title: `Item ${i}`, tags: '', author: '' },
                files, thumb: path.join('.thumbs', `t${i}.jpg`), used: i % 3 === 0, projects: i % 6 === 0 ? { p1: 'One' } : undefined,
                lastUsedAt: new Date(1700000000000 + ((i * 7) % 300) * 1000).toISOString() };
        }
    }
    const library = new Library(settings);
    fs.mkdirSync(path.dirname(library.indexFile), { recursive: true });
    fs.writeFileSync(library.indexFile, JSON.stringify({ version: 1, items, overrides }));
    let tagged = new Set(['fixture:video:5']);
    const params = () => [{}, { kind: 'video' }, { project: 'p1' }, { tag: 'Sea', tagsOf: k => (tagged.has(k) ? ['Sea'] : []) }, { query: 'item 1' }];
    const same = label => {
        const fresh = new Library(settings);
        for (const p of params()) {
            const warm = library.list(p), cold = fresh.list(p);
            assert.deepEqual(warm, cold, `${label}: ${JSON.stringify(p)}`);
            const pages = [];
            for (let n = 1, more = true; more; n++) { const pg = pageOf(warm, n, 37); pages.push(...pg.items); more = pg.hasMore; }
            assert.deepEqual(pages, cold, `${label}: pages`);
            assert.deepEqual(countsOf(warm), countsOf(cold), `${label}: counts`);
        }
    };
    same('first');
    const realJoin = path.join;
    let joins = 0;
    path.join = (...args) => { joins++; return realJoin(...args); };
    try { library.list(); } finally { path.join = realJoin; }
    assert.ok(joins < 30, `a warm listing joins every path again: ${joins} calls for 300 entries`);

    tagged = new Set(['fixture:video:6']); // tag change
    same('tag change');
    settings.update({ libraryDir: path.join(dir, 'b') }); // root switch: same relative refs, other files
    same('root switch');
    settings.update({ libraryDir: path.join(dir, 'a') });
    same('root back');
    const other = new Library(settings); // a concurrent writer (the other running copy)
    other.mutate(idx => { delete idx.items['fixture:video:1']; idx.items['fixture:video:2'].lastUsedAt = '2030-01-01T00:00:00.000Z'; });
    same('other writer');
    fs.rmSync(path.join(dir, 'a', 'Videos', 'src 3', 'v3.mp4')); // (a file emptied in place keeps its folder date: not re-checked, by design)
    write(path.join(dir, 'a'), path.join('Videos', 'src 2', 'v23.mp4')); // a missing file came back
    await new Promise(r => setTimeout(r, 600)); // past the directory freshness window
    same('files changed');
});

test('stock:library returns what the filters hid with page 1 only', async t => {
    const { library, settings } = fixture(t, 130);
    const handlers = new Map();
    const { register } = require('../plugin/core/ipc/library');
    register({ handle: (name, fn) => handlers.set(name, fn) }, { library, settings, organization: { groupItems: items => items },
        folderSource: { groupList: async () => [] }, bridge: { status: async () => ({}), poolMap: async () => null },
        applyFilters: (items, f) => (f ? items.slice(f.drop) : items), tagNames: () => [], remember() {}, decorate: async items => items,
        wrap: fn => fn, devlog: fakeDevlog() });
    const all = library.list().map(i => i.key);
    const one = await handlers.get('stock:library')({ project: 'all', filters: { drop: 5 } });
    assert.deepEqual(one.hiddenItems.map(i => i.key), all.slice(0, 5));
    assert.equal(one.hidden, 5);
    const two = await handlers.get('stock:library')({ project: 'all', filters: { drop: 5 }, page: 2 });
    assert.deepEqual([two.hiddenItems, two.hidden], [[], 0]);
});
