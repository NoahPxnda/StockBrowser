const test = require('node:test');
const assert = require('node:assert');
const { roughDuration } = require('../plugin/core/duration.js');

test('Chunk 121: durations read as rough buckets', () => {
    assert.strictEqual(roughDuration(0), '');
    assert.strictEqual(roughDuration(4), 'Less than 30 seconds');
    assert.strictEqual(roughDuration(29.9), 'Less than 30 seconds');
    assert.strictEqual(roughDuration(30), 'About a minute');
    assert.strictEqual(roughDuration(89), 'About a minute');
    assert.strictEqual(roughDuration(90), 'A few minutes');
    assert.strictEqual(roughDuration(599), 'A few minutes');
    assert.strictEqual(roughDuration(600), 'Long');
    assert.strictEqual(roughDuration(NaN), '');
});
