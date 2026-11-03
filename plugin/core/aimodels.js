// The local AI models' files (from Hugging Face), downloaded once on first use and kept in
// <userData>/ai-models. The panel's model worker asks for every file through here, so it never
// talks to the internet itself and nothing is downloaded twice.
const fs = require('fs');
const path = require('path');

const { MODELS } = require('./aiengine');

const HOST = 'https://huggingface.co/';

class ModelFiles {
    constructor(dir, fetchFn = fetch) {
        this.dir = dir;
        this.fetchFn = fetchFn;
        this.running = new Map();
    }

    // https://huggingface.co/<org>/<model>/resolve/<rev>/<file> -> a path in the cache, or null for
    // anything else (the worker may only fetch model files).
    pathFor(url) {
        if (!String(url).startsWith(HOST)) return null;
        const rel = decodeURIComponent(String(url).slice(HOST.length).split(/[?#]/)[0]);
        const m = /^([\w.-]+\/[\w.-]+)\/resolve\/([\w.-]+)\/([\w./-]+)$/.exec(rel);
        if (!m || rel.includes('..') || !Object.values(MODELS).includes(m[1])) return null;
        return path.join(this.dir, ...m[1].split('/'), m[2], ...m[3].split('/'));
    }

    has(url) {
        const p = this.pathFor(url);
        return !!p && fs.existsSync(p);
    }

    // { status, bytes } for the worker. progress({ file, loaded, total }) while downloading.
    async get(url, progress = () => {}) {
        const p = this.pathFor(url);
        if (!p) return { status: 403, bytes: null };
        if (fs.existsSync(p)) return { status: 200, bytes: fs.readFileSync(p) };
        if (!this.running.has(p)) this.running.set(p, this.download(url, p, progress).finally(() => this.running.delete(p)));
        return this.running.get(p);
    }

    async download(url, p, progress) {
        const res = await this.fetchFn(url, { redirect: 'follow' });
        if (res.status === 404) return { status: 404, bytes: null }; // optional files the library asks for
        if (!res.ok) throw new Error(`The AI model could not be downloaded (${res.status}).`);
        const total = Number(res.headers.get('content-length')) || 0;
        const file = path.basename(p);
        const chunks = [];
        let loaded = 0;
        let shown = 0;
        for await (const chunk of res.body) {
            chunks.push(chunk);
            loaded += chunk.length;
            if (loaded - shown > 2e6) { shown = loaded; progress({ file, loaded, total }); }
        }
        const bytes = Buffer.concat(chunks.map(c => Buffer.from(c)));
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(`${p}.part`, bytes);
        fs.renameSync(`${p}.part`, p);
        progress({ file, loaded, total, done: true });
        return { status: 200, bytes };
    }

    // Already downloaded (both models)? Bytes on disk, for Settings.
    size() {
        let n = 0;
        const walk = d => {
            let list = [];
            try { list = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
            for (const e of list) {
                const f = path.join(d, e.name);
                if (e.isDirectory()) walk(f); else n += fs.statSync(f).size;
            }
        };
        walk(this.dir);
        return n;
    }
}

module.exports = { ModelFiles, MODELS, HOST };
