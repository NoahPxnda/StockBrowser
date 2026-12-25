// Chunk 331: pieces of main.js and app.js that live inside closures, run alone with fakes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = f => fs.readFileSync(path.join(__dirname, '..', 'plugin', f), 'utf8').replace(/\r\n/g, '\n');
const main = read('main.js'), app = read('js/app.js');
const cut = (src, from, to) => {
    const a = src.indexOf(from), b = src.indexOf(to, a);
    assert.ok(a >= 0 && b > a, `not found: ${from} .. ${to}`);
    return src.slice(a, b);
};
const tick = () => new Promise(r => setImmediate(r));

test('restart runs the quit cleanup exactly once', async () => {
    const calls = [];
    const note = name => () => calls.push(name);
    const context = {
        setImmediate, askBeforeLeaving: () => false, app: { relaunch: note('relaunch'), exit: note('exit') },
        devlog: { info() {}, close: note('log') }, memoryMonitor: null, ytdlp: { killAll: note('ytdlp') },
        previewCache: { clear: note('previews') }, localMedia: { flushTags: note('tags'), flushFps: note('fps') }, library: { flushTouches: note('touches') },
        require: () => ({ killAll: note('kill'), flush: note('index') }), WorkflowIntegration: null, bridge: {},
        ...require('../plugin/core/restart'), process: { argv: [] }, // not opened by Resolve
    };
    vm.runInNewContext(cut(main, 'let cleanedUp', 'function registerHandlers') + '\nrestartApp(); globalThis.quit = cleanup;', context);
    await tick();
    await tick();
    context.quit(); // will-quit after it: nothing runs twice
    assert.deepEqual(calls, ['relaunch', 'kill', 'kill', 'ytdlp', 'previews', 'tags', 'fps', 'touches', 'index', 'log', 'exit']);
    // Not before-quit: a window that cancels the close (unsaved Edit library changes) would leave the panel half shut down.
    assert.match(main, /app\.on\('will-quit', cleanup\)/);
    assert.doesNotMatch(main, /'before-quit'/);
});

test('importing a setup forgets cached search results', async () => {
    let handler, cleared = 0;
    vm.runInNewContext(cut(main, "ipcMain.handle('stock:importSetup'", '    // Cancel a running download'), {
        ipcMain: { handle: (_, fn) => { handler = fn; } }, wrap: fn => fn, mainWindow: null,
        dialog: { showOpenDialog: async () => ({ filePaths: ['setup.json'] }), showMessageBox: async () => ({ response: 0 }) },
        fs: { readFileSync: () => '' }, readSetup: () => ({}), previewSetup: () => ({ preferences: {}, folders: {}, detail: '' }),
        settings: { all: () => ({}), update: () => ({}) }, afterSettingsChange() {}, searcher: { cache: { clear: () => cleared++ } },
    });
    await handler();
    assert.equal(cleared, 1);
});

test('an empty waveform answer is asked again, a real one is kept', async () => {
    let asked = 0, answer = null;
    const api = { localWave: async () => { asked++; return answer; }, previewWave() {}, previewLevel() {} };
    const { backgroundWave } = new Function('api', 'answerBytes', 'capSize',
        `${cut(app, 'const bgWaves', '// Which audio the panel can read')}; return { backgroundWave };`)(api, new WeakMap(), () => {});
    assert.equal(await backgroundWave({ key: 'k' }, 'local'), null);
    answer = { peaks: [1] };
    assert.equal(await backgroundWave({ key: 'k' }, 'local'), answer);
    await backgroundWave({ key: 'k' }, 'local');
    assert.equal(asked, 2);
});

test('the memory guard keeps the page on screen and rebuilds only a hidden panel', () => {
    let trim, searches = 0, cleared = 0;
    const cache = () => ({ clear: () => cleared++ });
    const context = {
        api: { onTrimMemory: fn => { trim = fn; } }, albumPrep: cache(), streams: cache(), videoStreams: cache(), bgWaves: cache(),
        levelsKnown: cache(), measured: cache(), inlineCache: cache(), readyPages: cache(), window: { PreviewLevel: cache() },
        state: { playerIndex: -1, editing: null }, editMode: false, document: { hidden: false }, runSearch: () => searches++,
    };
    vm.runInNewContext(cut(app, 'if (api.onTrimMemory)', '// Converted files this project uses'), context);
    trim();
    assert.equal(searches, 0);
    assert.equal(cleared, 9);
    context.document.hidden = true;
    trim();
    assert.equal(searches, 1);
});

test('Resolve is not polled while the panel is hidden, and once when it is shown', async () => {
    let asked = 0, shown;
    const context = {
        state: { inResolve: true, resolve: {} }, api: { resolveStatus: async () => { asked++; return {}; } },
        offerRestore() {}, destinationChanged: () => false, applyFlags: async () => {},
        document: { hidden: true, addEventListener: (_, fn) => { shown = fn; } },
    };
    vm.runInNewContext(cut(app, '// One check at a time', '// ---------- start ----------') + '\nglobalThis.poll = pollResolve;', context);
    await context.poll();
    shown();
    assert.equal(asked, 0);
    context.document.hidden = false;
    shown();
    await tick();
    assert.equal(asked, 1);
});
