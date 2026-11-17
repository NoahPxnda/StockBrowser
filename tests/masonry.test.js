const test = require('node:test');
const assert = require('node:assert');
const M = require('../plugin/core/masonry');

test('columnCount', () => {
    assert.strictEqual(M.columnCount(1000, 230, 12), 4);
    assert.strictEqual(M.columnCount(100, 230, 12), 1);
    assert.strictEqual(M.columnCount(0, 230, 12), 1);
});

test('equal ratios fill reading order, then wrap', () => {
    const { pos, heights } = M.place([1, 1, 1, 1, 1], 3, 100, 10);
    assert.deepStrictEqual(pos.map(p => p.col), [0, 1, 2, 0, 1]);
    assert.deepStrictEqual(pos.map(p => p.top), [0, 0, 0, 110, 110]);
    assert.deepStrictEqual(heights, [210, 210, 100]);
});

test('shortest column wins, ties go left', () => {
    // item 0 tall (ratio 0.5 -> 200 high), others square
    const { pos } = M.place([0.5, 1, 1, 1, 1], 3, 100, 10);
    assert.deepStrictEqual(pos.map(p => p.col), [0, 1, 2, 1, 2]);
    assert.strictEqual(pos[0].height, 200);
});

test('unknown or zero ratio is a square', () => {
    const { pos } = M.place([0, undefined, NaN], 3, 100, 10);
    assert.deepStrictEqual(pos.map(p => p.height), [100, 100, 100]);
});

test('re-place from an index keeps earlier items and matches a full place', () => {
    const ratios = [1, 0.5, 2, 1, 1.5, 0.8];
    const first = M.place(ratios, 3, 100, 10);
    const changed = ratios.slice();
    changed[3] = 0.4;
    const partial = M.place(changed, 3, 100, 10, 3, first);
    const full = M.place(changed, 3, 100, 10);
    assert.deepStrictEqual(partial.pos.slice(0, 3), first.pos.slice(0, 3));
    assert.deepStrictEqual(partial, full);
});

test('neighbour moves by column and nearest centre', () => {
    // cols: 0 -> [0,3], 1 -> [1,4], 2 -> [2]
    const { pos } = M.place([1, 1, 1, 1, 1], 3, 100, 10);
    assert.strictEqual(M.neighbour(pos, 0, 'ArrowDown'), 3);
    assert.strictEqual(M.neighbour(pos, 3, 'ArrowUp'), 0);
    assert.strictEqual(M.neighbour(pos, 0, 'ArrowUp'), 0);
    assert.strictEqual(M.neighbour(pos, 3, 'ArrowDown'), 3);
    assert.strictEqual(M.neighbour(pos, 3, 'ArrowRight'), 4);
    assert.strictEqual(M.neighbour(pos, 4, 'ArrowRight'), 2);
    assert.strictEqual(M.neighbour(pos, 0, 'ArrowLeft'), 0);
    assert.strictEqual(M.neighbour(pos, 2, 'ArrowRight'), 2);
    assert.strictEqual(M.neighbour(pos, 1, 'Enter'), 1);
});

test('neighbour skips empty columns', () => {
    const { pos } = M.place([1], 3, 100, 10);
    assert.strictEqual(M.neighbour(pos, 0, 'ArrowRight'), 0);
});
