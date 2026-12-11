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
