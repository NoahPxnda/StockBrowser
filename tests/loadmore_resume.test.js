const test = require('node:test');
const assert = require('node:assert/strict');
const { resumePage, shouldLoad } = require('../plugin/core/loadmore');

test('Online fills the results viewport before leaving further pages to Load more', () => {
    const online = { site: 'pixabay', hasMore: true, page: 1, fillViewport: true, sentinelTop: 600, viewport: 1000 };
    assert.equal(shouldLoad(online), true);
    assert.equal(shouldLoad({ ...online, viewport: 600 }), false);
    assert.equal(shouldLoad({ ...online, viewport: 500, byScroll: true }), false);
    assert.equal(shouldLoad({ ...online, loading: true }), false);
    assert.equal(shouldLoad({ ...online, hasMore: false }), false);
    assert.equal(shouldLoad({ ...online, youtube: true, page: 2 }), false);
});

test('a page in flight when a playlist opens is asked for again on Back', () => {
    assert.equal(resumePage({ loading: true, page: 3 }), 2);
});

test('nothing in flight keeps the page; first page never goes to 0', () => {
    assert.equal(resumePage({ loading: false, page: 3 }), 3);
    assert.equal(resumePage({ loading: true, page: 1 }), 1);
});

test('a next page that failed outright is asked for again; a partial or first-page failure is not', () => {
    const { retryPage } = require('../plugin/core/loadmore');
    assert.equal(retryPage({ reset: false, calls: 1, errors: 1, fresh: 0, page: 3 }), 2);
    assert.equal(retryPage({ reset: false, calls: 3, errors: 1, fresh: 10, page: 3 }), null);
    assert.equal(retryPage({ reset: true, calls: 1, errors: 1, fresh: 0, page: 1 }), null);
    assert.equal(retryPage({ reset: false, calls: 1, errors: 0, fresh: 0, page: 3 }), null);
});

test('Load more presses itself unless switched off, loading, finished, failed or fruitless', () => {
    const { shouldPress } = require('../plugin/core/loadmore');
    const shown = { setting: undefined, loading: false, hasMore: true, failed: false, fresh: true };
    assert.equal(shouldPress(shown), true);
    for (const off of [{ setting: false }, { loading: true }, { hasMore: false }, { failed: true }, { fresh: false }]) {
        assert.equal(shouldPress({ ...shown, ...off }), false, JSON.stringify(off));
    }
});
