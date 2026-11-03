// The panel's AI model worker (bundled into plugin/vendor/ai/worker.js by tools/vendor.js).
// Runs CLIP / CLAP on the CPU (WebAssembly). Model files come from the main process through the
// page (see aimodels.js), so the worker never goes online itself.
import * as T from '@huggingface/transformers';
import { makeEngine } from '../plugin/core/aiengine.js';

const here = name => new URL(name, self.location.href).href;
T.env.allowLocalModels = false;
T.env.useBrowserCache = false;
T.env.useWasmCache = false;
T.env.backends.onnx.wasm.wasmPaths = { mjs: here('ort-wasm-simd-threaded.mjs'), wasm: here('ort-wasm-simd-threaded.wasm') };
T.env.backends.onnx.wasm.numThreads = 1; // no SharedArrayBuffer in the panel; also keeps Resolve responsive

// Model files: asked from the page, which asks the main process.
const waiting = new Map();
let nextId = 0;
T.env.fetch = url => new Promise((resolve, reject) => {
    const reqId = ++nextId;
    waiting.set(reqId, { resolve, reject });
    self.postMessage({ type: 'file', reqId, url: String(url) });
});

const engine = makeEngine(T);

self.onmessage = async ({ data }) => {
    if (data.type === 'file-reply') {
        const w = waiting.get(data.reqId);
        waiting.delete(data.reqId);
        if (!w) return;
        if (data.error) return w.reject(new Error(data.error));
        return w.resolve(new Response(data.bytes, { status: data.status, headers: data.bytes ? { 'content-length': String(data.bytes.byteLength) } : {} }));
    }
    if (data.type === 'tag') {
        try {
            self.postMessage({ type: 'result', id: data.id, tags: await engine.tag(data.job) });
        } catch (e) {
            self.postMessage({ type: 'error', id: data.id, message: e && e.message ? e.message : String(e) });
        }
    }
};
