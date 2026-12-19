// Visual duplicate matcher bench: node tools/bench-duplicates.js [entries=2500] [runs=5]
// All entries share one duration (dense worst case); fingerprints are random with a few planted near pairs.
const { findDuplicates } = require('../plugin/core/duplicates');
const n = Number(process.argv[2]) || 2500, runs = Number(process.argv[3]) || 5;
let s = 12345; const r = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0);
const items = {}, fp = {};
for (let i = 0; i < n; i++) {
    items[`k${i}`] = { files: { '720p': { file: `k${i}.mp4`, bytes: 1000 + i, width: 1280, height: 720 } }, asset: { key: `k${i}`, title: `t${i}`, source: 'pexels', id: `k${i}`, kind: 'video', duration: 10 } };
    fp[`k${i}.mp4`] = (BigInt(r()) << 32n) | BigInt(r());
}
for (let p = 0; p < 10; p++) fp[`k${p + 1000}.mp4`] = fp[`k${p}.mp4`] ^ 0b101n;
const times = []; let found = 0;
for (let i = 0; i < runs; i++) {
    const t = process.hrtime.bigint();
    const g = findDuplicates({ items, libraryDir: '/lib', abs: x => `/lib/${x}`, sizeOf: f => 1000 + Number(f.match(/\d+/)[0]), hashOf: f => f, fingerprint: f => fp[f.slice(5)], durationOf: e => e.asset.duration });
    times.push(Number(process.hrtime.bigint() - t) / 1e6); found = g.length;
}
times.sort((a, b) => a - b);
console.log(`n=${n} groups=${found} median=${times[times.length >> 1].toFixed(0)}ms range=${times[0].toFixed(0)}-${times.at(-1).toFixed(0)}ms runs=${runs}`);
