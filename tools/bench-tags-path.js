// Chunk 324: typed-search tag lookups, filename derived every call (before) vs kept (after).
// Alternates the two serially in one process on a disposable profile; no network, no real data.
// Usage: node tools/bench-tags-path.js [runs=10] [sizes=100,1000,10000,50000]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Tags } = require('../plugin/core/tags');
const { Settings } = require('../plugin/core/settings');

const RUNS = Number(process.argv[2]) || 10;
const SIZES = (process.argv[3] || '100,1000,10000,50000').split(',').map(Number);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stockbrowser-bench-tags-'));
const settings = new Settings(path.join(dir, 'settings.json'));
settings.update({ libraryDir: path.join(dir, 'lib') });

class Before extends Tags { // the derivation of the old getter, every call
    get file() { return path.join(require('../plugin/core/appdirs').libraryDataDir(this.settings), 'tags.json'); }
}
const median = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const run = (T, n) => {
    const tags = new T(settings);
    const t0 = process.hrtime.bigint();
    for (let i = 0; i < n; i++) tags.shown(`k${i}`);
    return Number(process.hrtime.bigint() - t0) / 1e6;
};
try {
    run(Before, 100); run(Tags, 100); // warm-up
    for (const n of SIZES) {
        const b = [], a = [];
        for (let r = 0; r < RUNS; r++) { b.push(run(Before, n)); a.push(run(Tags, n)); }
        const mb = median(b), ma = median(a);
        console.log(`${String(n).padStart(6)} lookups  before ${mb.toFixed(1)} ms [${Math.min(...b).toFixed(1)}-${Math.max(...b).toFixed(1)}]  after ${ma.toFixed(1)} ms [${Math.min(...a).toFixed(1)}-${Math.max(...a).toFixed(1)}]  -${((1 - ma / mb) * 100).toFixed(0)}%  (n=${RUNS})`);
    }
} finally { fs.rmSync(dir, { recursive: true, force: true }); }
