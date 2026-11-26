const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8').replace(/\r\n/g, '\n'); // CRLF checkouts
// The start-up block of init(): everything that fetches before the first paint.
const src = app.slice(app.indexOf('    async function init()'), app.indexOf('        buildTabs();\n        syncControls();'));

test('init asks for collections while the state is still loading', async () => {
    const calls = [];
    let release;
    const api = {
        state: () => { calls.push('state'); return new Promise(r => { release = () => r({ settings: { lastCollection: 'b' }, sources: [], resolve: {} }); }); },
        collections: () => { calls.push('collections'); return Promise.resolve([{ id: 'a' }, { id: 'b' }]); },
    };
    const state = {};
    const noop = () => {};
    const context = { api, state, DEFAULT_FILTERS: {}, SITE_LABEL: {}, paintHelp: noop, paintAppearance: noop, offerRestore: noop,
        beginSearchSession: noop, toast: e => { throw new Error(e); }, performance: { now: () => 0 }, startupMark: noop };
    vm.createContext(context);
    vm.runInContext(`${src}
    }
    globalThis.run = init;`, context);
    const done = context.run();
    await new Promise(r => setImmediate(r));
    assert.deepEqual(calls, ['state', 'collections']);
    release();
    await done;
    assert.equal(state.collection, 'b');
});
