const fs = require('fs');
const os = require('os');
const path = require('path');
const { Settings } = require('../plugin/core/settings');

function tempDir() {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'stockbrowser-test-'));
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

module.exports = { tempDir, tempSettings, fakeFetch };
