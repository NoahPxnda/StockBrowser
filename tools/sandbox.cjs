// Runs the real panel against a throwaway copy of your library data, with a localhost control API for test scripts and agents.
// The copy holds settings (without keys), organization, index, tags, covers, caches and the folder index. Media files stay where
// they are; file writes, moves and deletes outside the sandbox folder (child processes excepted) are refused.
//
// Run: npx electron tools/sandbox.cjs --dir <folder> [--port 9301] [--fresh]
//   --dir    where the copy lives (made on first run; --fresh replaces it with a new copy)
//   --port   control API port on 127.0.0.1
//
// API (all JSON unless noted):
//   GET  /health                         { ok, ready, visible }
//   POST /eval      body: JS expression   { value } | { error }   (awaited; runs in the panel page)
//   POST /cdp       { method, params }    raw Chrome DevTools Protocol result (Accessibility.*, Input.*, Emulation.* ...)
//   POST /key       { key, mods: ['control','shift','alt'] }      real key press (keyDown, char, keyUp)
//   POST /type      { text }                                      types text into the focused field
//   POST /mouse     { type: 'click'|'down'|'up'|'move'|'dblclick'|'context'|'wheel', x, y, mods, dy }
//   POST /drag      { from: [x, y], to: [x, y], steps, mods, hold }   pointer drag with real mouse events
//   POST /resize    { w, h }                                      content size in px
//   GET  /shot?path=<file.png>[&x=&y=&w=&h=]                      writes a PNG of the page
//   GET  /console?since=<n>                                       console messages, page errors and crashes since index n
//   POST /mainprof { action: 'start'|'stop' }  main-process CPU profile; stop returns the top self-time functions
//   GET  /ipc                             main-process time per IPC handler call since the last read
//   POST /reload                                                  reloads the panel
//   POST /quit
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { app, shell, ipcMain } = require('electron');

// No Resolve here: the real module spends ~300 ms per call failing to connect, which Resolve itself never does.
const Module = require('module'), loadModule = Module._load;
Module._load = function (request, ...rest) { return /WorkflowIntegration\.node$/.test(request) ? { Initialize: () => false, CleanUp() {} } : loadModule.call(this, request, ...rest); };

const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : fallback; };
const dir = path.resolve(arg('dir', ''));
const port = Number(arg('port', 9301));
if (!arg('dir')) { console.error('--dir <folder> is required'); process.exit(2); }

const realData = path.join(process.env.APPDATA, 'StockBrowser');
const realUser = path.join(process.env.APPDATA, 'stock-browser');
const realCache = path.join(process.env.LOCALAPPDATA, 'StockBrowser', 'cache');
for (const real of [realData, realUser, realCache]) {
    if ((dir + path.sep).toLowerCase().startsWith((real + path.sep).toLowerCase())) { console.error('--dir must be outside the real data folders'); process.exit(2); }
}

const data = path.join(dir, 'appdata', 'StockBrowser');
const userData = path.join(dir, 'userdata');
if (process.argv.includes('--fresh')) fs.rmSync(dir, { recursive: true, force: true });
if (!fs.existsSync(path.join(data, 'settings.json'))) {
    // Backups and reset leftovers are not needed to run, so they stay out of the copy.
    const skip = /^(Library reset backup|organization\.before-)|\.reset-/;
    fs.cpSync(realData, data, { recursive: true, filter: src => !skip.test(path.basename(src)) });
    // A settings file outside the default place keeps its cache next to it (core/appdirs.js cacheDir).
    if (fs.existsSync(realCache)) fs.cpSync(realCache, path.join(data, 'cache'), { recursive: true });
    fs.mkdirSync(userData, { recursive: true });
    for (const name of ['folder-index.json', 'music-info.json', 'covers', 'Local Storage', 'Preferences']) {
        const from = path.join(realUser, name);
        if (fs.existsSync(from)) fs.cpSync(from, path.join(userData, name), { recursive: true });
    }
    // Never sweep converted copies or check for updates from a sandbox.
    const file = path.join(data, 'settings.json');
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const k of Object.keys(s)) if (/(Key|Token|Subscription)$/.test(k) || k === 'aiKeys' || k === 'freesoundClientId') delete s[k]; // no sign-ins in the copy
    Object.assign(s, { cleanConverted: false, updateChecks: false, updateFeed: '', alwaysOnTop: false });
    fs.writeFileSync(file, JSON.stringify(s, null, 2));
}

process.env.APPDATA = path.join(dir, 'appdata');
process.env.LOCALAPPDATA = path.join(dir, 'local');
app.setPath('appData', process.env.APPDATA);
app.setPath('userData', userData);

let win = null, mainSession = null;
const events = [];
// Every write, move or delete outside the sandbox folder (and the temp folder) fails and is listed in /console as "blocked".
const inside = file => {
    const at = path.resolve(String(file instanceof URL ? require('url').fileURLToPath(file) : file)).toLowerCase() + path.sep;
    return [dir, process.env.TEMP || os.tmpdir()].some(root => at.startsWith(path.resolve(root).toLowerCase() + path.sep));
};
const refuse = (name, file) => {
    events.push({ t: Date.now(), kind: 'blocked', text: `${name} ${file}` });
    throw Object.assign(new Error(`sandbox: ${name} outside the sandbox refused`), { code: 'EPERM' });
};
const guard = (host, names, args) => {
    for (const name of names) {
        const real = host[name];
        if (typeof real !== 'function') continue;
        host[name] = function (...a) {
            for (const i of args) if (typeof a[i] !== 'number' && a[i] != null && !inside(a[i])) {
                if (host !== fs.promises) refuse(name, a[i]);
                try { refuse(name, a[i]); } catch (e) { return Promise.reject(e); }
            }
            return real.apply(this, a);
        };
    }
};
const each = names => names.flatMap(n => [n, n + 'Sync']);
for (const host of [fs, fs.promises]) {
    guard(host, each(['writeFile', 'appendFile', 'unlink', 'rm', 'rmdir', 'truncate']), [0]);
    guard(host, each(['rename']), [0, 1]);
    guard(host, each(['copyFile', 'cp', 'link', 'symlink']), [1]);
    for (const name of each(['open'])) {
        const real = host[name];
        if (typeof real !== 'function') continue;
        host[name] = function (file, flags, ...rest) {
            if (typeof flags === 'string' && /[wa+]/.test(flags) && !inside(file)) {
                if (host !== fs.promises) refuse(name, file);
                try { refuse(name, file); } catch (e) { return Promise.reject(e); }
            }
            return real.call(this, file, flags, ...rest);
        };
    }
}
{
    const real = fs.createWriteStream;
    fs.createWriteStream = function (file, ...rest) { if (!inside(file)) refuse('createWriteStream', file); return real.call(this, file, ...rest); };
}
shell.trashItem = async file => { events.push({ t: Date.now(), kind: 'blocked', text: 'trashItem ' + file }); throw new Error('sandbox: no trash'); };
app.on('browser-window-created', (e, w) => {
    if (win) return;
    win = w;
    w.show = () => w.showInactive(); // never steal focus from the user
    const loadFile = w.loadFile.bind(w); // main.js loads 'index.html' relative to the app path, which here is tools/
    w.loadFile = (file, options) => loadFile(path.resolve(__dirname, '../plugin', file), options);
    const page = w.webContents;
    page.setAudioMuted(true);
    page.setBackgroundThrottling(false);
    page.on('console-message', ev => events.push({ t: Date.now(), kind: 'console', level: ev.level, text: String(ev.message).slice(0, 2000), line: ev.lineNumber, source: ev.sourceId }));
    page.on('render-process-gone', (ev, d) => events.push({ t: Date.now(), kind: 'crash', text: d.reason }));
    page.on('unresponsive', () => events.push({ t: Date.now(), kind: 'unresponsive' }));
    page.on('did-finish-load', () => {
        events.push({ t: Date.now(), kind: 'load' });
        page.executeJavaScript(`addEventListener('error', e => console.error('[pageerror] ' + e.message + ' @' + (e.filename || '').split('/').pop() + ':' + e.lineno));
            addEventListener('unhandledrejection', e => console.error('[unhandledrejection] ' + (e.reason && (e.reason.stack || e.reason.message) || e.reason)));`).catch(() => {});
    });
});

// Main-process time of every IPC handler, read and cleared with GET /ipc (for speed measurements).
const ipcLog = [];
const realHandle = ipcMain.handle.bind(ipcMain);
ipcMain.handle = (channel, fn) => realHandle(channel, async (...a) => { const t = performance.now(); try { return await fn(...a); } finally { ipcLog.push({ channel, ms: performance.now() - t, at: Date.now() }); } });

require('../plugin/main.js');

const MODS = { control: 'control', ctrl: 'control', shift: 'shift', alt: 'alt', meta: 'meta', leftbuttondown: 'leftButtonDown' };
const mods = list => (list || []).map(m => MODS[m.toLowerCase()]).filter(Boolean);
const wait = ms => new Promise(r => setTimeout(r, ms));
let attached = false;
const cdp = async (method, params) => {
    const dbg = win.webContents.debugger;
    if (!attached) { dbg.attach('1.3'); attached = true; }
    return dbg.sendCommand(method, params || {});
};

const routes = {
    'GET /health': async () => ({ ok: true, ready: !!win && !win.webContents.isLoading(), visible: !!win && win.isVisible() }),
    'POST /eval': async body => {
        try {
            const value = await win.webContents.executeJavaScript(`(async () => (${body}))()`, true);
            return { value };
        } catch (e) { return { error: String(e && e.message || e) }; }
    },
    'POST /cdp': async body => { const { method, params } = JSON.parse(body); return cdp(method, params); },
    'POST /key': async body => {
        const { key, mods: m } = JSON.parse(body), modifiers = mods(m), page = win.webContents;
        page.sendInputEvent({ type: 'keyDown', keyCode: key, modifiers });
        const char = key === 'Enter' ? '\r' : key.length === 1 ? key : null; // Enter submits forms only with its char event
        if (char && !modifiers.some(x => x === 'control' || x === 'alt')) page.sendInputEvent({ type: 'char', keyCode: char, modifiers });
        page.sendInputEvent({ type: 'keyUp', keyCode: key, modifiers });
        await wait(60);
        return { ok: true };
    },
    'POST /type': async body => {
        const { text } = JSON.parse(body);
        for (const ch of text) win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
        await wait(60);
        return { ok: true };
    },
    'POST /mouse': async body => {
        const { type, x, y, mods: m, dy = 0 } = JSON.parse(body), modifiers = mods(m), page = win.webContents;
        const send = (t, extra = {}) => page.sendInputEvent({ type: t, x: Math.round(x), y: Math.round(y), modifiers, ...extra });
        if (type === 'move') send('mouseMove');
        else if (type === 'down') send('mouseDown', { button: 'left', clickCount: 1 });
        else if (type === 'up') send('mouseUp', { button: 'left', clickCount: 1 });
        else if (type === 'wheel') send('mouseWheel', { deltaX: 0, deltaY: -dy, canScroll: true });
        else if (type === 'context') { send('mouseMove'); send('mouseDown', { button: 'right', clickCount: 1 }); send('mouseUp', { button: 'right', clickCount: 1 }); }
        else {
            const count = type === 'dblclick' ? 2 : 1;
            send('mouseMove');
            for (let i = 1; i <= count; i++) { send('mouseDown', { button: 'left', clickCount: i }); send('mouseUp', { button: 'left', clickCount: i }); }
        }
        await wait(80);
        return { ok: true };
    },
    'POST /drag': async body => {
        const { from, to, steps = 12, mods: m, hold = 0 } = JSON.parse(body), modifiers = mods(m), page = win.webContents;
        page.sendInputEvent({ type: 'mouseMove', x: from[0], y: from[1], modifiers });
        page.sendInputEvent({ type: 'mouseDown', x: from[0], y: from[1], button: 'left', clickCount: 1, modifiers });
        for (let i = 1; i <= steps; i++) {
            await wait(16);
            const x = Math.round(from[0] + (to[0] - from[0]) * i / steps), y = Math.round(from[1] + (to[1] - from[1]) * i / steps);
            page.sendInputEvent({ type: 'mouseMove', x, y, button: 'left', modifiers });
        }
        if (hold) await wait(hold); // time to look at the drag caption or a hover-open
        page.sendInputEvent({ type: 'mouseUp', x: to[0], y: to[1], button: 'left', clickCount: 1, modifiers });
        await wait(150);
        return { ok: true };
    },
    'POST /resize': async body => { const { w, h } = JSON.parse(body); win.setContentSize(w, h); await wait(300); return { size: win.getContentSize() }; },
    'GET /shot': async (body, q) => {
        const rect = q.has('w') ? { x: +q.get('x') || 0, y: +q.get('y') || 0, width: +q.get('w'), height: +q.get('h') } : undefined;
        const file = path.resolve(q.get('path') || path.join(dir, 'shot.png'));
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, (await win.webContents.capturePage(rect)).toPNG());
        return { path: file };
    },
    'GET /console': async (body, q) => { const since = +q.get('since') || 0; return { next: events.length, events: events.slice(since) }; },
    // Main-process CPU profile: POST /mainprof {"action":"start"} then {"action":"stop"} returns the top self-time functions.
    'POST /mainprof': async body => {
        const inspector = require('inspector');
        const { action } = JSON.parse(body);
        if (action === 'start') {
            mainSession = new inspector.Session(); mainSession.connect();
            const send = (m, p) => new Promise((res, rej) => mainSession.post(m, p, (e, r) => (e ? rej(e) : res(r))));
            await send('Profiler.enable'); await send('Profiler.setSamplingInterval', { interval: 200 }); await send('Profiler.start');
            return { ok: true };
        }
        const profile = await new Promise((res, rej) => mainSession.post('Profiler.stop', (e, r) => (e ? rej(e) : res(r.profile))));
        mainSession.disconnect();
        const byId = new Map(profile.nodes.map(n => [n.id, n])), self = new Map();
        profile.samples.forEach((id, i) => { const f = byId.get(id).callFrame, k = `${f.functionName || '(anon)'} ${f.url.split(/[\/]/).pop()}:${f.lineNumber}`; self.set(k, (self.get(k) || 0) + profile.timeDeltas[i] / 1000); });
        return { top: [...self].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, ms]) => `${ms.toFixed(0)} ms ${k}`) };
    },
    'GET /ipc': async () => ({ calls: ipcLog.splice(0) }),
    'POST /reload': async () => { win.webContents.reload(); return { ok: true }; },
    'POST /quit': async () => { setTimeout(() => app.exit(0), 50); return { ok: true }; },
};

http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', async () => {
        const url = new URL(req.url, 'http://x');
        const route = routes[`${req.method} ${url.pathname}`];
        let out, status = 200;
        try {
            if (!route) { status = 404; out = { error: 'no route' }; }
            else if (!win && url.pathname !== '/health') { status = 503; out = { error: 'window not ready' }; }
            else out = await route(body, url.searchParams);
        } catch (e) { status = 500; out = { error: String(e && e.stack || e) }; }
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(out));
    });
}).listen(port, '127.0.0.1', () => console.log(`sandbox ${dir} on http://127.0.0.1:${port}`));
