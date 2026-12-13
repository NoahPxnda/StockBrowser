const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { findDuplicates, usageOf, suggest, summary, mergeInto, applyGroup } = require('../plugin/core/duplicates');
const { Library } = require('../plugin/core/library');
const { Tags } = require('../plugin/core/tags');
const { tempSettings } = require('./helpers');

// A temp library from { key: { content, site, title, kind, duration, w, h, at, outside, extra } }.
function setup(defs) {
    const settings = tempSettings();
    const lib = new Library(settings);
    fs.mkdirSync(lib.root, { recursive: true });
    const items = {};
    for (const [key, d] of Object.entries(defs)) {
        const rel = `${key}.mp4`;
        if (d.content !== undefined) fs.writeFileSync(lib.abs(rel), d.content);
        items[key] = {
            files: { '720p': { file: d.outside || rel, bytes: Buffer.byteLength(d.content || ''), width: d.w || 1280, height: d.h || 720, downloadedAt: d.at || '2026-01-01T00:00:00Z' } },
            asset: { key, title: d.title || key, source: d.site || 'pexels', id: key, url: `https://x/${key}`, kind: d.kind || 'video', duration: d.duration || 10 },
            ...(d.extra || {}),
        };
    }
    lib.mutate(idx => { Object.assign(idx.items, items); });
    const hashOf = f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
    const env = (extra = {}) => ({
        items: lib.readIndex().items, libraryDir: lib.root, abs: r => lib.abs(r),
        sizeOf: f => fs.statSync(f).size, hashOf, fingerprint: () => null, durationOf: e => e.asset.duration, ...extra,
    });
    return { lib, settings, env, tags: new Tags(settings) };
}
const keys = g => g.copies.map(c => c.key).sort();
const nameOf = f => path.basename(f, '.mp4');

test('exact: identical bytes from two sources group; same-size different bytes do not', () => {
    const { env } = setup({ a: { content: 'AAAA', site: 'pexels' }, b: { content: 'AAAA', site: 'pixabay' }, c: { content: 'AAAB' } });
    const groups = findDuplicates(env());
    assert.strictEqual(groups.length, 1);
    assert.strictEqual(groups[0].kind, 'exact');
    assert.deepStrictEqual(keys(groups[0]), ['a', 'b']);
});

test('near: close duration and fingerprint group; far fingerprint or different audio titles do not', () => {
    const fp = { a: 0n, b: 7n, c: 0xfffn };
    let s = setup({ a: { content: '1', duration: 12 }, b: { content: '22', duration: 12.1 } });
    assert.deepStrictEqual(findDuplicates(s.env({ fingerprint: f => fp[nameOf(f)] })).map(g => g.kind), ['near']);
    s = setup({ a: { content: '1', duration: 12 }, c: { content: '22', duration: 12.1 } });
    assert.deepStrictEqual(findDuplicates(s.env({ fingerprint: f => fp[nameOf(f)] })), []);
    s = setup({ a: { content: '1', kind: 'audio', title: 'Rain on roof', duration: 5 }, b: { content: '22', kind: 'audio', title: 'Thunder', duration: 5 } });
    assert.deepStrictEqual(findDuplicates(s.env()), []);
    s = setup({ a: { content: '1', kind: 'audio', title: 'Rain on Roof', duration: 5 }, b: { content: '22', kind: 'audio', title: 'roof on rain', duration: 5 } });
    assert.strictEqual(findDuplicates(s.env()).length, 1);
});

test('two qualities of one key are not a group; files outside libraryDir are never candidates', () => {
    const outside = path.join(path.parse(process.cwd()).root, 'yourfolder', 'b.mp4');
    const s = setup({ a: { content: 'AAAA' }, b: { content: 'AAAA', outside } });
    const items = s.env().items;
    items.a.files['1080p'] = { ...items.a.files['720p'] };
    assert.deepStrictEqual(findDuplicates(s.env({ items, sizeOf: () => 4, hashOf: () => 'same' })), []);
});

test('usageOf and suggest never offer an in-use copy for removal', () => {
    const s = setup({ a: { content: 'AAAA', at: '2026-01-01' }, b: { content: 'AAAA', at: '2026-02-01', extra: { used: true } }, c: { content: 'AAAA', at: '2026-03-01' } });
    const [g] = findDuplicates(s.env());
    const ctx = { items: s.env().items, collections: [], poolPaths: [], placements: [] };
    const use = Object.fromEntries(g.copies.map(c => [c.key, usageOf(c, ctx)]));
    assert.ok(use.b.length && !use.a.length);
    const sug = suggest(g, use);
    assert.ok(!sug.remove.includes('b'));
    assert.strictEqual(sug.keep, 'b');
    assert.deepStrictEqual([...sug.remove].sort(), ['a', 'c']);
    const a = g.copies.find(c => c.key === 'a');
    assert.ok(usageOf(a, { ...ctx, poolPaths: [s.lib.abs(a.files[0])] }).includes('Media Pool'));
    assert.ok(usageOf(a, { ...ctx, collections: [{ name: 'Fav', keys: ['a'] }] }).includes('Fav'));
    assert.ok(usageOf(a, { ...ctx, placements: ['a'] }).length);
    assert.deepStrictEqual(suggest(g, { a: ['x'], b: ['x'], c: ['x'] }).remove, []);
    const diff = { ...g, copies: g.copies.map((c, i) => (i ? { ...c, quality: '1080p 1920x1080' } : c)) };
    assert.deepStrictEqual(suggest(diff, { a: [], b: [], c: [] }).remove, []);
    assert.deepStrictEqual(summary([g], { [g.id]: { keep: 'b', remove: ['a', 'c'] } }), { keep: 1, remove: 2, bytes: 8 });
});

test('mergeInto + Tags.merge carry tags and both source links to the kept entry', () => {
    const s = setup({ a: { content: 'A', site: 'pexels' }, b: { content: 'A', site: 'pixabay' } });
    s.tags.mutate(d => { d.items.a = { ai: ['sea'], own: ['mine'], removed: [] }; d.items.b = { ai: ['sky'], own: ['blue'], removed: ['x'] }; });
    const items = s.lib.readIndex().items;
    const { entry, tags } = mergeInto(items.a, [items.b], [s.tags.entry('a'), s.tags.entry('b')]);
    assert.deepStrictEqual(entry.asset.alsoAt, [{ source: 'pixabay', id: 'b', url: 'https://x/b' }]);
    assert.deepStrictEqual([tags.own, tags.ai, tags.removed], [['mine', 'blue'], ['sea', 'sky'], ['x']]);
    s.tags.merge('a', ['b']);
    assert.deepStrictEqual(s.tags.entry('a').own, ['mine', 'blue']);
    assert.strictEqual(s.tags.entry('b'), null);
});

test('applyGroup refuses in-use, trashes files + sidecar, removes entry, logs; a failed trash keeps the entry', async () => {
    const s = setup({ a: { content: 'AAAA' }, b: { content: 'AAAA' }, c: { content: 'AAAA', extra: { used: true } } });
    fs.writeFileSync(s.lib.abs('b.txt'), 'credit');
    s.lib.mutate(idx => { idx.collections = [{ id: 'c1', name: 'Fav', items: [{ key: 'a', asset: idx.items.a.asset, addedAt: 1 }] }]; });
    const trashed = [];
    const base = { lib: s.lib, tags: s.tags, trashItem: async f => { trashed.push(path.basename(f)); }, poolPaths: [], placements: [], sizeOf: f => fs.statSync(f).size, hashOf: () => 'h', fingerprint: () => null };
    const [g] = findDuplicates(s.env());
    await assert.rejects(applyGroup(base, { group: g, keep: 'a', remove: ['c'] }), /changed/);
    assert.deepStrictEqual(trashed, []);
    const choice = { group: g, keep: 'a', remove: ['b'] };
    await assert.rejects(applyGroup({ ...base, poolPaths: null }, choice), /Media Pool/);
    await assert.rejects(applyGroup({ ...base, poolPaths: [s.lib.abs('b.mp4')] }, choice), /changed/);
    assert.deepStrictEqual(trashed, []);
    await applyGroup(base, choice);
    assert.deepStrictEqual(trashed.sort(), ['b.mp4', 'b.txt']);
    const idx = s.lib.readIndex();
    assert.ok(!idx.items.b && idx.items.a);
    assert.deepStrictEqual(idx.collections[0].items.map(i => i.key), ['a']);
    assert.deepStrictEqual(idx.items.a.asset.alsoAt.map(x => x.id), ['b']);
    const lines = fs.readFileSync(path.join(s.lib.root, 'duplicates-log.jsonl'), 'utf8').trim().split('\n');
    assert.strictEqual(lines.length, 1);
    assert.strictEqual(JSON.parse(lines[0]).removed[0].key, 'b');
    const s2 = setup({ a: { content: 'AAAA' }, b: { content: 'AAAA' } });
    const [g2] = findDuplicates(s2.env());
    await assert.rejects(applyGroup({ ...base, lib: s2.lib, tags: s2.tags, trashItem: async () => { throw new Error('locked'); } }, { group: g2, keep: 'a', remove: ['b'] }), /locked/);
    assert.ok(s2.lib.readIndex().items.b);
});

test('316: duplicate IPC scans on failure, rechecks usage before recycling and accepts verified empty', async () => {
    const { lib, tags, env } = setup({ a: { content: 'AAAA' }, b: { content: 'AAAA' } });
    const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    const handlers = {}, trashed = [];
    let pool = null;
    require('node:vm').runInNewContext(main.slice(main.indexOf('const dupCtx ='), main.indexOf("ipcMain.handle('stock:downloadPlaylist'")), {
        ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }, wrap: fn => fn,
        library: lib, tags, fs, dup: require('../plugin/core/duplicates'), dupHash: env().hashOf, dupFp: new Map(),
        organization: { current: () => ({ state: { placements: [] } }) },
        bridge: { poolFiles: async () => { if (!pool) throw Error('offline'); return pool; } },
        dupPrepare() {}, dupPrepareHashes() {}, shell: { trashItem: f => trashed.push(f) }, devlog: { info() {} },
    });
    const scan = handlers['stock:dupScan'], apply = handlers['stock:dupApply'];
    const result = await scan();
    assert.equal(result.poolChecked, false);
    const choice = { groupId: result.groups[0].id, keep: 'a', remove: ['b'] };
    await assert.rejects(apply(choice), /Media Pool/);
    pool = [];
    assert.equal((await scan()).poolChecked, true);
    pool = [{ path: lib.abs('b.mp4') }];
    await assert.rejects(apply(choice), /changed/);
    assert.deepEqual(trashed, []);
    pool = [];
    await apply(choice);
    assert.deepEqual(trashed, [lib.abs('b.mp4')]);
});
