const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { view } = require('../plugin/core/diskview');

const P = (...s) => path.resolve('/disk', ...s);
const f = (dir, name, kind = 'video') => ({ path: path.join(dir, name), name, kind });
const dirs = new Map([
    [P('lib'), { files: [f(P('lib'), 'a.mp4')] }],
    [P('lib', 'Videos'), { files: [f(P('lib', 'Videos'), 'b.mp4'), f(P('lib', 'Videos'), 'c.jpg', 'image')] }],
    [P('proj'), { files: [] }],
    [P('proj', 'Footage'), { files: [] }],
    [P('proj', 'Footage', 'B-roll'), { files: [f(P('proj', 'Footage', 'B-roll'), 'C0043.mp4'), f(P('proj', 'Footage', 'B-roll'), 'C0042.mp4')] }],
    [P('proj', 'Footage', 'B-roll', 'Drone'), { files: [f(P('proj', 'Footage', 'B-roll', 'Drone'), 'd.mp4')] }],
]);
const roots = [{ path: P('lib'), name: 'Stock Library' }, { path: P('proj'), name: 'proj' }];

test('a folder lists its subfolders, then its files A-Z', () => {
    const v = view(dirs, roots, P('proj', 'Footage', 'B-roll'));
    assert.deepEqual(v.files.map(x => x.name), ['C0042.mp4', 'C0043.mp4']);
    assert.deepEqual(v.subs.map(x => [x.name, x.files]), [['Drone', 1]]);
});

test('breadcrumb and up follow the path; a root has no up', () => {
    const v = view(dirs, roots, P('proj', 'Footage', 'B-roll'));
    assert.deepEqual(v.crumb.map(c => c.name), ['proj', 'Footage', 'B-roll']);
    assert.equal(v.up, P('proj', 'Footage'));
    assert.equal(view(dirs, roots, P('lib')).up, null);
});

test('tree: every folder once, pre-order, with recursive counts, kid counts and the open one marked', () => {
    const rows = view(dirs, roots, P('proj', 'Footage', 'B-roll')).tree;
    assert.deepEqual(rows.map(r => [r.name, r.depth, r.count, r.on, r.kids]), [
        ['Stock Library', 0, 3, false, 1], ['Videos', 1, 2, false, 0], ['proj', 0, 3, false, 1], ['Footage', 1, 3, false, 1], ['B-roll', 2, 3, true, 1], ['Drone', 3, 1, false, 0]]);
    assert.equal(rows[5].parent, P('proj', 'Footage', 'B-roll'));
    assert.equal(rows[0].parent, null);
});

test('a root inside another root is listed once, under its parent, and its files count once', () => {
    const nested = [...roots, { path: P('proj', 'Footage'), name: P('proj', 'Footage') }, { path: P('lib'), name: P('lib') }];
    const v = view(dirs, nested, P('proj', 'Footage'));
    assert.deepEqual(v.tree.map(r => r.name), ['Stock Library', 'Videos', 'proj', 'Footage', 'B-roll', 'Drone']);
    assert.deepEqual(v.tree.filter(r => r.added).map(r => r.name), ['Footage']);
    assert.equal(v.tree.find(r => r.name === 'proj').count, 3);
    assert.deepEqual(v.crumb.map(c => c.name), ['proj', 'Footage']);
    assert.equal(v.up, P('proj'));
});

test('empty folders are flagged', () => {
    assert.deepEqual(view(dirs, roots, P('proj')).tree.filter(r => r.empty).map(r => r.name), []);
    const withEmpty = new Map([...dirs, [P('proj', 'Old'), { files: [] }]]);
    assert.deepEqual(view(withEmpty, roots, P('proj')).tree.filter(r => r.empty).map(r => r.name), ['Old']);
});

test('kind filter keeps folders and one kind of file; an unknown path opens the first root', () => {
    assert.deepEqual(view(dirs, roots, P('lib', 'Videos'), { kind: 'image' }).files.map(x => x.name), ['c.jpg']);
    assert.equal(view(dirs, roots, P('elsewhere')).path, P('lib'));
});

test('a query lists matches under the folder and below, nowhere else', () => {
    const v = view(dirs, roots, P('proj', 'Footage'), { query: 'mp4' });
    assert.deepEqual(v.files.map(x => x.name), ['C0042.mp4', 'C0043.mp4', 'd.mp4']);
    assert.deepEqual([v.subs.length, v.searched], [0, true]);
    assert.deepEqual(view(dirs, roots, P('proj', 'Footage', 'B-roll'), { query: 'mp4 drone' }).files.map(x => x.name), ['d.mp4']);
    assert.deepEqual(view(dirs, roots, P('proj'), { query: 'b.mp4' }).files, []);
});
