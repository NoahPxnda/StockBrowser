const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const app = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8').replace(/\r\n/g, '\n');

function fixture() {
    const src = app.slice(app.indexOf('    function albumPreparation('), app.indexOf('    const albumPrep ='));
    const calls = [], timers = new Map(), idle = [];
    let active = false;
    const ctx = {
        setTimeout(fn) { timers.set(fn, fn); return fn; }, clearTimeout(fn) { timers.delete(fn); },
        requestIdleCallback(fn) { idle.push(fn); },
    };
    const create = vm.runInNewContext(src + '\nalbumPreparation', ctx);
    const prep = create(async key => { calls.push(key); }, () => active, () => ['visible', 'other', 'visible']);
    const tick = async () => {
        for (const fn of [...timers.keys()]) { timers.delete(fn); fn(); }
        await idle.shift()?.();
    };
    return { calls, prep, tick, busy: value => { active = value; } };
}

test('Music waits for idle, yields to activity and prepares albums in priority order just once', async () => {
    const { prep, calls, tick, busy } = fixture();
    prep.schedule(); prep.schedule();
    assert.deepEqual(calls, []);
    busy(true);
    await tick();
    assert.deepEqual(calls, []);
    busy(false);
    await tick();
    assert.deepEqual(calls, ['visible']);
    await tick(); await tick(); prep.schedule(); await tick();
    assert.deepEqual(calls, ['visible', 'other']);
    prep.clear();
    assert.deepEqual(calls, ['visible', 'other', null]);
});

test('leaving Music cancels pending work and the next visit starts fresh', async () => {
    const { prep, calls, tick } = fixture();
    prep.schedule(); prep.clear(); await tick();
    assert.deepEqual(calls, []);
    prep.schedule(); await tick(); prep.clear(); await tick();
    assert.deepEqual(calls, ['visible', null]);
    prep.schedule(); await tick();
    assert.deepEqual(calls, ['visible', null, 'visible']);
});

test('a direct click takes precedence over queued work for that album', async () => {
    const { prep, calls, tick } = fixture();
    prep.schedule(); await tick();
    prep.opened('other'); await tick();
    assert.deepEqual(calls, ['visible']);
});

test('scrolling during a pending preparation rechecks priority without losing the queue', async () => {
    const { prep, calls, tick } = fixture();
    prep.schedule();
    const pending = tick();
    prep.moved();
    await pending;
    await tick();
    assert.deepEqual(calls, ['visible', 'other']);
});

test('late tags wait for active playback or a hovered row and cannot update a replacement album', () => {
    const start = app.indexOf('    function settleAlbumRows(');
    const pending = [], updated = [], state = { playerIndex: 2 }, albumPanel = { req: 1 };
    let hovered = true;
    const body = { matches: () => hovered };
    const settle = vm.runInNewContext(app.slice(start, app.indexOf('\n    }\n', start) + 7) + '\nsettleAlbumRows', {
        state, albumPanel, setTimeout: fn => pending.push(fn), updateAlbumRows: () => updated.push(true),
    });
    settle(1, body, [], []);
    assert.equal(updated.length, 0);
    state.playerIndex = -1;
    pending.shift()();
    assert.equal(updated.length, 0);
    hovered = false;
    pending.shift()();
    assert.equal(updated.length, 1);
    hovered = true;
    settle(1, body, [], []);
    albumPanel.req++;
    hovered = false;
    pending.shift()();
    assert.equal(updated.length, 1);
});

test('late disc tags reorder existing rows without discarding waveform state or touching a replacement album', () => {
    const start = app.indexOf('    function updateAlbumRows(');
    const members = [{ key: 'b', duration: 12 }, { key: 'a', duration: 7 }];
    const state = { items: [{ key: 'album' }, ...members, { key: 'other' }] };
    const facts = {};
    const rows = members.map(({ key }) => {
        const fields = { '.nm': {}, '.no': {} };
        return { dataset: { key }, querySelector: s => fields[s] };
    });
    const body = {
        children: [...rows],
        querySelectorAll: selector => selector === '.strk' ? rows : [],
        insertBefore(node, ref) {
            this.children = this.children.filter(n => n !== node);
            this.children.splice(ref ? this.children.indexOf(ref) : this.children.length, 0, node);
        },
    };
    const update = vm.runInNewContext(app.slice(start, app.indexOf('\n    }\n', start) + 7) + '\nupdateAlbumRows', {
        state, $: () => facts, h: (_, attrs) => attrs, LV: require('../plugin/core/libraryview'),
        cardTitle: m => m.title, trackWord: n => n + ' tracks',
    });
    const details = [{ key: 'a', title: 'First', divider: 'Disc A' }, { key: 'b', title: 'Second', divider: 'Disc B' }];
    update(body, members, details);
    assert.deepEqual(state.items.map(m => m.key), ['album', 'a', 'b', 'other']);
    assert.equal(state.items[1].duration, 7);
    assert.equal(body.children[1], rows[1]);
    assert.equal(body.children[3], rows[0]);
    assert.equal(rows[1].querySelector('.nm').textContent, 'First');
    assert.equal(rows[0].querySelector('.no').textContent, '1');
    assert.equal(facts.textContent, '2 discs · 2 tracks');
    state.items = [{ key: 'replacement' }];
    update(body, members, details);
    assert.deepEqual(state.items, [{ key: 'replacement' }]);
});
