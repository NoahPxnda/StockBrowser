'use strict';
const test = require('node:test');
const assert = require('node:assert');
const G = require('../plugin/core/gallerybrowse');
const { rows } = require('../plugin/core/justify');

const gal = key => ({ key, playlist: { count: 3 } });
const img = key => ({ key });
const mem = (key, sectionId) => ({ key, sectionId });
const items = [img('i1'), gal('g1'), img('i2'), gal('g2'), { ...img('m0'), inlineOf: 'g1' }];
const members = new Map([['g1', [mem('a', 's1'), mem('b', 's2'), mem('c', 's1')]]]);
const keys = f => f.map(e => `${e.role}:${e.key}`);

test('flow: galleries first, then ungrouped; members follow their open head', () => {
    assert.deepStrictEqual(keys(G.flow(items, { open: new Set(), chip: new Map(), members })),
        ['closed:g1', 'closed:g2', 'image:i1', 'image:i2']);
    assert.deepStrictEqual(keys(G.flow(items, { open: new Set(['g1']), chip: new Map(), members })),
        ['head:g1', 'member:a', 'member:b', 'member:c', 'closed:g2', 'image:i1', 'image:i2']);
});

test('flow: a chip shows only that section', () => {
    const f = G.flow(items, { open: new Set(['g1']), chip: new Map([['g1', 's1']]), members });
    assert.deepStrictEqual(keys(f), ['head:g1', 'member:a', 'member:c', 'closed:g2', 'image:i1', 'image:i2']);
    assert.strictEqual(f[1].of, 'g1');
});

test('chips: All with the total, sections in order, empty and unknown dropped', () => {
    const sections = [{ id: 's1', label: 'One' }, { id: 's2', label: 'Two' }, { id: 's3', label: 'Empty' }];
    assert.deepStrictEqual(G.chips([mem('a', 's1'), mem('b', 's2'), mem('c', 's1'), mem('d', 'x'), mem('e')], sections),
        [{ id: null, label: 'All', n: 5 }, { id: 's1', label: 'One', n: 2 }, { id: 's2', label: 'Two', n: 1 }]);
    assert.deepStrictEqual(G.chips([mem('a'), mem('b', 'x')], sections), []);
});

test('tints: one rect per row for a gallery over two rows, none when closed', () => {
    const f = G.flow(items, { open: new Set(['g1']), chip: new Map(), members });
    const ratios = f.map(() => 1.5);
    const rs = rows(ratios, 300, 100, 10);
    let top = 0; const rects = [];
    for (const r of rs) { let x = 0; for (let i = r.start; i < r.end; i++) { rects.push({ x, y: top, w: 1.5 * r.height, h: r.height }); x += 1.5 * r.height + 10; } top += r.height + 10; }
    const t = G.tints(rs, f, rects, 4);
    assert.ok(rs.findIndex(r => r.end > 4) >= 1, 'gallery spans two rows');
    assert.ok(t.length >= 2 && t.every(x => x.of === 'g1'));
    assert.deepStrictEqual(t.map(x => x.row), [...new Set(t.map(x => x.row))]);
    assert.strictEqual(t[0].x, -4);
    assert.deepStrictEqual(G.tints(rs, G.flow(items, { open: new Set(), chip: new Map(), members }), rects.slice(0, 4)), []);
    // Rows of one gallery are stitched into one shape: they meet halfway through the gap, and only outer corners are round.
    assert.strictEqual(t[0].y + t[0].h, t[1].y);
    assert.match(t[0].radius, /^10px 10px \d+px \d+px$/);
    assert.match(t[1].radius, /^\d+px \d+px 10px 10px$/);
});

test('headRatio keeps its minimum and the grid width; closedRatio clamps to 1-1.6', () => {
    assert.ok(G.headRatio([], 120, 1000) * 120 >= 150);
    assert.ok(G.headRatio(['Alpha', 'Beta'], 120, 1000) * 120 >= 220);
    assert.ok(G.headRatio(['A'.repeat(60), 'B'.repeat(60)], 90, 260) * 90 <= 260);
    assert.strictEqual(G.closedRatio(0.5), 1);
    assert.strictEqual(G.closedRatio(3), 1.6);
    assert.strictEqual(G.closedRatio(1.3), 1.3);
    assert.strictEqual(G.closedRatio(undefined), 1.5);
});
