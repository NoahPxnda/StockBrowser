// Large-Library listing timing (chunk 327). Builds a synthetic library once and keeps it in the temp
// folder (stockbrowser-bench-list-<N>), so later runs skip the slow file setup. Mixed fixture: 100 media
// folders, thumbnails, ~3% missing and ~1% empty files, partial clips, multi-quality entries, overrides,
// Unicode names and entries on a drive that does not exist. Each run is a fresh Library (cold presence).
// Usage: node tools/bench-library-list.js [entries=10000] [runs=5] [--clean]
// Prints first-listing ms, warm ms, statSync count and a result hash (compare hashes between builds).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Settings } = require('../plugin/core/settings');
// BENCH_LIBRARY: another copy of library.js (e.g. the previous build) for paired before/after runs.
const { Library } = require(process.env.BENCH_LIBRARY ? path.resolve(process.env.BENCH_LIBRARY) : '../plugin/core/library');

const N = Number(process.argv[2]) || 10000;
const RUNS = Number(process.argv[3]) || 5;
const dir = path.join(os.tmpdir(), `stockbrowser-bench-list-${N}`);
if (process.argv.includes('--clean')) { fs.rmSync(dir, { recursive: true, force: true }); console.log(`removed ${dir}`); process.exit(0); }

const settings = new Settings(path.join(dir, 'settings.json'));
const root = path.join(dir, 'lib');
settings.update({ libraryDir: root });
const make = () => new Library(settings, async () => { throw new Error('no network in bench'); });

if (!fs.existsSync(path.join(dir, 'ready'))) {
    const t0 = Date.now();
    const items = {}, overrides = {};
    const lib = make();
    for (let i = 0; i < N; i++) {
        const folder = path.join(root, 'Videos', `src ${i % 100}`);
        if (i < 100) fs.mkdirSync(folder, { recursive: true });
        const name = i % 7 === 0 ? `ciel bleu é ${i}.mp4` : `sky-${i}.mp4`;
        const file = path.join(folder, name);
        if (i % 31 !== 0) fs.writeFileSync(file, i % 97 === 0 ? '' : 'xx'); // ~3% missing, ~1% empty
        const thumb = path.join(root, '.thumbs', `t${i}.jpg`);
        if (i === 0) fs.mkdirSync(path.dirname(thumb), { recursive: true });
        if (i % 2 === 0) fs.writeFileSync(thumb, 'j');
        const files = { '1080p': { file: lib.ref(file), bytes: 2 } };
        if (i % 13 === 0) files['720p'] = { file: lib.ref(file), bytes: 2 }; // multi-quality on one file
        if (i % 17 === 0) files['1080p@10-20'] = { file: lib.ref(file), bytes: 2 }; // partial clip
        if (i % 211 === 0) files['4k'] = { file: `Q:\\gone drive\\clip-${i}.mp4`, bytes: 2 }; // disconnected drive
        const kind = i % 5 === 0 ? 'audio' : 'video';
        const key = `bench:${kind}:${i}`;
        if (i % 19 === 0) overrides[key] = 'sfx';
        items[key] = {
            asset: { key, source: i % 3 ? 'pexels' : 'pixabay', kind, category: kind === 'audio' ? 'music' : undefined, id: `${i}`, title: `Blue sky ${i}`, tags: 'sky nature', author: 'studio' },
            files, thumb: lib.ref(thumb), used: i % 4 === 0, projects: i % 9 === 0 ? { p1: 'One' } : undefined,
            lastUsedAt: new Date(1700000000000 + ((i * 7919) % N) * 1000).toISOString(),
        };
    }
    fs.mkdirSync(path.dirname(lib.indexFile), { recursive: true });
    fs.writeFileSync(lib.indexFile, JSON.stringify({ version: 1, items, overrides }));
    fs.writeFileSync(path.join(dir, 'ready'), '');
    console.log(`fixture built in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${dir}`);
}

const real = fs.statSync;
let stats = 0;
fs.statSync = (...a) => { stats++; return real(...a); };
const hash = list => crypto.createHash('sha1').update(JSON.stringify(list)).digest('hex').slice(0, 12);
const ms = t => Number(process.hrtime.bigint() - t) / 1e6;
const med = xs => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

const cold = [], warm = [], coldStats = [];
let h = null;
for (let r = 0; r < RUNS; r++) {
    const lib = make();
    lib.readIndex(); // parse apart from listing
    stats = 0;
    let t = process.hrtime.bigint();
    const list = lib.list({ tagsOf: () => [] });
    cold.push(ms(t)); coldStats.push(stats);
    t = process.hrtime.bigint();
    const again = lib.list({ tagsOf: () => [] });
    warm.push(ms(t));
    const now = hash(list);
    if (h && h !== now) throw new Error('listing changed between runs');
    if (hash(again) !== now) throw new Error('warm listing differs from first listing');
    h = now;
    if (r === 0) console.log(`entries ${N}, listed ${list.length}, hash ${h}`);
}
const fmt = xs => `median ${med(xs).toFixed(1)} [${Math.min(...xs).toFixed(1)}-${Math.max(...xs).toFixed(1)}] ms`;
console.log(`first listing: ${fmt(cold)}, statSync ${med(coldStats)}`);
console.log(`warm listing:  ${fmt(warm)}`);
if (global.gc) global.gc();
console.log(`heap after: ${(process.memoryUsage().heapUsed / 1048576).toFixed(0)} MiB, rss ${(process.memoryUsage().rss / 1048576).toFixed(0)} MiB`);
