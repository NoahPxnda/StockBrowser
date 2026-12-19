const test = require('node:test');
const assert = require('node:assert');
const { findDuplicates } = require('../plugin/core/duplicates');

// Oracle: the original BigInt arithmetic, applied to every pair inside the duration slack.
const oPop = n => { let c = 0; for (; n; n >>= 1n) c += Number(n & 1n); return c; };
const oBig = r => { try { return r == null ? null : BigInt(r); } catch { return null; } };
const oracleSame = (a, b) => { const x = oBig(a), y = oBig(b); return x != null && y != null && oPop(x ^ y) <= 6; };

function rng(seed) { let s = seed >>> 0; return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296; }
const M64 = 0xFFFFFFFFFFFFFFFFn;
const flip = (v, bits) => { for (const b of bits) v ^= 1n << BigInt(b); return v; };

function run(entries) { // entries: [{ key, duration, fp, kind?, title? }]
    const items = {}, fp = {};
    entries.forEach((e, i) => {
        items[e.key] = {
            files: { '720p': { file: `${e.key}.mp4`, bytes: 1000 + i, width: 1280, height: 720, downloadedAt: `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}Z` } },
            asset: { key: e.key, title: e.title || e.key, source: 'pexels', id: e.key, kind: e.kind || 'video', duration: e.duration },
        };
        fp[`${e.key}.mp4`] = e.fp;
    });
    return findDuplicates({
        items, libraryDir: '/lib', abs: r => `/lib/${r}`, sizeOf: f => 1000 + entries.findIndex(e => `/lib/${e.key}.mp4` === f),
        hashOf: f => f, fingerprint: f => fp[f.slice(5)], durationOf: e => e.asset.duration,
    });
}
function oracleGroups(entries) {
    const list = entries.filter(e => (e.kind || 'video') === 'video').map(e => ({ ...e, d: Number(e.duration) || 0 })).sort((a, b) => a.d - b.d);
    const parent = new Map(list.map(e => [e.key, e.key]));
    const find = k => { while (parent.get(k) !== k) k = parent.get(k); return k; };
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length && list[j].d - list[i].d <= 0.25; j++) if (oracleSame(list[i].fp, list[j].fp)) parent.set(find(list[i].key), find(list[j].key));
    const g = new Map();
    for (const e of list) (g.get(find(e.key)) || g.set(find(e.key), []).get(find(e.key))).push(e.key);
    return [...g.values()].filter(v => v.length > 1).map(v => v.sort().join('|')).sort();
}
const ids = groups => groups.map(g => g.id).sort();

test('visual matcher equals the BigInt oracle on random 64-bit pairs and boundary bit patterns', () => {
    const r = rng(7);
    const rand64 = () => ((BigInt(Math.floor(r() * 2 ** 32)) << 32n) | BigInt(Math.floor(r() * 2 ** 32))) & M64;
    const entries = [];
    const bitSets = [[], [31], [32], [63], [31, 32], [0, 1, 2, 3, 4, 5], [0, 1, 2, 3, 4, 5, 6], [0, 31, 32, 33, 62, 63], [0, 8, 16, 24, 32, 40, 48, 56]];
    for (let i = 0; i < 40; i++) {
        const base = i === 0 ? 0n : i === 1 ? M64 : rand64();
        entries.push({ key: `b${i}`, duration: 5, fp: base });
        for (const [n, bits] of bitSets.entries()) entries.push({ key: `b${i}_${n}`, duration: 5, fp: flip(base, bits) });
    }
    for (let i = 0; i < 200; i++) entries.push({ key: `r${i}`, duration: 5, fp: rand64() });
    // differences of exactly 0 / 6 / 7 / 64 bits
    entries.push({ key: 'd0', duration: 6, fp: 0xABCDn }, { key: 'd6', duration: 6, fp: flip(0xABCDn, [0, 1, 2, 3, 4, 5]) }, { key: 'd7', duration: 6, fp: flip(0xABCDn, [0, 1, 2, 3, 4, 5, 6]) });
    entries.push({ key: 'z', duration: 7, fp: 0n }, { key: 'f', duration: 7, fp: M64 });
    assert.deepStrictEqual(ids(run(entries)), oracleGroups(entries));
});

test('unusual fingerprint values keep the original semantics', () => {
    const entries = [
        { key: 'n1', duration: 1, fp: null }, { key: 'n2', duration: 1, fp: undefined }, { key: 'n3', duration: 1, fp: null },
        { key: 'num1', duration: 2, fp: 12345 }, { key: 'num2', duration: 2, fp: 12345 }, { key: 'str', duration: 2, fp: '12345' },
        { key: 'hex', duration: 2, fp: '0x3039' }, { key: 'big', duration: 2, fp: 12345n },
        { key: 'bad1', duration: 3, fp: 'zzz' }, { key: 'bad2', duration: 3, fp: 'zzz' }, { key: 'frac', duration: 3, fp: 1.5 },
        { key: 'wide1', duration: 4, fp: (1n << 70n) + 5n }, { key: 'wide2', duration: 4, fp: (1n << 70n) + 6n }, { key: 'wide3', duration: 4, fp: 5n },
        { key: 'neg1', duration: 8, fp: -5n }, { key: 'neg2', duration: 8, fp: -6n },
    ];
    assert.deepStrictEqual(ids(run(entries)), oracleGroups(entries));
});

test('duration boundaries, unknown durations and transitive chains match the oracle', () => {
    const entries = [
        { key: 'q0', duration: 10, fp: 0n }, { key: 'q1', duration: 10.25, fp: 0n }, { key: 'q2', duration: 10.5, fp: 0n }, { key: 'q3', duration: 10.51, fp: 0n },
        { key: 'u1', duration: undefined, fp: 9n }, { key: 'u2', duration: 'x', fp: 9n }, { key: 'u3', duration: 0, fp: 9n }, { key: 'u4', duration: 0.25, fp: 9n }, { key: 'u5', duration: 0.26, fp: 9n },
        // chain: a~b (6 bits), b~c (6 bits), a !~ c (12 bits)
        { key: 'ca', duration: 20, fp: 0n }, { key: 'cb', duration: 20, fp: 0b111111n }, { key: 'cc', duration: 20, fp: 0b111111111111n },
    ];
    const got = run(entries);
    assert.deepStrictEqual(ids(got), oracleGroups(entries));
    assert.ok(got.some(g => g.id === 'ca|cb|cc'));
});

test('audio ignores fingerprints and result order and copies stay unchanged', () => {
    const entries = [
        { key: 'a1', kind: 'audio', title: 'Calm Sea', duration: 30, fp: 1n }, { key: 'a2', kind: 'audio', title: 'sea calm', duration: 30, fp: M64 },
        { key: 'v1', duration: 30, fp: 1n }, { key: 'v2', duration: 30, fp: 1n },
    ];
    const got = run(entries);
    assert.deepStrictEqual(ids(got), ['a1|a2', 'v1|v2']);
    for (const g of got) assert.deepStrictEqual(g.copies.map(c => c.key), g.copies.map(c => c.key).slice().sort((x, y) => x.localeCompare(y)));
});
