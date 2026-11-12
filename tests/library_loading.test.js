const test = require('node:test');
const { fakeDevlog } = require('./helpers');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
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
    const settings = { get: key => key === 'libraryDir' ? dir : undefined };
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
    fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify({ version: 1, items }));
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
    fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify({ version: 1, items: entries }));
    const library = new Library({ get: key => key === 'libraryDir' ? dir : undefined });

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
    fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify({ version: 1, items: entries }));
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
    const source = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    const stages = [];
    const { pageOf, ListCache, indexEntries } = require('../plugin/core/librarypage');
    const context = { pageOf, ListCache, indexEntries, JSON, library, organization: { groupItems: items => items }, settings,
        folderSource: { groupList: () => inventory }, bridge: { status: () => { projectCalls++; return project; }, poolMap: async () => null },
        applyFilters: items => items, tagNames: () => [], remember() {}, decorate: async items => items,
        wrap: fn => fn, tags: { missingSite: () => [], setSiteMany() {} }, siteTagsFor: () => [], devlog: fakeDevlog({ checks: true, time: async (area, name, fn) => {
            const start = performance.now();
            try { return await fn(); } finally { stages.push({ name, ms: Math.round(performance.now() - start) }); }
        } }),
        ipcMain: { handle: (name, fn) => handlers.set(name, fn) } };
    vm.runInNewContext(source.slice(source.indexOf('    const currentProject = async'), source.indexOf('    // Collections: starred results')), context);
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
    context.bridge.status = async () => { throw new Error('Resolve unavailable'); };
    assert.equal((await handlers.get('stock:library')({ project: 'current' })).items.length, 0);
    assert.equal((await handlers.get('stock:library')({ project: 'all' })).items.length, 120);
    assert.deepEqual(stages.slice(0, 5).map(s => s.name), ['entry.inventory', 'entry.project', 'entry.reconcile', 'entry.list', 'entry.decorate']);
    t.diagnostic(JSON.stringify({ stages }));
});
