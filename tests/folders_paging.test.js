const test = require('node:test');
const assert = require('node:assert/strict');
const { diskPage, DISK_PAGE } = require('../plugin/core/loadmore');

test('Folders shows 120 files per page and reports more until the end', () => {
    assert.equal(DISK_PAGE, 120);
    assert.deepEqual(diskPage(1760, 1), { from: 0, to: 120, hasMore: true });
    assert.deepEqual(diskPage(1760, 2), { from: 120, to: 240, hasMore: true });
    assert.deepEqual(diskPage(1760, 15), { from: 1680, to: 1760, hasMore: false });
    assert.deepEqual(diskPage(50, 1), { from: 0, to: 50, hasMore: false });
    assert.deepEqual(diskPage(0, 1), { from: 0, to: 0, hasMore: false });
});
