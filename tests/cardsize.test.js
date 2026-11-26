const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../plugin/core/cardsize');

test('clampStep / stepFor', () => {
    assert.strictEqual(C.stepFor({}, 'video'), 2);
    assert.strictEqual(C.clampStep(-3), 0);
    assert.strictEqual(C.clampStep(9), 4);
    assert.strictEqual(C.clampStep('x'), 2);
});

test('vars per group', () => {
    assert.deepStrictEqual([C.vars('video', 2)['--card-min'], C.vars('video', 2)['--grid-gap']], ['232px', '14px']);
    assert.strictEqual(C.vars('music', 2)['--card-min'], '200px');
    assert.strictEqual(C.vars('music', 2)['--group-cover'], '64px');
    assert.deepStrictEqual([C.vars('music', 0)['--cover'], C.vars('music', 2)['--cover'], C.vars('music', 4)['--cover']], ['96px', '132px', '196px']);
    assert.strictEqual(C.vars('audio', 4)['--card-min'], '400px');
    assert.strictEqual(C.vars('coll', 0)['--card-min'], '140px');
});

test('withStep does not mutate', () => {
    const a = { video: 1 };
    const b = C.withStep(a, 'music', 3);
    assert.deepStrictEqual(a, { video: 1 });
    assert.deepStrictEqual(b, { video: 1, music: 3 });
});

test('keyStep', () => {
    assert.strictEqual(C.keyStep({ key: '=', ctrlKey: true }), 1);
    assert.strictEqual(C.keyStep({ key: '+', ctrlKey: true }), 1);
    assert.strictEqual(C.keyStep({ code: 'NumpadAdd', ctrlKey: true }), 1);
    assert.strictEqual(C.keyStep({ key: '-', ctrlKey: true }), -1);
    assert.strictEqual(C.keyStep({ key: '0', ctrlKey: true }), 'reset');
    assert.strictEqual(C.keyStep({ key: '-' }), null);
    assert.strictEqual(C.keyStep({ key: '=', ctrlKey: true, altKey: true }), null);
});

test('wheel', () => {
    let r = C.wheel({}, { deltaY: -100, deltaMode: 0, now: 1000 });
    assert.strictEqual(r.step, 1);
    r = C.wheel(r.st, { deltaY: -100, deltaMode: 0, now: 1050 });
    assert.strictEqual(r.step, 0);
    r = C.wheel(r.st, { deltaY: -100, deltaMode: 0, now: 1180 });
    assert.strictEqual(r.step, 1);
    let st = {}, total = 0;
    for (let i = 0; i < 10; i++) { r = C.wheel(st, { deltaY: -12, deltaMode: 0, now: 5000 + i * 10 }); st = r.st; total += r.step; }
    assert.strictEqual(total, 1);
    assert.strictEqual(C.wheel({}, { deltaY: -3, deltaMode: 1, now: 9000 }).step, 1);
    r = C.wheel({}, { deltaY: -60, deltaMode: 0, now: 20000 });
    r = C.wheel(r.st, { deltaY: -60, deltaMode: 0, now: 20400 });
    assert.strictEqual(r.step, 0);
});

test('markup', () => {
    const root = path.join(__dirname, '..', 'plugin');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    const bar = html.slice(html.indexOf('id="resultsBar"'));
    assert.ok(bar.slice(0, bar.indexOf('<main')).includes('data-f="sort"'));
    const fp = html.slice(html.indexOf('id="filtersPanel"'), html.indexOf('id="resultsBar"'));
    assert.ok(!fp.includes('data-f="sort"'));
    assert.match(html, /id="cardSize"[^>]*min="0" max="4"/);
    assert.ok(!html.includes('class="statusbar"'));
    assert.strictEqual(typeof require('../plugin/core/settings').DEFAULTS.cardSize, 'object');
    const css = fs.readFileSync(path.join(root, 'css', 'app.css'), 'utf8');
    assert.ok(!/@media[^{]*\{[^{}]*--card-min/.test(css));
});
