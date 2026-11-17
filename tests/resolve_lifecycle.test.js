const test = require('node:test');
const assert = require('node:assert/strict');
const { isRestoreLaunch, findResolve, applyResolveLifecycle, holdsWindow } = require('../plugin/core/resolvelife');

const chain = { 10: { name: 'electron.exe', parentPid: 20, startMs: 0 }, 20: { name: 'helper.exe', parentPid: 30, startMs: 0 }, 30: { name: 'Resolve.exe', parentPid: 1, startMs: 1000 } };
const list = async pid => chain[pid] || null;

test('189: a launch within 30 s of Resolve starting is a restore', () => {
    assert.equal(isRestoreLaunch({ resolveStartMs: 0, selfStartMs: 5000 }), true);
    assert.equal(isRestoreLaunch({ resolveStartMs: 0, selfStartMs: 60000 }), false);
});

test('189: findResolve walks child, helper, Resolve and fails soft', async () => {
    assert.deepEqual(await findResolve(10, list), { pid: 30, startMs: 1000 });
    assert.equal(await findResolve(10, async () => { throw Error('x'); }), null);
    assert.equal(await findResolve(10, async () => ({ name: 'a.exe', parentPid: 10, startMs: 0 })), null);
});

function run(over) {
    const out = { quit: 0, logs: [], tick: null };
    const get = k => ({ openWithResolve: true, quitWithResolve: false, ...over.settings })[k];
    const p = applyResolveLifecycle({ platform: 'win32', inResolve: true, get, list, selfPid: 10, selfStartMs: 4000, quit: () => out.quit++, log: m => out.logs.push(m),
        every: fn => { out.tick = fn; return { unref() {} }; }, ...over });
    return p.then(r => { out.r = r; return out; });
}

test('189: Open with Resolve off quits a restore launch only', async () => {
    let o = await run({ settings: { openWithResolve: false } });
    assert.deepEqual([o.r, o.quit, o.logs], [true, 1, ['resolve.restoreSkipped']]);
    o = await run({ settings: { openWithResolve: false }, selfStartMs: 90000 });
    assert.deepEqual([o.r, o.quit], [false, 0]);
    o = await run({ settings: { openWithResolve: false }, inResolve: false });
    assert.deepEqual([o.r, o.quit], [false, 0]);
    o = await run({ settings: { openWithResolve: false }, platform: 'linux' });
    assert.equal(o.quit, 0);
    o = await run({});
    assert.equal(o.quit, 0, 'default keeps today\'s behaviour');
});

test('189: Close when Resolve closes quits once Resolve is gone', async () => {
    let up = true;
    const o = await run({ settings: { quitWithResolve: true }, isAlive: () => up });
    o.tick(); assert.equal(o.quit, 0);
    up = false; o.tick(); assert.equal(o.quit, 1);
    const off = await run({});
    assert.equal(off.tick, null);
});

test('189: defaults keep today\'s behaviour', () => {
    const { DEFAULTS } = require('../plugin/core/settings');
    assert.equal(DEFAULTS.openWithResolve, true);
    assert.equal(DEFAULTS.quitWithResolve, false);
});

test('162: only the opt-out of reopening holds the window back for the slow Resolve check', () => {
    assert.equal(holdsWindow(k => ({ openWithResolve: true, quitWithResolve: true })[k]), false);
    assert.equal(holdsWindow(() => undefined), false);
    assert.equal(holdsWindow(k => ({ openWithResolve: false })[k]), true);
});
