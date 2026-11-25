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

test('tree: roots with recursive counts, each root and the open path expanded', () => {
    const rows = view(dirs, roots, P('proj', 'Footage', 'B-roll')).tree;
    assert.deepEqual(rows.map(r => [r.name, r.depth, r.count, r.on]), [
        ['Stock Library', 0, 3, false], ['Videos', 1, 2, false], ['proj', 0, 3, false], ['Footage', 1, 3, false], ['B-roll', 2, 3, true]]);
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
