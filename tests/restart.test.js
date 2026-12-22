// Restart inside Resolve closes the panel (Resolve refuses one that relaunched itself); outside it relaunches.
const test = require('node:test');
const assert = require('node:assert/strict');
const { openedByResolve, restart } = require('../plugin/core/restart');

async function run(options, answer = 0) {
    const log = [];
    const done = await restart({ ...options, ask: async box => { log.push(box.buttons.join('/')); return answer; }, relaunch: () => log.push('relaunch'), exit: () => log.push('exit') });
    return [done, ...log];
}

test('Resolve starts the panel with its plugin id', () => {
    assert.equal(openedByResolve(['electron.exe', 'main.js', '--plugin-id=com.noahp.stockbrowser']), true);
    assert.equal(openedByResolve(['electron.exe', 'plugin']), false);
});
test('outside Resolve the panel relaunches without asking', async () => assert.deepEqual(await run({ inResolve: false }), [true, 'relaunch', 'exit']));
test('inside Resolve it closes after a yes and never relaunches', async () => assert.deepEqual(await run({ inResolve: true }), [true, 'Close/Cancel', 'exit']));
test('Cancel keeps the panel open', async () => assert.deepEqual(await run({ inResolve: true }, 1), [false, 'Close/Cancel']));
test('after a reset it always closes', async () => assert.deepEqual(await run({ inResolve: true, reset: true }, 0), [true, 'Close', 'exit']));
