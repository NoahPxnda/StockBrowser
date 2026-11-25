const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const src = fs.readFileSync(require.resolve('../plugin/js/playback.js'), 'utf8');

function load(sizeOf = () => 10) {
    const revoked = [];
    let n = 0;
    const window = { stockAPI: { previewBytes: async key => new Uint8Array(sizeOf(key)) } };
    const ctx = { window, Blob: class {}, URL: { createObjectURL: () => `blob:${++n}`, revokeObjectURL: u => revoked.push(u) } };
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    return { level: window.PreviewLevel, revoked };
}

test('evicted preview tells the caller so no revoked URL stays remembered', async () => {
    const { level, revoked } = load();
    const evicted = [];
    level.onEvict = id => evicted.push(id);
    const first = await level.prepareGiven('k0', 'preview', 0);
    for (let i = 1; i <= 40; i++) await level.prepareGiven(`k${i}`, 'preview', 0);
    await new Promise(r => setImmediate(r));
    assert.deepEqual(evicted, ['k0|preview|given']);
    assert.deepEqual(revoked, [first.url]);
});

test('cache is capped by bytes, not just by count', async () => {
    const { level, revoked } = load(() => 30 * 1024 * 1024);
    for (let i = 0; i < 7; i++) await level.prepareGiven(`k${i}`, 'local', 0);
    await new Promise(r => setImmediate(r));
    assert.equal(revoked.length, 2, '7 x 30 MB over 150 MB drops the two oldest');
});

test('attach disconnects every node when the element empties', () => {
    const calls = [];
    const node = name => ({ name, connect(n) { return n; }, disconnect() { calls.push(name); }, gain: {}, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} });
    const window = {};
    const ctx = {
        window, Blob: class {}, URL: {},
        AudioContext: class { constructor() { this.state = 'running'; this.destination = {}; }
            createMediaElementSource() { return node('src'); } createGain() { return node('gain'); } createDynamicsCompressor() { return node('lim'); } },
    };
    vm.createContext(ctx);
    vm.runInContext(src, ctx);
    let onEmptied;
    window.PreviewLevel.attach({ addEventListener: (_, f) => { onEmptied = f; } }, 0);
    onEmptied();
    assert.deepEqual(calls, ['src', 'gain', 'lim']);
});
