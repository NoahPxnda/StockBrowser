const test = require('node:test');
const assert = require('node:assert/strict');
const P = require('../plugin/core/previewscrub');

const at = (idx, acc = 0) => ({ idx, acc });
const ONE = P.SPEEDS.indexOf(1);

test('leaving 1x needs 35% more drag', () => {
    assert.equal(P.stepRate(at(ONE), 50).idx, ONE);
    const s = P.stepRate(at(ONE), 61);
    assert.equal(P.SPEEDS[s.idx], 2);
});

test('forward steps climb to 16 and clamp without build-up', () => {
    let s = P.stepRate(at(ONE), 61);
    const seen = [];
    for (let i = 0; i < 6; i++) { s = P.stepRate(s, 45); seen.push(P.SPEEDS[s.idx]); }
    assert.deepEqual(seen, [6, 16, 16, 16, 16, 16]);
    assert.equal(P.SPEEDS[P.stepRate(s, -45).idx], 6);
});

test('landing on 1x resets the accumulator; negative drag walks the reverse speeds', () => {
    assert.equal(P.stepRate(at(ONE + 1), -50).acc, 0);
    let s = at(ONE), seen = [];
    s = P.stepRate(s, -61); seen.push(P.SPEEDS[s.idx]);
    for (let i = 0; i < 2; i++) { s = P.stepRate(s, -45); seen.push(P.SPEEDS[s.idx]); }
    assert.deepEqual(seen, [-2, -6, -16]);
});

test('classifyRelease pins a quick right click at 1x only', () => {
    assert.equal(P.classifyRelease({ heldMs: 279, rateIdx: ONE }), 'pin');
    assert.equal(P.classifyRelease({ heldMs: 281, rateIdx: ONE }), 'scrub-end');
    assert.equal(P.classifyRelease({ heldMs: 100, rateIdx: ONE + 1 }), 'scrub-end');
});

test('foldedBack at 900 and below', () => {
    assert.equal(P.foldedBack(900), true);
    assert.equal(P.foldedBack(500), true);
    assert.equal(P.foldedBack(901), false);
});
