const test = require('node:test');
const assert = require('node:assert');
const { findDuplicates } = require('../plugin/core/duplicates');

test('5000 candidates: only the planted pairs are found, with few comparisons', () => {
    const items = {};
    const fp = {};
    for (let i = 0; i < 5000; i++) {
        items[`k${i}`] = {
            files: { '720p': { file: `k${i}.mp4`, bytes: 1000 + i, width: 1280, height: 720 } },
            asset: { key: `k${i}`, title: `t${i}`, source: 'pexels', id: `k${i}`, kind: 'video', duration: 5 + (i % 100) * 0.5 },
        };
        fp[`k${i}.mp4`] = (BigInt(i) * 0x9E3779B97F4A7C15n) & 0xFFFFFFFFFFFFFFFFn;
    }
    for (let p = 0; p < 10; p++) fp[`k${p + 1000}.mp4`] = fp[`k${p}.mp4`]; // same look, same duration (i % 100 equal)
    const stats = { compares: 0 };
    const groups = findDuplicates({
        items, libraryDir: '/lib', abs: r => `/lib/${r}`, sizeOf: f => 1000 + Number(f.match(/\d+/)[0]),
        hashOf: f => f, fingerprint: f => fp[f.slice(5)], durationOf: e => e.asset.duration, stats,
    });
    const found = groups.map(g => g.copies.map(c => c.key).sort().join('|')).sort();
    const want = Array.from({ length: 10 }, (_, p) => [`k${p}`, `k${p + 1000}`].sort().join('|')).sort();
    assert.deepStrictEqual(found, want);
    assert.ok(stats.compares > 0 && stats.compares < 200000, `compares ${stats.compares}`);
});
