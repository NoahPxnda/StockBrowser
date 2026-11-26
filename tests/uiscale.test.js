'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { uiScale, initialSize, fitBounds } = require('../plugin/core/uiscale');

test('uiScale picks the expected factor', () => {
    const cases = [
        [{ displayHeightDip: 1080, contentW: 1180, contentH: 800 }, 1.0],  // 1080p @100%
        [{ displayHeightDip: 1440, contentW: 1180, contentH: 800 }, 1.1],  // 1440p @100%, 4K @150%
        [{ displayHeightDip: 1080, contentW: 1180, contentH: 800 }, 1.0],  // 4K @200%
        [{ displayHeightDip: 2160, contentW: 1180, contentH: 800 }, 1.25], // 4K @100%
        [{ displayHeightDip: 864, contentW: 1180, contentH: 800 }, 0.95],  // laptop 1080p @125%
        [{ displayHeightDip: 1440, contentW: 700, contentH: 800 }, 1.0],   // narrow side panel
        [{ displayHeightDip: 2160, contentW: 760, contentH: 480 }, 1.15],  // minimum window on 4K
    ];
    for (const [input, want] of cases) assert.strictEqual(uiScale({ ...input, mode: 'auto' }), want, JSON.stringify(input));
    assert.strictEqual(uiScale({ displayHeightDip: 2160, contentW: 1180, contentH: 800, mode: 'fixed' }), 1);
    assert.strictEqual(uiScale({ displayHeightDip: 1440, contentW: 1180, contentH: 800, mode: 'bogus' }), 1.1);
    assert.ok(uiScale({ displayHeightDip: 4320, contentW: 3000, contentH: 2000, mode: 'larger' }) <= 1.5);
    assert.ok(uiScale({ displayHeightDip: 300, contentW: 300, contentH: 300, mode: 'smaller' }) >= 0.8);
    for (const h of [700, 900, 1234, 1600, 2000]) {
        const f = uiScale({ displayHeightDip: h, contentW: 900, contentH: 650, mode: 'larger' });
        assert.ok(Math.abs(f * 20 - Math.round(f * 20)) < 1e-9, `step ${f}`);
    }
});

const AREAS = {
    laptop: [1366, 728], '1080p': [1920, 1040], '1440p': [2560, 1400], '4k100': [3840, 2080],
    '4k200': [1920, 1040], ultrawide: [3440, 1400], portrait: [1080, 1860], tiny: [700, 500],
};
test('initialSize fits every representative work area', () => {
    const frame = { width: 16, height: 39 };
    for (const [name, [width, height]] of Object.entries(AREAS)) {
        const wa = { x: 100, y: 50, width, height };
        const r = initialSize(wa, { frame });
        const ow = r.width + frame.width, oh = r.height + frame.height;
        assert.ok(r.x >= wa.x && r.y >= wa.y && r.x + ow <= wa.x + width && r.y + oh <= wa.y + height, name + ' inside');
        assert.ok(r.width <= 1600 && r.height <= 1000, name + ' capped');
        assert.ok(Math.abs(r.x - (wa.x + (width - ow) / 2)) <= 1 && Math.abs(r.y - (wa.y + (height - oh) / 2)) <= 1, name + ' centred');
        assert.strictEqual(r.minWidth, Math.min(760, width), name);
        assert.strictEqual(r.minHeight, Math.min(480, height), name);
        if (width >= 760 + 24 && height >= 480 + 24) assert.ok(r.width >= 760 - 16 && r.height >= 480 - 39, name + ' usable');
    }
    assert.deepStrictEqual([initialSize({ x: 0, y: 0, width: 1920, height: 1040 }, { frame }).width, initialSize({ x: 0, y: 0, width: 1920, height: 1040 }, { frame }).height], [1382, 832]);
});
test('fitBounds shrinks and moves a window inside the work area', () => {
    const wa = { x: 0, y: 0, width: 1366, height: 728 };
    assert.deepStrictEqual(fitBounds(wa, { x: 10, y: 10, width: 1500, height: 900 }), { x: 0, y: 0, width: 1366, height: 728 });
    assert.strictEqual(fitBounds(wa, { x: -300, y: 10, width: 800, height: 500 }).x, 0);
    assert.strictEqual(fitBounds(wa, { x: 1200, y: 10, width: 800, height: 500 }).x, 566);
    const ok = { x: 5, y: 6, width: 700, height: 500 };
    assert.deepStrictEqual(fitBounds(wa, ok), ok);
});
