// Duplicate finder for the Stock Browser library (never your own folders). Pure: no Electron.
// Detection and the "what is safe to remove" rules live here; main.js only wires in the real
// file system, thumbnails and the Recycle Bin. A copy that is in use anywhere is never removable.
const fs = require('fs');
const path = require('path');
const { sidecarPath } = require('./usage');
const { unionTags } = require('./tags');

const DURATION_SLACK = 0.25; // seconds
const HAMMING_MAX = 6;       // of 64 bits
const AUDIO_SIZE_SLACK = 0.05;

const inLibrary = (libraryDir, file) => {
    const rel = path.relative(libraryDir, file);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
};
const words = s => String(s || '').toLowerCase().match(/[a-z0-9]+/g) || [];
const titleKey = s => words(s).sort().join(' ');
const popcount = n => { let c = 0; for (; n; n >>= 1n) c += Number(n & 1n); return c; };
const U64 = 0xFFFFFFFFFFFFFFFFn;
const pop32 = n => { n -= (n >>> 1) & 0x55555555; n = (n & 0x33333333) + ((n >>> 2) & 0x33333333); return Math.imul((n + (n >>> 4)) & 0x0F0F0F0F, 0x01010101) >>> 24; };
// True when two 64-bit fingerprints differ in at most HAMMING_MAX bits (early exit after the low half).
const near64 = (x, y) => { const d = pop32((x.lo ^ y.lo) >>> 0); return d <= HAMMING_MAX && d + pop32((x.hi ^ y.hi) >>> 0) <= HAMMING_MAX; };
const norm = p => path.normalize(p).toLowerCase();

// Library entries that can be compared: downloaded, under libraryDir, files readable.
function candidates({ items, libraryDir, abs, sizeOf, durationOf }) {
    const out = [];
    for (const [key, e] of Object.entries(items)) {
        const a = e.asset;
        if (!a || a.source === 'folders') continue;
        const refs = Object.entries(e.files || {});
        if (!refs.length) continue;
        const files = refs.map(([q, f]) => ({ q, f, file: abs(f.file) }));
        if (!files.every(x => inLibrary(libraryDir, x.file))) continue;
        let bytes = 0;
        try { for (const x of files) bytes += sizeOf(x.file); } catch { continue; }
        const main = files.reduce((m, x) => (!m || (x.f.bytes || 0) > (m.f.bytes || 0) ? x : m), null);
        const kind = a.kind || 'video';
        out.push({
            key, e, kind, main: main.file, title: a.title || key, source: a.source, bytes,
            files: files.map(x => x.file), duration: Number(durationOf(e)) || 0,
            quality: kind === 'audio' ? `${Math.round(bytes / 1024)} KB` : `${main.f.width || '?'}x${main.f.height || '?'}`,
            downloadedAt: main.f.downloadedAt || '',
        });
    }
    return out;
}

function findDuplicates(env) {
    const cands = candidates(env);
    const parent = new Map(cands.map(c => [c.key, c.key]));
    const find = k => { while (parent.get(k) !== k) k = parent.get(k); return k; };
    const union = (a, b) => parent.set(find(a), find(b));
    const exact = new Map(); // key -> hash

    // 1. exact: same size, then same sha256 (only size collisions are hashed)
    const bySize = new Map();
    for (const c of cands) (bySize.get(c.bytes) || bySize.set(c.bytes, []).get(c.bytes)).push(c);
    for (const same of bySize.values()) {
        if (same.length < 2) continue;
        const byHash = new Map();
        for (const c of same) {
            let h; try { h = c.files.map(f => env.hashOf(f)).join('+'); } catch { continue; }
            (byHash.get(h) || byHash.set(h, []).get(h)).push(c);
        }
        for (const [h, list] of byHash) if (list.length > 1) list.forEach(c => { exact.set(c.key, h); union(c.key, list[0].key); });
    }

    // 2. near: same kind, close duration, matching fingerprint (audio: same title words).
    // Per-kind lists sorted by duration; each item is only compared with the next ones within DURATION_SLACK.
    const fps = new Map();
    // Memo per scan: the BigInt plus, for values in [0, 2^64), two unsigned 32-bit halves for the fast path.
    const fp = c => {
        if (!fps.has(c.key)) {
            let v = null;
            try { const r = env.fingerprint(c.main, c.kind); if (r != null) { const big = BigInt(r); v = big >= 0n && big <= U64 ? { big, lo: Number(big & 0xFFFFFFFFn), hi: Number(big >> 32n) } : { big, lo: -1, hi: -1 }; } } catch { /* none */ }
            fps.set(c.key, v);
        }
        return fps.get(c.key);
    };
    const tkeys = new Map(cands.filter(c => c.kind === 'audio').map(c => [c.key, titleKey(c.title)]));
    const byKind = new Map();
    for (const c of cands) (byKind.get(c.kind) || byKind.set(c.kind, []).get(c.kind)).push(c);
    for (const list of byKind.values()) {
        list.sort((a, b) => a.duration - b.duration);
        for (let i = 0; i < list.length; i++) {
            const a = list[i];
            for (let j = i + 1; j < list.length && list[j].duration - a.duration <= DURATION_SLACK; j++) {
                const b = list[j];
                if (find(a.key) === find(b.key)) continue;
                if (env.stats) env.stats.compares++;
                let same;
                if (a.kind === 'audio') same = !!tkeys.get(a.key) && tkeys.get(a.key) === tkeys.get(b.key);
                else { const x = fp(a), y = fp(b); same = x != null && y != null && (x.lo >= 0 && y.lo >= 0 ? near64(x, y) : popcount(x.big ^ y.big) <= HAMMING_MAX); }
                if (same) union(a.key, b.key);
            }
        }
    }

    const groups = new Map();
    for (const c of cands) (groups.get(find(c.key)) || groups.set(find(c.key), []).get(find(c.key))).push(c);
    return [...groups.values()].filter(g => g.length > 1).map(list => {
        const hashes = new Set(list.map(c => exact.get(c.key) || c.key));
        const copies = list.map(c => ({ key: c.key, title: c.title, source: c.source, media: c.kind, files: c.files, bytes: c.bytes, quality: c.quality, downloadedAt: c.downloadedAt }))
            .sort((a, b) => a.downloadedAt.localeCompare(b.downloadedAt) || a.key.localeCompare(b.key));
        return { id: copies.map(c => c.key).sort().join('|'), kind: hashes.size === 1 ? 'exact' : 'near', copies };
    });
}

// Why a copy must stay: [] means nothing uses it.
function usageOf(copy, { items = {}, collections = [], poolPaths = [], placements = [] }) {
    const why = [];
    const e = items[copy.key] || {};
    const projects = Object.values(e.projects || {}).filter(Boolean);
    if (projects.length) why.push(...projects);
    else if (e.used) why.push('A Resolve project');
    const pool = new Set(poolPaths.map(norm));
    if (copy.files.some(f => pool.has(norm(f)))) why.push('Media Pool');
    for (const c of collections) if ((c.keys || []).includes(copy.key)) why.push(c.name);
    if (placements.includes(copy.key)) why.push('placed by hand');
    return why;
}

function sameQuality(copies) {
    if (copies[0].media === 'audio') {
        const max = Math.max(...copies.map(c => c.bytes)), min = Math.min(...copies.map(c => c.bytes));
        return max - min <= max * AUDIO_SIZE_SLACK;
    }
    return copies.every(c => c.quality === copies[0].quality);
}

// usage: { [key]: reasons[] }. Never puts an in-use key in `remove`.
function suggest(group, usage) {
    const none = reason => ({ keep: null, remove: [], reason });
    const used = c => (usage[c.key] || []).length > 0;
    if (group.copies.every(used)) return none('Every copy is in use: report only.');
    if (!sameQuality(group.copies)) return none('Different quality: choose which to keep.');
    const keep = group.copies.find(used) || group.copies[0]; // copies are oldest download first
    return { keep: keep.key, remove: group.copies.filter(c => c !== keep && !used(c)).map(c => c.key), reason: 'Same quality: keeps the oldest download.' };
}

// picks: { [groupId]: { keep, remove: [keys] } }
function summary(groups, picks) {
    let keep = 0, remove = 0, bytes = 0;
    for (const g of groups) {
        const p = picks[g.id];
        if (!p || !p.remove.length) continue;
        keep++; remove += p.remove.length;
        for (const c of g.copies) if (p.remove.includes(c.key)) bytes += c.bytes;
    }
    return { keep, remove, bytes };
}

// tagsEntries: [kept entry's tags, ...removed entries' tags] (null allowed).
function mergeInto(kept, removed, tagsEntries) {
    const asset = { ...kept.asset };
    const also = [...(asset.alsoAt || [])];
    for (const r of removed) {
        const l = { source: r.asset.source, id: r.asset.id, url: r.asset.url };
        if (!also.some(x => x.source === l.source && x.id === l.id)) also.push(l);
    }
    asset.alsoAt = also;
    const site = [...new Set([kept, ...removed].flatMap(e => (typeof e.asset.tags === 'string' ? e.asset.tags.split(',') : [])).map(t => t.trim()).filter(Boolean))];
    if (site.length) asset.tags = site.join(', ');
    const entry = { ...kept, asset, projects: Object.assign({}, ...removed.map(r => r.projects || {}), kept.projects || {}) };
    if (kept.used || removed.some(r => r.used)) entry.used = true;
    if (!Object.keys(entry.projects).length) delete entry.projects;
    return { entry, tags: unionTags(tagsEntries) };
}

// Re-checks one group against the live library, then merges and moves the extra copies to the
// Recycle Bin one entry at a time (trash first: a failure keeps that entry and stops the group).
// ctx: { lib, tags, trashItem, poolPaths, placements, sizeOf, hashOf, fingerprint, durationOf? }
async function applyGroup(ctx, { group, keep, remove }) {
    if (!Array.isArray(ctx.poolPaths)) throw new Error('Could not verify current project Media Pool use. Scan again.');
    const { lib } = ctx;
    const items = lib.readIndex().items;
    const ids = new Set([...String(group.id || '').split('|'), keep, ...remove]);
    const scoped = Object.fromEntries(Object.entries(items).filter(([k]) => ids.has(k))); // re-verify only this group
    const changed = () => new Error('This group changed. Scan again.');
    const live = findDuplicates({
        items: scoped, libraryDir: lib.root, abs: r => lib.abs(r), sizeOf: ctx.sizeOf, hashOf: ctx.hashOf,
        fingerprint: ctx.fingerprint, durationOf: ctx.durationOf || (e => e.asset.duration),
    }).find(g => g.id.split('|').includes(keep) && remove.every(k => g.copies.some(c => c.key === k)));
    if (!live || !remove.length || remove.includes(keep)) throw changed();
    const use = { items, collections: lib.collections(), poolPaths: ctx.poolPaths, placements: ctx.placements };
    for (const k of remove) if (usageOf(live.copies.find(c => c.key === k), use).length) throw changed();

    const removed = [];
    try {
        for (const k of remove) {
            const copy = live.copies.find(c => c.key === k);
            const entry = lib.readIndex().items[k];
            for (const f of copy.files) {
                await ctx.trashItem(f);
                if (fs.existsSync(sidecarPath(f))) await ctx.trashItem(sidecarPath(f));
            }
            const now = lib.readIndex().items;
            const merged = mergeInto(now[keep], [entry], [ctx.tags.entry(keep), ctx.tags.entry(k)]);
            lib.mergeEntries(keep, [k], merged.entry);
            ctx.tags.merge(keep, [k]);
            removed.push({ key: k, files: copy.files, bytes: copy.bytes, entry });
        }
    } finally {
        if (removed.length) {
            fs.appendFileSync(path.join(lib.root, 'duplicates-log.jsonl'), JSON.stringify({ at: new Date().toISOString(), group: live.id, kept: keep, removed }) + '\n');
        }
    }
    return { removed: removed.length, bytes: removed.reduce((n, r) => n + r.bytes, 0) };
}

module.exports = { findDuplicates, usageOf, suggest, summary, mergeInto, applyGroup };
