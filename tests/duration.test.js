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

test('Chunk 281: clock rounds the seconds first, so 59.6 s is 1:00, never 0:60', () => {
    const { clock } = require('../plugin/core/duration.js');
    assert.strictEqual(clock(59.6), '1:00');
    assert.strictEqual(clock(119.6), '2:00');
    assert.strictEqual(clock(65), '1:05');
    assert.strictEqual(clock(0), '0:00');
    assert.strictEqual(clock(NaN), '0:00');
});
