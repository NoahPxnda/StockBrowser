const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { view } = require('../plugin/core/diskview');

const P = (...s) => path.resolve('/disk', ...s);
const Q = (...s) => path.resolve('/other', ...s);
const f = (dir, name, kind = 'video') => ({ path: path.join(dir, name), name, kind });
const dirs = new Map([
    [P('lib'), { files: [f(P('lib'), 'a.mp4')] }],
    [P('lib', 'Videos'), { files: [f(P('lib', 'Videos'), 'b.mp4'), f(P('lib', 'Videos'), 'c.jpg', 'image')] }],
    [Q('proj'), { files: [] }],
    [Q('proj', 'Footage'), { files: [] }],
    [Q('proj', 'Footage', 'B-roll'), { files: [f(Q('proj', 'Footage', 'B-roll'), 'C0043.mp4'), f(Q('proj', 'Footage', 'B-roll'), 'C0042.mp4')] }],
    [Q('proj', 'Footage', 'B-roll', 'Drone'), { files: [f(Q('proj', 'Footage', 'B-roll', 'Drone'), 'd.mp4')] }],
]);
const roots = [{ path: P('lib'), name: 'Stock Library' }, { path: Q('proj'), name: 'proj' }];

test('a folder lists its subfolders, then its files A-Z', () => {
    const v = view(dirs, roots, Q('proj', 'Footage', 'B-roll'));
    assert.deepEqual(v.files.map(x => x.name), ['C0042.mp4', 'C0043.mp4']);
    assert.deepEqual(v.subs.map(x => [x.name, x.files]), [['Drone', 1]]);
});

test('breadcrumb and up follow the path; you can walk up out of a root', () => {
    const v = view(dirs, roots, Q('proj', 'Footage', 'B-roll'));
    assert.deepEqual(v.crumb.map(c => c.name), ['proj', 'Footage', 'B-roll']);
    assert.equal(v.up, Q('proj', 'Footage'));
    assert.equal(view(dirs, roots, P('lib')).up, path.dirname(P('lib'))); // a root can be left
});

test('tree: every folder once, pre-order, with recursive counts, kid counts and the open one marked', () => {
    const rows = view(dirs, roots, Q('proj', 'Footage', 'B-roll')).tree;
    assert.deepEqual(rows.map(r => [r.name, r.depth, r.count, r.on, r.kids]), [
        ['Stock Library', 0, 3, false, 1], ['Videos', 1, 2, false, 0], ['proj', 0, 3, false, 1], ['Footage', 1, 3, false, 1], ['B-roll', 2, 3, true, 1], ['Drone', 3, 1, false, 0]]);
    assert.equal(rows[5].parent, Q('proj', 'Footage', 'B-roll'));
    assert.equal(rows[0].parent, null);
});

test('a root inside another root is listed once, under its parent, and its files count once', () => {
    const nested = [...roots, { path: Q('proj', 'Footage'), name: Q('proj', 'Footage') }, { path: P('lib'), name: P('lib') }];
    const v = view(dirs, nested, Q('proj', 'Footage'));
    assert.deepEqual(v.tree.map(r => r.name), ['Stock Library', 'Videos', 'proj', 'Footage', 'B-roll', 'Drone']);
    assert.deepEqual(v.tree.filter(r => r.added).map(r => r.name), ['Footage']);
    assert.equal(v.tree.find(r => r.name === 'proj').count, 3);
    assert.deepEqual(v.crumb.map(c => c.name), ['proj', 'Footage']);
    assert.equal(v.up, Q('proj'));
});

test('empty folders are flagged', () => {
    assert.deepEqual(view(dirs, roots, Q('proj')).tree.filter(r => r.empty).map(r => r.name), []);
    const withEmpty = new Map([...dirs, [Q('proj', 'Old'), { files: [] }]]);
    assert.deepEqual(view(withEmpty, roots, Q('proj')).tree.filter(r => r.empty).map(r => r.name), ['Old']);
});

test('kind filter keeps folders and one kind of file; an unknown path opens the first root', () => {
    assert.deepEqual(view(dirs, roots, P('lib', 'Videos'), { kind: 'image' }).files.map(x => x.name), ['c.jpg']);
    assert.equal(view(dirs, roots, P('elsewhere')).path, P('lib'));
});

test('a query lists matches under the folder and below, nowhere else', () => {
    const v = view(dirs, roots, Q('proj', 'Footage'), { query: 'mp4' });
    assert.deepEqual(v.files.map(x => x.name), ['C0042.mp4', 'C0043.mp4', 'd.mp4']);
    assert.deepEqual([v.subs.length, v.searched], [0, true]);
    assert.deepEqual(view(dirs, roots, Q('proj', 'Footage', 'B-roll'), { query: 'mp4 drone' }).files.map(x => x.name), ['d.mp4']);
    assert.deepEqual(view(dirs, roots, Q('proj'), { query: 'b.mp4' }).files, []);
});

test('roots that share a parent folder sit under one group named after it', () => {
    const m = [P('Music', 'JoJo'), P('Music', 'Sounds'), P('Music', 'Edens')];
    const md = new Map(m.map(d => [d, { files: [f(d, 'x.mp3', 'audio')] }]));
    const rs = [{ path: P('lib'), name: 'Stock Library' }, ...m.map(p => ({ path: p, name: p }))];
    const t = view(new Map([...dirs, ...md]), rs, P('Music', 'Sounds')).tree.filter(r => r.depth < 2 && (r.group || r.parent === P('Music') || r.path === P('lib')));
    assert.deepEqual(t.map(r => [r.name, r.depth, !!r.group, r.count]), [['Stock Library', 0, false, 3], ['Music', 0, true, 3], ['Edens', 1, false, 1], ['JoJo', 1, false, 1], ['Sounds', 1, false, 1]]);
    assert.equal(t.find(r => r.name === 'Music').kids, 3);
    assert.equal(t.find(r => r.name === 'Sounds').parent, P('Music'));
});

test('a folder above a root, read live into dirs, opens there with its own crumb (not the first root)', () => {
    const above = path.dirname(Q('proj'));
    const live = new Map([...dirs, [above, { files: [f(above, 'top.mp4')] }], [Q('loose'), { files: [], unknown: true }]]);
    const v = view(live, roots, above);
    assert.equal(v.path, above);
    assert.deepEqual(v.files.map(x => x.name), ['top.mp4']);
    assert.deepEqual(v.subs.map(s => [s.name, s.files]), [['loose', null], ['proj', 3]]);
    assert.equal(v.crumb[v.crumb.length - 1].path, above);
    assert.equal(v.tree.filter(r => r.on).length, 0);
});

test('a search does not match the names of folders above the open one', () => {
    assert.deepEqual(view(dirs, roots, Q('proj', 'Footage'), { query: 'proj' }).files, []);
    assert.deepEqual(view(dirs, roots, Q('proj', 'Footage'), { query: 'b-roll' }).files.map(x => x.name), ['C0042.mp4', 'C0043.mp4', 'd.mp4']);
});

test('a root named by its path has a crumb that opens every folder above it', () => {
    const root = path.resolve('/disk', 'a', 'b');
    const v = view(new Map([[root, { files: [] }]]), [{ path: root, name: root }], root);
    assert.equal(v.crumb[v.crumb.length - 2].path, path.resolve('/disk', 'a'));
    assert.equal(v.up, path.resolve('/disk', 'a'));
});

test('files the type filter hides are counted, so the folder is not called empty', () => {
    const at = P('lib', 'Videos');
    assert.equal(view(dirs, roots, at, { kind: 'audio' }).hidden, 2);
    assert.equal(view(dirs, roots, at, { kind: 'image' }).hidden, 1);
    assert.equal(view(dirs, roots, at).hidden, 0);
});
