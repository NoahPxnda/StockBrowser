// The local AI models' files (from Hugging Face), downloaded once on first use and kept in
// <userData>/ai-models. The panel's model worker asks for every file through here, so it never
// talks to the internet itself and nothing is downloaded twice.
const fs = require('fs');
const path = require('path');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');

const { MODELS } = require('./aiengine');

const HOST = 'https://huggingface.co/';

class ModelFiles {
    constructor(dir, fetchFn = fetch, stallMs = 60000) {
        this.dir = dir;
        this.stallMs = stallMs; // no bytes for this long: give up, so one stuck download can't block tagging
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
        const stop = new AbortController();
        let stall;
        const kick = () => { clearTimeout(stall); stall = setTimeout(() => stop.abort(new Error('The AI model download stalled.')), this.stallMs); };
        kick();
        try {
            return await this.fetchModel(url, p, progress, stop.signal, kick);
        } finally { clearTimeout(stall); }
    }

    async fetchModel(url, p, progress, signal, kick) {
        const res = await this.fetchFn(url, { redirect: 'follow', signal });
        if (res.status === 404) return { status: 404, bytes: null }; // optional files the library asks for
        if (!res.ok) throw new Error(`The AI model could not be downloaded (${res.status}).`);
        const total = Number(res.headers.get('content-length')) || 0;
        const file = path.basename(p);
        let loaded = 0;
        let shown = 0;
        fs.mkdirSync(path.dirname(p), { recursive: true });
        const part = `${p}.part`;
        try {
            await pipeline(Readable.from(res.body), new Transform({ transform(chunk, encoding, done) {
                loaded += chunk.length;
                kick();
                if (loaded - shown > 2e6) { shown = loaded; progress({ file, loaded, total }); }
                done(null, chunk);
            } }), fs.createWriteStream(part), { signal });
            fs.renameSync(part, p);
        } catch (error) {
            fs.rmSync(part, { force: true });
            throw error;
        }
        progress({ file, loaded, total, done: true });
        return { status: 200, bytes: fs.readFileSync(p) };
    }
}

module.exports = { ModelFiles, MODELS, HOST };
