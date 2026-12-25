const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const LV = require('../plugin/core/libraryview.js');

const g = (key, extra = {}) => ({ key, playlist: { count: 2 }, ...extra });
const f = (key, extra = {}) => ({ key, ...extra });

test('groups expand inline only in the Library, never for random picks', () => {
    assert.strictEqual(LV.effective({ site: 'folders' }), 'inline');
    assert.strictEqual(LV.effective({ site: 'library' }), 'current');
    assert.strictEqual(LV.effective({ site: 'folders', random: true }), 'current');
});

test('Chunk 80: insertMembers places tagged copies right after the group and skips shown keys', () => {
    const items = [g('a'), f('x'), g('b')];
    const m1 = f('m1'), out = LV.insertMembers(items, 'a', [m1, f('x'), f('m2')]);
    assert.deepStrictEqual(out.map(i => i.key), ['a', 'm1', 'm2', 'x', 'b']);
    assert.strictEqual(out[1].inlineOf, 'a');
    assert.strictEqual(m1.inlineOf, undefined, 'the cached member is not mutated');
    assert.strictEqual(items.length, 3, 'the input array is not mutated');
    assert.deepStrictEqual(LV.insertMembers(items, 'zz', [m1]).map(i => i.key), ['a', 'x', 'b']);
});

test('Chunk 80: removeMembers removes nested expansions and leaves other items', () => {
    let items = [g('fr'), g('b'), f('loose')];
    items = LV.insertMembers(items, 'fr', [g('s1'), g('s2')]);
    items = LV.insertMembers(items, 's1', [f('e1'), f('e2')]);
    items = LV.insertMembers(items, 'b', [f('t1')]);
    assert.deepStrictEqual(items.map(i => i.key), ['fr', 's1', 'e1', 'e2', 's2', 'b', 't1', 'loose']);
    assert.deepStrictEqual(LV.removeMembers(items, 'fr').map(i => i.key), ['fr', 'b', 't1', 'loose']);
    assert.deepStrictEqual(LV.removeMembers(items, 's1').map(i => i.key), ['fr', 's1', 's2', 'b', 't1', 'loose']);
});

test('Chunk 80: one shared list builder and the module is loaded by the panel', () => {
    const app = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    const open = app.slice(app.indexOf('async function openListView('), app.indexOf('function leavePlaylistView('));
    assert.match(open, /listNodes\(/, 'openListView builds rows with listNodes');
    assert.strictEqual((app.match(/function listNodes\(/g) || []).length, 1);
    assert.match(html, /<script src="core\/libraryview\.js"><\/script>/);
});

test('Chunk 217: bandLayout orders franchises, loose groups, then ungrouped files', () => {
    const fr = { key: 'fr', group: { role: 'umbrella' }, playlist: { count: 2 } };
    const loose = { key: 'loose', group: { role: 'set' }, playlist: { count: 1 } };
    const file = { key: 'file' };
    const out = LV.bandLayout([loose, file, fr, { key: 'm', inlineOf: 'fr', playlist: { count: 1 } }], { showUngroupedBelow: true });
    assert.deepStrictEqual(out.franchises.map(x => x.key), ['fr']);
    assert.deepStrictEqual(out.loose.map(x => x.key), ['loose']);
    assert.deepStrictEqual(out.ungrouped.map(x => x.key), ['file']);
    assert.deepStrictEqual(LV.bandLayout([loose, file], { showUngroupedBelow: false }).ungrouped, []);
});

test('Chunk 285: bandTail returns only the new ungrouped items, else null', () => {
    const k = a => a.map(key => ({ key }));
    const next = (fr, lo, un) => ({ franchises: k(fr), loose: k(lo), ungrouped: k(un) });
    const prev = { franchises: ['f'], loose: ['l1', 'l2'], ungrouped: ['a', 'b'] };
    assert.deepStrictEqual(LV.bandTail(prev, next(['f'], ['l1', 'l2'], ['a', 'b', 'c', 'd'])).map(i => i.key), ['c', 'd']);
    assert.deepStrictEqual(LV.bandTail(prev, next(['f'], ['l1', 'l2'], ['a', 'b'])), []);
    for (const n of [next(['f', 'g'], ['l1', 'l2'], ['a', 'b', 'c']), next([], ['l1', 'l2'], ['a', 'b', 'c']), next(['f'], ['l2', 'l1'], ['a', 'b', 'c']), next(['f'], ['l1'], ['a', 'b', 'c'])])
        assert.strictEqual(LV.bandTail(prev, n), null);
    for (const un of [['a'], ['b', 'a', 'c'], ['a', 'x', 'c']]) assert.strictEqual(LV.bandTail(prev, next(['f'], ['l1', 'l2'], un)), null);
    assert.strictEqual(LV.bandTail(null, next(['f'], ['l1', 'l2'], ['a'])), null);
    assert.strictEqual(LV.bandTail({ ...prev, ungrouped: [] }, next(['f'], ['l1', 'l2'], ['a'])), null);
});

test('libraryOrder puts franchises, then loose groups, then files, stable inside each', () => {
    const fr = k => ({ key: k, group: { role: 'umbrella' }, playlist: { count: 1 } });
    const out = LV.libraryOrder([{ key: 'f1' }, { key: 'a1', playlist: { count: 1 } }, fr('x1'), { key: 'f2' }, { key: 'a2', playlist: { count: 1 } }, fr('x2')]);
    assert.deepStrictEqual(out.map(i => i.key), ['x1', 'x2', 'a1', 'a2', 'f1', 'f2']);
});

test('the view-mode setting is gone from Settings and defaults', () => {
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    assert.ok(!html.includes('libraryView'));
    assert.ok(!fs.readFileSync(path.join(__dirname, '../plugin/core/settings.js'), 'utf8').includes('libraryView'));
});

test('chunk 217: track names lose the leading number the panel already shows', () => {
    const LV = require('../plugin/core/libraryview.js');
    assert.equal(LV.trackName('1. Day by Day', 1), 'Day by Day');
    assert.equal(LV.trackName('01 - Intro', 1), 'Intro');
    assert.equal(LV.trackName('1-03 Theme', 3), 'Theme');
    assert.equal(LV.trackName('12 Title', 12), 'Title');
    assert.equal(LV.trackName('99 Luftballons', 1), '99 Luftballons');
    assert.equal(LV.trackName('3', 3), '3');
    assert.ok(LV.coverTint('x') >= 1 && LV.coverTint('x') <= 10);
});

test('Chunk 223: a folder franchise is a franchise, an album is not', () => {
    const f = { key: 'f', playlist: { folder: 'franchise', unit: 'album', count: 4 } };
    const album = { key: 'a', playlist: { folder: 'album', count: 9 } };
    const file = { key: 'file' };
    const out = LV.bandLayout([f, album, file]);
    assert.deepStrictEqual(out.franchises.map(x => x.key), ['f']);
    assert.deepStrictEqual(out.loose.map(x => x.key), ['a']);
    assert.ok(LV.isFranchise({ group: { role: 'umbrella' } }));
    assert.ok(LV.isFranchise(f));
    assert.ok(!LV.isFranchise(album));
    assert.ok(!LV.isFranchise(file));
});

test('pickRandom: n distinct items in shuffled order, the input untouched', () => {
    const list = [1, 2, 3, 4, 5].map(n => ({ key: 'k' + n }));
    const out = LV.pickRandom([...list, list[0]], 3, () => 0);
    assert.deepStrictEqual(out.map(i => i.key), ['k2', 'k3', 'k4']);
    assert.equal(list.length, 5);
    assert.deepStrictEqual(LV.pickRandom(list, 30).map(i => i.key).sort(), ['k1', 'k2', 'k3', 'k4', 'k5']);
});

test('treeMatches lists franchise, divider, group and item hits in that order, items capped at 40', () => {
    const files = (prefix, n) => Array.from({ length: n }, (_, i) => ({ key: prefix + i, name: prefix + ' star ' + i }));
    const tree = {
        franchises: [{ id: 'f', key: 'F', name: 'Star Saga', sections: [{ id: 's', name: 'Star Era', count: 1 }],
            groups: [{ id: 'a', key: 'A', name: 'Star Disc', sectionId: 's', count: 30, files: files('in', 30) }, { id: 'b', key: 'B', name: 'Bonus star', sectionId: null, count: 0, files: [] }] }],
        loose: [{ id: 'l', key: 'L', name: 'Lone Star', count: 0, files: [] }],
    };
    const res = LV.treeMatches(tree, files('un', 30).map(f => ({ key: f.key, title: f.name })), ' STAR ', 'Albums');
    assert.deepEqual(res.slice(0, 5).map(r => [r.type, r.key, r.path]), [['f', 'F', 'Franchise'], ['v', 's', 'Star Saga'], ['g', 'A', 'Star Saga › Star Era'], ['g', 'B', 'Star Saga'], ['g', 'L', 'Albums']]);
    assert.deepEqual([res[1].franchiseKey, res[1].sectionId, res[2].franchiseKey, res[2].sectionId], ['F', 's', 'F', 's']);
    const items = res.slice(5);
    assert.equal(items.length, 40);
    assert.deepEqual([items[0].type, items[0].path, items[0].groupKey, items[0].franchiseKey], ['i', 'Star Disc', 'A', 'F']);
    assert.deepEqual([items[30].path, items[30].groupKey], ['Ungrouped', undefined]);
    assert.deepEqual(LV.treeMatches(tree, [], 'nothing', 'Albums'), []);
    assert.deepEqual(LV.treeMatches(tree, [], '  ', 'Albums'), []);
});

test('Chunk 282: insertMembersMany gives the same list as inserting group by group, in one pass', () => {
    const items = [g('a'), f('x'), g('b'), f('y')];
    const groups = new Map([['a', [f('m1'), f('x')]], ['b', [f('m2'), f('m1')]], ['gone', [f('z')]]]);
    let seq = items;
    for (const [k, m] of groups) seq = LV.insertMembers(seq, k, m);
    const out = LV.insertMembersMany(items, groups);
    assert.deepStrictEqual(out.map(i => [i.key, i.inlineOf]), seq.map(i => [i.key, i.inlineOf]));
    assert.strictEqual(items.length, 4, 'the input array is not mutated');
});

test('bandLayout puts results shown despite the filters last, even with ungrouped files hidden', () => {
    const fr = { key: 'fr', byFilter: true, group: { role: 'umbrella' }, playlist: { count: 2 } };
    const items = [fr, { key: 'h', byFilter: true }, { key: 'file' }];
    const out = LV.bandLayout(items);
    assert.deepStrictEqual([out.franchises, out.ungrouped.map(i => i.key)], [[], ['file', 'fr', 'h']]);
    assert.deepStrictEqual(LV.bandLayout(items, { showUngroupedBelow: false }).ungrouped.map(i => i.key), ['fr', 'h']);
});
