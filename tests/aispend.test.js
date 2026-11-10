const test = require('node:test');
const assert = require('node:assert');
const { usdLabel } = require('../plugin/core/aispend');

test('usdLabel formats an approximate price, or nothing when unknown', () => {
    assert.strictEqual(usdLabel(null), '');
    assert.strictEqual(usdLabel(0.004), '<$0.01');
    assert.strictEqual(usdLabel(0.041), '~$0.04');
    assert.strictEqual(usdLabel(12.345), '~$12.35');
});
