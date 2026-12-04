const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { DevLog } = require('../plugin/core/devlog');
const { MemoryMonitor } = require('../plugin/core/devmemory');
const { tempDir } = require('./helpers');

test('RAM samples persist process peaks and bounded view context without flooding idle logs', t => {
    const log = new DevLog(tempDir());
    t.after(() => log.close());
    let workingSetSize = 100 * 1024, peakWorkingSetSize = workingSetSize;
    const monitor = new MemoryMonitor(() => [
        { type: 'Browser', pid: 1, memory: { workingSetSize: 50 * 1024 } },
        { type: 'Tab', pid: 2, memory: { workingSetSize, peakWorkingSetSize, privateBytes: 120 * 1024 } },
    ], log);
    monitor.sample(0);
    monitor.sample(2000);
    monitor.updateView({ scope: 'disk', mediaKind: 'video', page: 2, scrolling: true, viewId: 7,
        rendererHeapMiB: 52, path: 'D:/private' }, 3000);
    monitor.sample(4000);
    peakWorkingSetSize += 64 * 1024; // A burst that already subsided by the next poll.
    monitor.sample(10000);
    workingSetSize += 64 * 1024;
    monitor.sample(12000);
    monitor.sample(14000);
    log.flush();
    const rows = fs.readFileSync(log.file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(rows.map(row => row.event), ['ram.sample', 'ram.sample', 'ram.spike', 'ram.spike']);
    assert.equal(rows[1].workingSetMiB, 150);
    assert.equal(rows[1].detail.scope, 'disk');
    assert.equal(rows[1].detail.viewId, 7);
    assert.equal(rows[1].detail.rendererHeapMiB, 52);
    assert.equal(rows[1].detail.scrolling, true);
    assert.ok(!JSON.stringify(rows).includes('D:/private'));
    assert.equal(rows[2].processes[1].peakWorkingSetMiB, 164);
    assert.equal(rows[2].processes[1].privateMiB, 120);
    assert.equal(rows[2].detail, undefined);
    assert.equal(rows[3].workingSetMiB, 214);
});

test('Folders omits the Pinned section until a pin resolves, then hides it on last unpin', () => {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const box = {}, ui = { pins: [] };
    const row = { path: 'fixture', name: 'fixture' };
    const paint = vm.runInNewContext(source.slice(source.indexOf('    function paintTreeRows('), source.indexOf('    function paintTree()'))
        + '\npaintTreeRows', { $: () => box, disk: { path: '', view: { tree: [row] } }, diskUi: () => ui,
        visibleRows: () => [row], rowOf: value => value === row.path ? row : null, dkey: x => x, escD: x => x,
        FOLDER_SVG: () => '', PIN_SVG: () => '', treeRowHtml: entry => entry.name });
    for (const pins of [[], ['missing'], ['fixture'], []]) {
        ui.pins = pins;
        paint();
        assert.equal(box.innerHTML.includes('<span>Pinned</span>'), pins.includes('fixture'));
        assert.match(box.innerHTML, /Your folders/);
    }
});

test('RAM guard fires once past the limit, then again only after a dip or the cooldown', () => {
    const { ramGuard } = require('../plugin/core/devmemory');
    let mib = 1000;
    const fired = [];
    const check = ramGuard(() => [{ memory: { privateBytes: mib * 1024 } }], v => fired.push(v), { limitMiB: 1500, cooldownMs: 1000 });
    check(0);
    mib = 1600; check(1); check(2);
    assert.deepEqual(fired, [1600]);
    check(2000);
    assert.equal(fired.length, 2, 'cooldown passed');
    mib = 900; check(2001); mib = 1700; check(2002);
    assert.equal(fired.length, 3, 'back over after a dip');
});
