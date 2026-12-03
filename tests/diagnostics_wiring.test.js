const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { DevLog } = require('../plugin/core/devlog');
const { tempDir } = require('./helpers');
const source = file => fs.readFileSync(path.join(__dirname, '../plugin', file), 'utf8');

function mainHandlers(t, memoryMonitor = null) {
    const dir = tempDir('diagnostics-wiring-');
    const devlog = new DevLog(dir);
    t.after(() => { devlog.close(); fs.rmSync(dir, { recursive: true, force: true }); });
    const handlers = new Map(), listeners = new Map(), opened = [];
    const webContents = { mainFrame: {} };
    const code = source('main.js');
    const pluginRequire = require('node:module').createRequire(path.join(__dirname, '../plugin/main.js'));
    const context = { devlog, memoryMonitor, SOURCES: { pexels: {} }, fs, path, AbortController, require: id => id.startsWith('./core/ipc/') ? { register: () => ({}) } : pluginRequire(id), setCategory() {}, downloadPlaylist() {}, openPlaylist() {}, mainWindow: { webContents }, shell: { openPath: async file => { opened.push(file); return ''; } },
        clipboard: { writeText() { const error = new TypeError('private caller detail'); error.stack = `TypeError: private\n    at copy (${path.join(__dirname, '../plugin/main.js')}:600:4)`; throw error; } },
        ipcMain: { handle: (channel, fn) => handlers.set(channel, fn), on: (channel, fn) => listeners.set(channel, fn) } };
    // main.js wiring names many app objects these handlers never touch; unknown names read as undefined.
    const sandbox = vm.createContext(new Proxy(context, { has: () => true, get: (t, k) => k in t ? t[k] : globalThis[k] }));
    vm.runInContext(code.slice(code.indexOf('function wrap('), code.indexOf('let fallbackIcon')), sandbox);
    vm.runInContext('registerHandlers()', sandbox);
    return { devlog, dir, handlers, listeners, opened, webContents };
}

test('IPC preserves failed result and links retained stack to operation', async t => {
    const f = mainHandlers(t);
    const result = await f.handlers.get('stock:copyText')({}, 'private');
    assert.equal(result.ok, false);
    assert.equal(result.error, 'private caller detail');
    f.devlog.flush(true);
    const report = JSON.parse(fs.readFileSync(f.devlog.latestReport(), 'utf8'));
    const incident = report.incidents.find(row => row.event === 'stock:copyText');
    assert.ok(incident.operationId);
    assert.match(incident.stack, /main.js:600:4/);
});

test('renderer diagnostics reject other windows and frames, keep vetted structured stack', t => {
    const f = mainHandlers(t), calls = [];
    f.devlog.renderer = payload => calls.push(payload);
    const log = f.listeners.get('stock:log');
    const payload = { kind: 'rejection', message: 'secret', stack: 'x'.repeat(30000), unexpected: 'private' };
    log({ sender: {}, senderFrame: {} }, payload);
    log({ sender: f.webContents, senderFrame: {} }, payload);
    assert.equal(calls.length, 0);
    log({ sender: f.webContents, senderFrame: f.webContents.mainFrame }, payload);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].kind, 'rejection');
    assert.equal(calls[0].stack.length, 24000);
    assert.equal(calls[0].unexpected, undefined);
});

test('diagnostics status and report action use logger path only and surface missing report', async t => {
    const f = mainHandlers(t);
    const status = await f.handlers.get('stock:diagnosticsStatus')({});
    assert.equal(status.ok, true);
    assert.equal(status.value.dir, f.dir);
    f.devlog.storageError = 'EACCES';
    assert.equal((await f.handlers.get('stock:diagnosticsStatus')({})).value.recording, false);
    f.devlog.storageError = null;
    assert.equal((await f.handlers.get('stock:openReport')({}, 'attacker-path')).ok, false);
    f.devlog.error('app', 'incident', { event: 'app.failed' });
    await f.handlers.get('stock:openReport')({}, 'attacker-path');
    assert.equal(f.opened.length, 1);
    assert.equal(path.dirname(f.opened[0]), f.dir);
});

test('RAM view telemetry is dev-only, with frame and provider validation', t => {
    const views = [], dev = mainHandlers(t, { updateView: view => views.push(view) }), release = mainHandlers(t);
    for (const f of [dev, release]) {
        const log = f.listeners.get('stock:log');
        const payload = { kind: 'ram.view', scope: 'online', provider: 'pexels' };
        log({ sender: f.webContents, senderFrame: {} }, payload);
        log({ sender: f.webContents, senderFrame: f.webContents.mainFrame }, payload);
        log({ sender: f.webContents, senderFrame: f.webContents.mainFrame }, { ...payload, provider: 'private' });
    }
    assert.deepEqual(views.map(view => view.provider), ['pexels', undefined]);
});

test('preload bounds structured diagnostics and exposes fixed report/status channels', async () => {
    let api;
    const sent = [], invoked = [];
    vm.runInNewContext(source('preload.js'), { process: { platform: 'win32', getHeapStatistics: () => ({ usedHeapSize: 24 * 1024 }), getBlinkMemoryInfo: () => ({ allocated: 8 * 1024 }) }, require: () => ({ contextBridge: { exposeInMainWorld: (name, value) => { api = value; } },
        ipcRenderer: { send: (...args) => sent.push(args), invoke: async (...args) => { invoked.push(args); return { ok: true, value: 'ok' }; } } }) });
    api.rendererError({ kind: 'error', message: 'x'.repeat(2000), stack: 's'.repeat(40000), private: 'hidden' });
    assert.equal(sent[0][0], 'stock:log');
    assert.equal(sent[0][1].message.length, 800);
    assert.equal(sent[0][1].stack.length, 24000);
    assert.equal(sent[0][1].private, undefined);
    api.ramView({ scope: 'online', scrolling: true });
    assert.deepEqual({ ...sent[1][1] }, { kind: 'ram.view', scope: 'online', scrolling: true, rendererHeapMiB: 24, blinkMiB: 8 });
    await api.openReport('attacker-path');
    await api.diagnosticsStatus();
    assert.deepEqual(invoked.map(args => Array.from(args)), [['stock:openReport'], ['stock:diagnosticsStatus']]);
});

test('renderer installs diagnostics listeners before startup work', () => {
    const code = source('js/app.js'), listeners = new Map(), records = [];
    const prefix = code.slice(0, code.indexOf('    const SITE_LABEL')) + '\n})();';
    vm.runInNewContext(prefix, { window: { stockAPI: { rendererError: value => records.push(value) }, addEventListener: (name, fn) => listeners.set(name, fn) }, document: {} });
    listeners.get('error')({ message: 'boom', error: { stack: 'at js/app.js:1:2' } });
    listeners.get('unhandledrejection')({ reason: { stack: 'at js/app.js:3:4' } });
    assert.equal(records[0].kind, 'error');
    assert.equal(records[1].kind, 'rejection');
    assert.equal(records[1].stack, 'at js/app.js:3:4');
});
