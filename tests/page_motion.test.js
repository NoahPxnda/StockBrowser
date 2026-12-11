const test = require('node:test');
const assert = require('node:assert');
const { pageMove, shouldRoll } = require('../plugin/core/motionplan.js');

const scopes = ['online', 'folders', 'disk', 'collections'];
const sw = (from, to, more) => pageMove({ on: true, row: 'scope', from, to, order: scopes, scope: from, ...more });

test('Scope slide follows the button order; Online and Library keep the Media type chips', () => {
    assert.deepStrictEqual(sw('online', 'folders'), { mode: 'push', dir: 1, parts: ['#resultsBar', '#mainRow', '#statusBar'] });
    for (const [a, b] of [['folders', 'disk'], ['disk', 'collections']]) assert.ok(sw(a, b).parts.includes('#kindChips'), `${a} to ${b}`);
    assert.strictEqual(sw('collections', 'online').dir, -1);
});

test('Site tab and Media type nudge only the grid and footer; not in Folders', () => {
    const site = { on: true, row: 'site', from: 'all', to: 'pexels', order: ['all', 'pexels'], scope: 'online' };
    assert.deepStrictEqual(pageMove(site), { mode: 'nudge', dir: 1, parts: ['#mainRow', '#statusBar'] });
    assert.strictEqual(pageMove({ ...site, row: 'kind', scope: 'disk' }), null);
    for (const off of [{ to: 'all' }, { on: false }, { editMode: true }, { playerOpen: true }]) assert.strictEqual(pageMove({ ...site, ...off }), null, JSON.stringify(off));
});

test('numbers roll only when a shown number changes in the same view', () => {
    const roll = more => shouldRoll({ before: '120 clips', after: '2,400 clips', sliding: false, sinceMs: 500, ...more });
    assert.strictEqual(roll(), true);
    assert.strictEqual(roll({ before: '' }), false);
    assert.strictEqual(roll({ sliding: true }), false);
    assert.strictEqual(roll({ viewBefore: 'video', viewAfter: 'video' }), true);
    assert.strictEqual(roll({ viewBefore: 'video', viewAfter: 'image' }), false);
    assert.strictEqual(roll({ viewBefore: '', viewAfter: '' }), false); // Library counts not exact yet
    assert.strictEqual(roll({ sinceMs: 80 }), false);
});
