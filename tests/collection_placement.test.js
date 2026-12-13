const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
const section = (start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

function panel({ fail, cancel } = {}) {
    const keys = ['Red', 'Blue', 'Gold'];
    const collection = { id: 'c', name: 'Sequence', keys };
    const destination = { connected: true, projectId: 'p1', timelineId: 'a' };
    const state = { collections: [collection], collection: 'c', resolve: destination, busy: new Map(),
        items: keys.map(key => ({ key, title: key })) };
    const calls = [];
    const ctx = {
        state, calls, toasts: [], icon() {}, h: (_, attrs) => attrs, repaint() {}, pollResolve() {},
        $: id => id === '#collActions .primary' ? ctx.button : {
            replaceChildren(button) { if (id === '#collActions') ctx.button = button; },
        },
        showEmpty(title) { ctx.empty = title; }, toast(msg) { ctx.toasts.push(msg); },
        showNotices(errors) { ctx.notice = errors[0].message; },
        withPart: (_, opts) => opts,
        api: {
            resolveStatus: async () => destination,
            async addToTimeline(key, opts) {
                calls.push(key);
                assert.equal(opts.destination, destination);
                assert.equal(opts.sequence, true);
                if (key === fail) throw new Error('Fixture offline');
                return { cancelled: key === cancel, destination, trackType: 'video', track: 2 };
            },
        },
    };
    vm.runInNewContext([
        section('function currentCollection(', '\n'),
        section('function keepTracks(', '\n'),
        section('function destinationChanged(', 'async function doAction('),
        section('let addAllRunning', 'function startNewCollection('),
        section('function showCollectionsEmpty(', '// ---------- credits'),
    ].join('\n'), ctx);
    ctx.paintCollBar();
    return ctx;
}

test('Collection distinguishes zero matches from empty and enables Add all only for shown clips', () => {
    const p = panel();
    const clips = p.state.items;
    p.state.collKind = 'audio';
    p.state.items = [];
    p.syncAddAll();
    p.showCollectionsEmpty();
    assert.equal(p.empty, 'No matches');
    assert.equal(p.button.disabled, true);
    p.state.collKind = '';
    p.state.items = [{ playlist: true }];
    p.syncAddAll();
    assert.equal(p.button.disabled, true);
    p.state.items = clips;
    p.syncAddAll();
    assert.equal(p.button.disabled, false);
    p.state.items = [];
    p.state.collections[0].keys = [];
    p.showCollectionsEmpty();
    assert.equal(p.empty, 'Nothing in this collection yet');
});

for (const [fail, expected, summary] of [
    ['Red', ['Red'], '0 added, 1 failed, 2 skipped'],
    ['Blue', ['Red', 'Blue', 'Gold'], '2 added, 1 failed, 0 skipped'],
]) {
    test('Collection reports placement counts when ' + fail + ' fails', async () => {
        const p = panel({ fail });
        await p.button.onclick();
        assert.deepEqual(p.calls, expected);
        assert.ok(p.notice.includes(summary), p.notice);
        assert.ok(p.notice.includes(fail + ' (Fixture offline)'));
        assert.equal(p.button.disabled, false);
    });
}

test('Collection cancellation stops placement and counts unplaced clips as skipped', async () => {
    const p = panel({ cancel: 'Blue' });
    await p.button.onclick();
    assert.deepEqual(p.calls, ['Red', 'Blue']);
    assert.match(p.toasts.at(-2), /cancelled.*files kept/i);
    assert.equal(p.toasts.at(-1), '1 added, 0 failed, 2 skipped.');
    assert.equal(p.state.busy.size, 0);
    assert.equal(p.button.disabled, false);
});

test('Collection places shown clips in order, ignoring playlists', async () => {
    const p = panel();
    p.state.items.splice(1, 0, { playlist: true });
    await p.button.onclick();
    assert.deepEqual(p.calls, ['Red', 'Blue', 'Gold']);
    assert.match(p.toasts.at(-1), /Added 3 clips one after another/);
});
