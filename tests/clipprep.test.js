// Which downloaded file a drag takes. Nothing is ever cut: marks become In/Out in Resolve.
const test = require('node:test');
const assert = require('node:assert');
const { dragSection, dragPrefers } = require('../plugin/core/clipprep');

test('dragSection: a file that is only a downloaded part is dragged as it is for its own marks', () => {
    const q = 'av-1080p@10-20';
    assert.equal(dragSection('av-1080p', { start: 1, end: 2 }), null, 'a whole file: cut as usual');
    assert.equal(dragSection(q, { start: 10, end: 20 }), 'same');
    assert.equal(dragSection(q, null), 'same');
    assert.equal(dragSection(q, { start: 12, end: 14 }), 'other');
});

test('a downloaded part is dragged only for its own marks and the tracks it holds', () => {
    const part = { start: 10, end: 20 };
    assert.ok(dragPrefers('av-1080p@10-20', part, 'video'));
    assert.ok(dragPrefers('audio-mp3@10-20', part, 'audio'));
    assert.ok(!dragPrefers('audio-mp3@10-20', part));
    assert.ok(!dragPrefers('video-1080p@10-20', part, 'audio'));
    assert.ok(!dragPrefers('av-1080p@10-20', { start: 1, end: 2 }));
    assert.ok(!dragPrefers('av-1080p@10-20', null));
});
