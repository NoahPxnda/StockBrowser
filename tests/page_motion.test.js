const test = require('node:test');
const assert = require('node:assert');
const { pageMove, partDir, shouldRoll } = require('../plugin/core/motionplan.js');

const scopes = ['online', 'folders', 'disk', 'collections'];
const sw = (from, to, more) => pageMove({ on: true, row: 'scope', from, to, order: scopes, scope: from, ...more });

test('Scope slide follows the button order; Online and Library keep the Media type chips', () => {
    assert.deepStrictEqual(sw('online', 'folders'), { mode: 'push', dir: 1, parts: ['#resultsBar', '#mainRow', '#statusBar'] });
    for (const [a, b] of [['folders', 'disk'], ['disk', 'collections']]) assert.ok(sw(a, b).parts.includes('#kindChips'), `${a} to ${b}`);
    assert.strictEqual(sw('collections', 'online').dir, -1);
});

test('the Media type row always comes out from the Scope buttons; the rest follows the slide', () => {
    for (const [from, to] of [['online', 'disk'], ['folders', 'disk'], ['disk', 'collections'], ['disk', 'online']]) {
        const { dir, parts } = sw(from, to);
        for (const part of parts) assert.strictEqual(partDir(part, dir), part === '#kindChips' ? -1 : dir, `${from} to ${to}: ${part}`);
    }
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

test('a download that ends in the open Library reads its counts again', async () => {
    const app = require('node:fs').readFileSync(require('node:path').join(__dirname, '../plugin/js/app.js'), 'utf8').replace(/\r\n/g, '\n');
    const start = app.indexOf('    async function recountLibrary()');
    assert.ok(start > 0, 'recountLibrary exists');
    const src = app.slice(start, app.indexOf('\n    }\n', start) + 7);
    const run = async ({ site = 'folders', scrollTop = 0, n = 2 }) => {
        const log = [];
        const ctx = {
            state: { site, loading: false, reqId: 1, playerIndex: -1, libCounts: { n: 1 } }, editMode: false, listView: null, albumPanel: { key: null }, groupSel: new Set(),
            $: () => ({ scrollTop, clientHeight: 500 }), callsFor: () => ({ calls: [] }), fetchAnswers: async () => [{ response: { counts: { n } } }],
            keepPage: async () => log.push('keep'), runSearch: () => log.push('reload'), paintCrumb: () => log.push('numbers'),
        };
        await require('node:vm').runInNewContext(`${src}\nrecountLibrary()`, ctx);
        return log;
    };
    assert.deepEqual(await run({}), ['keep', 'reload']);
    assert.deepEqual(await run({ scrollTop: 900 }), ['numbers']); // scrolled down: your place stays
    assert.deepEqual(await run({ n: 1 }), []);                    // nothing new
    assert.deepEqual(await run({ site: 'all' }), []);
});
