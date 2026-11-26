const fs = require('fs');
const os = require('os');
const path = require('path');
const { Settings } = require('../plugin/core/settings');

// Every temp folder a test file makes is removed when its process exits.
const made = [];
process.on('exit', () => {
    for (const dir of made) {
        try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); } catch (err) { console.error(`temp not removed: ${dir}: ${err.message}`); }
    }
});

function tempDir(prefix = 'stockbrowser-test-') {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    made.push(dir);
    return dir;
}

// The library index of these settings (its folder is made): the app keeps it in its data folder, not in the library.
function indexFileOf(settings) {
    const file = path.join(require('../plugin/core/appdirs').libraryDataDir(settings), 'library.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    return file;
}

// Real settings (in a temp folder) for a library folder that already exists.
function settingsFor(libraryDir) {
    const s = new Settings(path.join(tempDir(), 'settings.json'));
    s.update({ libraryDir });
    return s;
}

function tempSettings(patch = {}) {
    const dir = tempDir();
    const s = new Settings(path.join(dir, 'settings.json'));
    s.update({ libraryDir: path.join(dir, 'lib'), ...patch });
    return s;
}

// fetch() stand-in: serves `routes` (url -> Buffer | object | function) and counts calls.
function fakeFetch(routes) {
    const calls = [];
    const fn = async (url, opts = {}) => {
        calls.push({ url, opts });
        let body = routes[url];
        if (typeof body === 'function') body = body(url, opts);
        if (body === undefined) return response(404, Buffer.from('nope'), 'text/plain');
        if (Buffer.isBuffer(body)) return response(200, body, 'application/octet-stream');
        return response(200, Buffer.from(JSON.stringify(body)), 'application/json');
    };
    fn.calls = calls;
    fn.count = url => calls.filter(c => c.url === url).length;
    return fn;
}

function response(status, buf, type) {
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: h => ({ 'content-type': type, 'content-length': String(buf.length) })[h.toLowerCase()] ?? null },
        json: async () => JSON.parse(buf.toString()),
        text: async () => buf.toString(),
        arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length),
        body: {
            getReader() {
                let sent = false;
                return { read: async () => (sent ? { done: true } : ((sent = true), { done: false, value: new Uint8Array(buf) })) };
            },
        },
    };
}

// A renderer `api` built from plugin/preload.js itself, so a new api.* call never breaks a test that did not
// mention it. `on*` names return a no-op unsubscribe, every other name resolves undefined; `overrides` win.
function fakeApi(overrides = {}) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'preload.js'), 'utf8');
    const body = src.slice(src.indexOf("exposeInMainWorld('stockAPI', {"));
    const names = [...body.slice(0, body.search(/^\}\)/m)).matchAll(/^ {4}(\w+):/gm)].map(m => m[1]);
    if (names.length < 50) throw new Error('fakeApi could not read plugin/preload.js');
    const api = {};
    for (const n of names) api[n] = /^on[A-Z]/.test(n) ? () => () => {} : async () => undefined;
    return Object.assign(api, overrides);
}

// A DevLog whose every method is a no-op (time() just runs the function).
function fakeDevlog(overrides = {}) {
    const { DevLog } = require('../plugin/core/devlog');
    const log = { checks: false };
    for (const n of Object.getOwnPropertyNames(DevLog.prototype)) if (n !== 'constructor') log[n] = () => {};
    log.time = async (area, name, fn) => fn();
    return Object.assign(log, overrides);
}

// Nothing groups files automatically any more: group each top folder of `lib` by hand, like a user would.
function groupByFolder(org, lib) {
    const byFolder = new Map();
    for (const a of org.doc.state.assets) {
        const [name, ...rest] = require('node:path').relative(lib, a.path).split(require('node:path').sep);
        if (rest.length) byFolder.set(name, [...(byFolder.get(name) || []), a.key]);
    }
    for (const [label, keys] of byFolder) org.edit({ action: 'create', keys, label, expectedRevision: org.doc.revision });
}

module.exports = { groupByFolder, tempDir, tempSettings, indexFileOf, settingsFor, fakeFetch, fakeApi, fakeDevlog };
