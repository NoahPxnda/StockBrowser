// Builds plugin/vendor/ai from the npm packages in the repo's package.json, so the panel itself
// needs no node_modules:
//   worker.js                       the local AI model worker (transformers.js, ESM)
//   ort-wasm-simd-threaded.{mjs,wasm}  ONNX Runtime for it (CPU only)
//   sdks.js                         the Anthropic and OpenAI SDKs for the main process (CommonJS)
//
//   npm install && npm run vendor
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.join(__dirname, '..');
const out = path.join(root, 'plugin', 'vendor', 'ai');
fs.mkdirSync(out, { recursive: true });

esbuild.buildSync({
    entryPoints: [path.join(__dirname, 'ai-worker.src.js')],
    outfile: path.join(out, 'worker.js'),
    bundle: true, format: 'esm', platform: 'browser', target: 'chrome120', minify: true, legalComments: 'eof',
    // The WebAssembly-only ONNX Runtime: no WebGPU build (half the size; the panel runs on the CPU).
    alias: { 'onnxruntime-web/webgpu': 'onnxruntime-web/wasm' },
    logLevel: 'warning',
});

esbuild.buildSync({
    entryPoints: [path.join(__dirname, 'ai-sdks.src.js')],
    outfile: path.join(out, 'sdks.js'),
    bundle: true, format: 'cjs', platform: 'node', target: 'node20', minify: true, legalComments: 'eof',
    logLevel: 'warning',
});

const ort = path.join(root, 'node_modules', 'onnxruntime-web', 'dist');
for (const f of ['ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) fs.copyFileSync(path.join(ort, f), path.join(out, f));
for (const f of fs.readdirSync(out)) console.log(`${f.padEnd(32)} ${(fs.statSync(path.join(out, f)).size / 1e6).toFixed(1)} MB`);
