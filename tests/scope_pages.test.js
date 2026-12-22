// Chunk 295: kept page 1 per Scope, and exact Library counts.
const test = require('node:test');
const assert = require('node:assert');
const ScopePages = require('../plugin/core/scopepages');
const LV = require('../plugin/core/libraryview');

const entry = (response, args = { query: '' }) => ({ calls: [{ name: 'folders', key: ScopePages.create().keyOf('folders', args), response }] });

test('a kept page comes back as a copy, only for the same ask', () => {
    let now = 0;
    const pages = ScopePages.create({ now: () => now, onlineTtlMs: 1000 });
    const key = pages.keyOf('folders', { query: '' });
    assert.equal(key, pages.keyOf('folders', { query: '', gen: 7 }), 'gen is not part of the ask');
    pages.put('library', entry({ items: [{ key: 'a' }] }));
    const copy = pages.take('library', 'folders', key);
    assert.deepEqual(copy, { items: [{ key: 'a' }] });
    copy.items[0].key = 'changed';
    assert.equal(pages.take('library', 'folders', key).items[0].key, 'a');
    assert.equal(pages.take('library', 'folders', pages.keyOf('folders', { query: 'x' })), null);
    pages.put('library', entry({ items: [] }));
    assert.deepEqual(pages.take('library', 'folders', key), { items: [] }, 'put replaces');
    pages.stale('library');
    assert.equal(pages.take('library', 'folders', key), null);
    pages.put('library', entry({ items: [] }));
    pages.drop('library');
    assert.equal(pages.has('library'), false);
    assert.equal(pages.take('library', 'folders', key), null);
    pages.put('library', entry({ items: [] }));
    pages.clear();
    assert.equal(pages.take('library', 'folders', key), null);
    // Online pages age out; local ones do not.
    pages.put('online', entry({ items: [] }));
    pages.put('folders', entry({ items: [] }));
    now = 5000;
    assert.equal(pages.take('online', 'folders', key), null);
    assert.deepEqual(pages.take('folders', 'folders', key), { items: [] });
});

test('countsOf counts what the footer names', () => {
    const items = [
        { playlist: { count: 5, folder: 'album' }, group: {} },
        { playlist: { count: 3, folder: 'franchise' }, group: {} },
        { playlist: { count: 9, folder: 'album' }, group: { hidden: true } },
        { key: 'a' }, { key: 'b' },
        { key: 'c', inlineOf: 'x' },
    ];
    assert.deepEqual(LV.countsOf(items), { n: 7, groups: 1, ungrouped: 2 });
});

test('a call that may change a kept page reports it; saving a look-only setting does not', async () => {
    const seen = [];
    const raw = { download: async () => 'ok', editGroups: async () => { throw new Error('stale'); }, search: async () => 'found', saveSettings: async p => p };
    const api = ScopePages.watch(raw, name => seen.push(name));
    assert.equal(await api.download('a'), 'ok');
    await assert.rejects(api.editGroups({}), /stale/);
    await api.search({});
    await api.saveSettings({ hoverVolume: 1, folderUi: {} });
    await api.saveSettings({ cardSize: 2, localFolders: [] });
    assert.deepEqual(seen, ['download', 'editGroups', 'saveSettings']);
});

test('a function replaced after start is still the one the panel calls', async () => {
    const raw = { search: async () => 'old', download: async () => 'old' };
    const api = ScopePages.watch(raw, () => {});
    raw.search = async () => 'new';
    raw.download = async () => 'new';
    assert.deepEqual([await api.search(), await api.download()], ['new', 'new']);
});

test('a miss names the first argument that differs', () => {
    const pages = ScopePages.create();
    const key = pages.keyOf('folders', { kind: 'video', query: '' });
    assert.equal(pages.why('library', 'folders', key), 'no page');
    pages.put('library', { calls: [{ name: 'folders', key, response: {} }] });
    assert.equal(pages.why('library', 'folders', pages.keyOf('folders', { kind: 'video', query: 'x' })), 'query');
});
