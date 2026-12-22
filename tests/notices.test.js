const test = require('node:test');
const assert = require('node:assert');
const { createNoticeQueue } = require('../plugin/core/noticequeue');

test('notices: only the highest priority one shows; dismissing it shows the next', () => {
    const q = createNoticeQueue();
    q.set('update', { title: 'Update ready' });
    q.set('bot', { title: 'YouTube paused' });
    assert.strictEqual(q.current().id, 'bot');
    q.dismiss('bot');
    assert.strictEqual(q.current().id, 'update');
    q.set('bot', { title: 'YouTube paused' }); // a dismissed notice stays dismissed until it is cleared
    assert.strictEqual(q.current().id, 'update');
    q.set('bot', null); q.set('bot', { title: 'YouTube paused again' });
    assert.strictEqual(q.current().id, 'bot');
});

test('notices: order is bot, error, resolve, update, key; clearing the last one leaves nothing', () => {
    const q = createNoticeQueue();
    for (const id of ['key', 'error', 'update', 'resolve']) q.set(id, { title: id });
    const seen = [];
    while (q.current()) { seen.push(q.current().id); q.dismiss(q.current().id); }
    assert.deepStrictEqual(seen, ['error', 'resolve', 'update', 'key']);
    q.set('key', null);
    assert.strictEqual(q.current(), null);
});

test('notices: a notice with the same title after dismissal stays hidden, a changed one returns', () => {
    const q = createNoticeQueue();
    q.set('resolve', { title: 'Resolve is not connected' });
    q.dismiss('resolve');
    q.set('resolve', { title: 'Resolve is not connected' });
    assert.strictEqual(q.current(), null);
    q.set('resolve', { title: 'Resolve · no project open' });
    assert.strictEqual(q.current().id, 'resolve');
});
