// Chunk 294: StockMotion.on() / .anim() follow the Animations setting and the system's reduced-motion wish.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

test('animations run only with the setting on and no reduced-motion wish', () => {
    const classes = new Set();
    const reduced = { matches: false };
    const context = {
        window: {},
        document: { documentElement: { classList: { contains: c => classes.has(c) } }, getElementById: () => null },
        matchMedia: () => reduced,
    };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'plugin', 'js', 'motion.js'), 'utf8'), context);
    const { on, anim } = context.window.StockMotion;
    const el = { animate: (_, o) => o };
    const run = () => { const o = anim(el, [], 200, { delay: 60 }); return [on(), o.duration, o.delay]; };
    assert.deepStrictEqual(run(), [true, 200, 60]);
    classes.add('no-motion');
    assert.deepStrictEqual(run(), [false, 0, 0]);
    classes.clear(); reduced.matches = true;
    assert.deepStrictEqual(run(), [false, 0, 0]);
    assert.strictEqual(require('../plugin/core/settings').DEFAULTS.animations, true);
});

test('a queued reveal does not animate a card after a page switch', () => {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/motion.js'), 'utf8');
    const tasks = [], played = [];
    const card = { dataset: { key: 'a' }, isConnected: true, classList: { remove() {} } };
    const ctx = { card, performance, whenReady: (_, fn) => fn(), setTimeout: fn => tasks.push(fn),
        anim: c => played.push(c), tf: () => 'none' };
    vm.runInNewContext(source.slice(source.indexOf('let slot ='), source.indexOf('const io =')) + 'waiting.set("a", card); together([card]);', ctx);
    assert.equal(tasks.length, 2);
    card.isConnected = false;
    tasks.forEach(fn => fn());
    assert.equal(played.length, 0);
});

test('a fast scroll shows ready cards immediately, including the next page, without a delayed replay', () => {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/motion.js'), 'utf8');
    let intersect, changed, scroll = () => {};
    const tasks = [], played = [], cards = [];
    const scroller = { scrollTop: 0, clientHeight: 600, addEventListener(type, fn) { if (type === 'scroll') scroll = fn; } };
    const grid = { dataset: {}, classList: { contains: () => false }, querySelectorAll: () => cards, querySelector: () => null };
    const ctx = {
        window: {}, performance, matchMedia: () => ({ matches: false }), addEventListener() {}, requestAnimationFrame() {},
        document: { documentElement: grid, getElementById: id => ({ grid, scroller })[id] },
        MutationObserver: class { constructor(fn) { this.fn = fn; } observe(el) { if (el === grid) changed = this.fn; } },
        IntersectionObserver: class { constructor(fn) { intersect = fn; } observe() {} unobserve() {} },
        ResizeObserver: class { observe() {} }, setTimeout: fn => tasks.push(fn),
    };
    vm.runInNewContext(source, ctx);
    function append(count) {
        const page = Array.from({ length: count }, (_, i) => ({
            nodeType: 1, isConnected: true, dataset: { key: String(cards.length + Math.max(1, i)) }, style: {},
            matches: () => true, querySelector: () => null, querySelectorAll: () => [],
            classList: { add() { this.hidden = true; }, remove() { this.hidden = false; } },
            animate() { played.push(this); },
        }));
        cards.push(...page);
        changed([{ type: 'childList', addedNodes: page, removedNodes: [] }]);
        intersect(page.map(target => ({ target, isIntersecting: true })));
    }
    append(20);
    assert.ok(!cards[0].classList.hidden, 'a repeated key cannot strand the earlier copy');
    assert.ok(cards[19].classList.hidden);
    scroller.scrollTop = 550;
    scroll();
    append(20);
    assert.equal(cards.filter(c => c.classList.hidden).length, 0);
    tasks.forEach(fn => fn());
    assert.equal(played.length, 0);
});

test('a failed local thumbnail settles its loading animation even without an image URL', async () => {
    const app = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const motion = fs.readFileSync(path.join(__dirname, '../plugin/js/motion.js'), 'utf8');
    const img = Object.assign(new EventTarget(), { getAttribute: () => null, remove() { this.removed = true; } });
    const card = { isConnected: true, dataset: { key: 'broken' }, querySelector: () => img.removed ? null : img };
    const ctx = { card, Event, thumbQueue: [card], thumbBusy: 0, thumbObserver: { unobserve() {} },
        api: { localThumb: async () => null }, settled: 0 };
    vm.runInNewContext(motion.slice(motion.indexOf('const thumbOf'), motion.indexOf('function shimmer'))
        + app.slice(app.indexOf('function pumpThumbs()'), app.indexOf('let waveQueue ='))
        + 'whenReady(card, () => settled++); pumpThumbs();', ctx);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(ctx.settled, 1);
    vm.runInNewContext('whenReady(card, () => settled++);', ctx);
    assert.equal(ctx.settled, 2);
});
