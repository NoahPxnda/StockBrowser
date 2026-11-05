'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { uiScale } = require('../plugin/core/uiscale');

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
