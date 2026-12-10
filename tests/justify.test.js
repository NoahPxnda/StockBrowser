'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { rows, neighbour } = require('../plugin/core/justify');

const ratios = [1.5, 0.67, 1.5, 1.33, 1, 1.78, 0.75, 1.5, 1.33, 0.8, 1.78, 1];
const width = 1240, target = 150, gap = 14;

test('every full row fills the width within 1 px and items share one height', () => {
    const out = rows(ratios, width, target, gap);
    assert.ok(out.length >= 2);
    for (const r of out.slice(0, -1)) {
        const sum = ratios.slice(r.start, r.end).reduce((s, x) => s + x * r.height, 0) + gap * (r.end - r.start - 1);
        assert.ok(Math.abs(sum - width) <= 1, `row ${r.start}-${r.end}: ${sum}`);
    }
});

test('the last row keeps targetHeight and is never stretched', () => {
    const out = rows([1.5, 1.5, 1.5], width, target, gap);
    assert.strictEqual(out.length, 1);
    assert.strictEqual(out[0].height, target);
});

test('rows cover every item once, in order', () => {
    const out = rows(ratios, width, target, gap);
    assert.strictEqual(out[0].start, 0);
    for (let i = 1; i < out.length; i++) assert.strictEqual(out[i].start, out[i - 1].end);
    assert.strictEqual(out.at(-1).end, ratios.length);
});

test('bad ratios fall back to 1 and an empty list gives no rows', () => {
    assert.deepStrictEqual(rows([], width, target, gap), []);
    assert.ok(rows([0, NaN, -2], width, target, gap).length >= 1);
});

test('neighbour moves up and down to the item with the nearest centre', () => {
    const out = rows(ratios, width, target, gap);
    const row0 = out[0], row1 = out[1];
    const up = neighbour(out, ratios, row1.start, 'ArrowUp', gap);
    assert.ok(up >= row0.start && up < row0.end);
    const down = neighbour(out, ratios, row0.start, 'ArrowDown', gap);
    assert.ok(down >= row1.start && down < row1.end);
    assert.strictEqual(neighbour(out, ratios, 0, 'ArrowUp', gap), 0);
    assert.strictEqual(neighbour(out, ratios, ratios.length - 1, 'ArrowDown', gap), ratios.length - 1);
    assert.strictEqual(neighbour(out, ratios, 3, 'ArrowRight', gap), 4);
});

test('with a stretch cap the last row fills the width, up to the cap', () => {
    const [near] = rows([1.5, 1.5, 1.5, 1.5, 1.5], width, target, gap, 1.5);
    assert.ok(Math.abs(7.5 * near.height + 4 * gap - width) <= 1);
    assert.strictEqual(rows([1.5], width, target, gap, 1.5)[0].height, target * 1.5);
});
