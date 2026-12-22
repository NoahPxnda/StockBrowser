const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { withLock } = require('../plugin/core/reviewlock');
const { tempDir } = require('./helpers');

const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

test('waits for a lock that is released shortly after', () => {
    const file = path.join(tempDir(), 'store.lock');
    const script = `const fs=require('fs');fs.writeFileSync(${JSON.stringify(file)},String(process.pid));setTimeout(()=>{fs.unlinkSync(${JSON.stringify(file)});},300);`;
    const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' });
    try {
        for (let i = 0; i < 80 && !fs.existsSync(file); i++) sleep(25);
        assert.ok(fs.existsSync(file), 'holder never took the lock');
        assert.strictEqual(withLock(file, () => 'ran'), 'ran');
    } finally { child.kill(); }
});

test('gives up after the deadline when a live process keeps the lock', () => {
    const file = path.join(tempDir(), 'store.lock');
    fs.writeFileSync(file, String(process.pid));
    let called = false;
    try { assert.throws(() => withLock(file, () => { called = true; }, { waitMs: 100 }), /locked/); }
    finally { fs.rmSync(file, { force: true }); }
    assert.strictEqual(called, false);
});

test('takes over the lock of a dead process', () => {
    const file = path.join(tempDir(), 'store.lock');
    const dead = spawnSync(process.execPath, ['-e', 'process.stdout.write(String(process.pid))']);
    fs.writeFileSync(file, dead.stdout.toString());
    assert.strictEqual(withLock(file, () => 'ran'), 'ran');
});

test('waits out the EPERM Windows gives while a released lock is still being deleted', t => {
    const file = path.join(tempDir(), 'store.lock');
    const open = fs.openSync;
    let failures = 2;
    t.mock.method(fs, 'openSync', (...args) => {
        if (args[0] === file && failures-- > 0) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        return open(...args);
    });
    assert.strictEqual(withLock(file, () => 'ran'), 'ran');
});

test('takes over an old empty lock file left by a crash before the pid was written', () => {
    const file = path.join(tempDir(), 'store.lock');
    fs.writeFileSync(file, '');
    const old = (Date.now() - 60000) / 1000;
    fs.utimesSync(file, old, old);
    assert.strictEqual(withLock(file, () => 1, { waitMs: 200 }), 1);
});

test('takes over a very old lock even when its pid now belongs to a running program', () => {
    const file = path.join(tempDir(), 'store.lock');
    fs.writeFileSync(file, String(process.pid));
    const old = (Date.now() - 10 * 60000) / 1000;
    fs.utimesSync(file, old, old);
    assert.strictEqual(withLock(file, () => 'ran', { waitMs: 200 }), 'ran');
});
