const test = require('node:test');
const assert = require('node:assert/strict');
const { resumePage } = require('../plugin/core/loadmore');

test('a page in flight when a playlist opens is asked for again on Back', () => {
    assert.equal(resumePage({ loading: true, page: 3 }), 2);
});

test('nothing in flight keeps the page; first page never goes to 0', () => {
    assert.equal(resumePage({ loading: false, page: 3 }), 3);
    assert.equal(resumePage({ loading: true, page: 1 }), 1);
});
