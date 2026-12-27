const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const folders = require('../plugin/core/sources/folders');
const { FolderIndex } = folders;
const { tempDir, tempSettings } = require('./helpers');

// Chunk 85: a dirty or stale folder index must revalidate per directory (readdir per dir,
// cached per-file facts), not walk + stat every media file again.
const MEDIA = /\.(mp4|mov|mp3|m4a|jpg|png)$/i;

function countingStats(root, during) {
    const realProm = fs.promises.stat, realSync = fs.statSync;
    const calls = [];
    fs.promises.stat = async p => { if (typeof p === 'string' && path.resolve(p).startsWith(root) && MEDIA.test(p)) calls.push(path.resolve(p)); return realProm(p); };
    fs.statSync = (p, o) => { if (typeof p === 'string' && path.resolve(p).startsWith(root) && MEDIA.test(p)) calls.push(path.resolve(p)); return realSync(p, o); };
    return during().finally(() => { fs.promises.stat = realProm; fs.statSync = realSync; }).then(result => ({ calls, result }));
}

function build(root) {
    const top = path.join(root, 'Lib');
    fs.mkdirSync(path.join(top, 'A'), { recursive: true });
    fs.mkdirSync(path.join(top, 'B'), { recursive: true });
    for (const f of ['A/1.mp4', 'A/2.mp4', 'A/3.mp4', 'A/4.mp4', 'A/5.mp4', 'B/a.mp3', 'B/b.mp3', 'B/c.mp3', 'B/d.mp3', 'B/e.mp3'])
        fs.writeFileSync(path.join(top, f.replace('/', path.sep)), 'x');
    return top;
}

const sorted = files => files.map(f => f.name).sort();

test('rescan with no changes re-stats none of the media files', async () => {
    const root = tempDir();
    const top = build(root);
    const idx = new FolderIndex();
    await idx.get([top], null, []);
    const { calls, result } = await countingStats(root, async () => {
        idx.dirty = true;
        return await idx.get([top], null, []);
    });
    assert.deepStrictEqual(sorted(result), ['1.mp4', '2.mp4', '3.mp4', '4.mp4', '5.mp4', 'a.mp3', 'b.mp3', 'c.mp3', 'd.mp3', 'e.mp3']);
    assert.deepStrictEqual(calls, [], `media stats after unchanged rescan: ${JSON.stringify(calls)}`);
});

test('a change re-stats only the changed directory and still finds the file', async () => {
    const root = tempDir();
    const top = build(root);
    const dirA = path.join(top, 'A');
    const idx = new FolderIndex();
    await idx.get([top], null, []);
    fs.writeFileSync(path.join(dirA, '6.mp4'), 'x');
    idx.dirty = true;
    const { calls, result } = await countingStats(root, async () => idx.get([top], null, []));
    assert.ok(result.some(f => f.name === '6.mp4'), 'added file must be found');
    const inA = calls.filter(p => path.dirname(p).toLowerCase() === dirA.toLowerCase()).length;
    const inB = calls.filter(p => path.dirname(p).toLowerCase() === path.join(top, 'B').toLowerCase()).length;
    assert.strictEqual(inA, 6, `changed dir A re-stats its files: ${JSON.stringify(calls)}`);
    assert.strictEqual(inB, 0, 'unchanged dir B re-stats nothing');
});

test('new subfolder, deleted file and deleted directory are picked up by revalidate', async () => {
    const root = tempDir();
    const top = build(root);
    const dirB = path.join(top, 'B');
    const idx = new FolderIndex();
    await idx.get([top], null, []);
    fs.mkdirSync(path.join(top, 'New'), { recursive: true });
    fs.writeFileSync(path.join(top, 'New', 'deep.mp4'), 'x');
    fs.rmSync(path.join(dirB, 'a.mp3'));
    fs.rmSync(path.join(top, 'A'), { recursive: true });
    idx.dirty = true;
    const names = sorted(await idx.get([top], null, []));
    assert.deepStrictEqual(names, ['b.mp3', 'c.mp3', 'd.mp3', 'deep.mp4', 'e.mp3']);
});

test('revalidate keeps newest-first order and mtime facts like a fresh scan', async () => {
    const root = tempDir();
    const top = build(root);
    const fresh = new FolderIndex();
    const stale = new FolderIndex();
    await fresh.get([top], null, []);
    await stale.get([top], null, []);
    fs.writeFileSync(path.join(top, 'B', 'newest.mp3'), 'x');
    stale.dirty = true;
    const reval = await stale.get([top], null, []);
    fresh.dirty = true;
    const again = await fresh.get([top], null, []);
    assert.strictEqual(reval[0].name, 'newest.mp3', 'added file sorts newest first');
    assert.deepStrictEqual(reval.map(f => [f.name, !!f.mtime]), again.map(f => [f.name, !!f.mtime]), 'revalidate order and dates equal a fresh scan');
});

// Chunk 86: the directory facts are persisted, so a fresh session revalidates from disk instead of
// walking and statting every file again, and the stats run under a small in-flight pool.
function trackingStats(root) {
    const real = fs.promises.stat;
    let live = 0, max = 0;
    fs.promises.stat = async p => {
        if (typeof p !== 'string' || !path.resolve(p).startsWith(root) || !MEDIA.test(p)) return real(p);
        live += 1;
        max = Math.max(max, live);
        try { await new Promise(r => setTimeout(r, 1)); return await real(p); } finally { live -= 1; }
    };
    return { max: () => max, restore: () => { fs.promises.stat = real; } };
}

test('a persisted cache makes a fresh index revalidate instead of statting every media file', async () => {
    const root = tempDir();
    const top = build(root);
    const cacheFile = path.join(root, 'folder-index.json');
    const first = new FolderIndex({ cacheFile }); await first.get([top], null, []); first.flush();
    assert.ok(fs.existsSync(cacheFile), 'the cache is written after a scan');

    const fresh = new FolderIndex({ cacheFile });
    const { calls, result } = await countingStats(root, () => fresh.get([top], null, []));
    assert.deepStrictEqual(sorted(result), ['1.mp4', '2.mp4', '3.mp4', '4.mp4', '5.mp4', 'a.mp3', 'b.mp3', 'c.mp3', 'd.mp3', 'e.mp3']);
    assert.deepStrictEqual(calls, [], 'loading the cache stats none of the unchanged media files');
});

test('a persisted cache still detects added and deleted files and folders', async () => {
    const root = tempDir();
    const top = build(root);
    const cacheFile = path.join(root, 'folder-index.json');
    const first = new FolderIndex({ cacheFile }); await first.get([top], null, []); first.flush();
    fs.writeFileSync(path.join(top, 'A', '6.mp4'), 'x');
    fs.rmSync(path.join(top, 'B', 'a.mp3'));
    fs.mkdirSync(path.join(top, 'New'), { recursive: true });
    fs.writeFileSync(path.join(top, 'New', 'deep.mp4'), 'x');

    const names = sorted(await new FolderIndex({ cacheFile }).get([top], null, []));
    assert.ok(names.includes('6.mp4') && names.includes('deep.mp4'), `added media found: ${names}`);
    assert.ok(!names.includes('a.mp3'), 'deleted media gone');
});

test('a changed folder list ignores the cache and scans again', async () => {
    const root = tempDir();
    const top = build(root);
    const cacheFile = path.join(root, 'folder-index.json');
    const first = new FolderIndex({ cacheFile }); await first.get([top], null, []); first.flush();
    const names = sorted(await new FolderIndex({ cacheFile }).get([top], null, ['B']));
    assert.deepStrictEqual(names, ['1.mp4', '2.mp4', '3.mp4', '4.mp4', '5.mp4'], 'the excluded folder is left out');
});

test('scan stats files with a bounded number in flight and keeps newest-first order', async () => {
    const root = tempDir();
    const top = path.join(root, 'Big');
    fs.mkdirSync(top, { recursive: true });
    const count = 120;
    const base = new Date(2020, 0, 1).getTime() / 1000;
    for (let i = 0; i < count; i++) {
        const file = path.join(top, `${String(i).padStart(3, '0')}.mp4`);
        fs.writeFileSync(file, 'x');
        fs.utimesSync(file, base + i, base + i);
    }
    const idx = new FolderIndex();
    const t = trackingStats(root);
    let files;
    try { files = await idx.get([top], null, []); idx.flush(); } finally { t.restore(); }
    assert.ok(t.max() <= 24, `at most 24 stats in flight, saw ${t.max()}`);
    const expected = Array.from({ length: count }, (_, i) => `${String(count - 1 - i).padStart(3, '0')}.mp4`);
    assert.deepStrictEqual(files.map(f => f.name), expected, 'newest first');
    assert.ok(files.every(f => f.mtime > 0), 'every file has its date');
});

test('withTimes:false index (youtube shape) revalidates without any stats and keeps filtering', async () => {
    const root = tempDir();
    const top = build(root);
    const idx = new FolderIndex({ withTimes: false, keep: name => name.endsWith('.mp4') });
    await idx.get([top], null, []);
    fs.writeFileSync(path.join(top, 'A', 'extra.mp4'), 'x');
    fs.writeFileSync(path.join(top, 'A', 'nope.mkv'), 'x');
    idx.dirty = true;
    const { calls, result } = await countingStats(root, async () => idx.get([top], null, []));
    assert.deepStrictEqual(sorted(result), ['1.mp4', '2.mp4', '3.mp4', '4.mp4', '5.mp4', 'extra.mp4']);
    assert.deepStrictEqual(calls, []);
});

// Chunk 87: a dirty flag that finds no directory change must not rewrite the 3.3 MB cache; a real
// change still persists the new facts.
function countingWrites(file) {
    const real = fs.writeFileSync, realOpen = fs.openSync;
    let writes = 0;
    fs.writeFileSync = (target, ...rest) => {
        if (String(target).startsWith(file)) writes += 1;
        return real(target, ...rest);
    };
    // writeFileAtomic writes through a file handle (to fsync it), so its open for writing counts too.
    fs.openSync = (target, flags, ...rest) => {
        if (String(target).startsWith(file) && /[wa]/.test(String(flags))) writes += 1;
        return realOpen(target, flags, ...rest);
    };
    return { writes: () => writes, restore: () => { fs.writeFileSync = real; fs.openSync = realOpen; } };
}

test('folders search with sample returns at most n items but the full total', async () => {
    const root = tempDir();
    const top = path.join(root, 'Lib');
    fs.mkdirSync(top, { recursive: true });
    for (let i = 0; i < 10; i++) fs.writeFileSync(path.join(top, `${String(i).padStart(2, '0')}.mp4`), 'x');
    const settings = tempSettings();
    settings.update({ localFolders: [top], scanExclude: [] });
    const r = await folders.search({ query: '', kind: 'video', sample: 3 }, { settings });
    assert.ok(r.items.length <= 3, `sampled items: ${r.items.length}`);
    assert.equal(r.total, 10, 'total is the full matching count');
});

test('an unchanged revalidation does not rewrite the persisted cache', async () => {
    const root = tempDir();
    const top = build(root);
    const cacheFile = path.join(root, 'folder-index.json');
    const idx = new FolderIndex({ cacheFile });
    await idx.get([top], null, []); idx.flush();
    const before = fs.statSync(cacheFile).mtimeMs;
    idx.dirty = true;
    const t = countingWrites(cacheFile);
    try { await idx.get([top], null, []); } finally { t.restore(); }
    assert.equal(t.writes(), 0, 'no cache write when nothing changed');
    assert.equal(fs.statSync(cacheFile).mtimeMs, before, 'the cache file is untouched');

    fs.writeFileSync(path.join(top, 'A', '7.mp4'), 'x');
    idx.dirty = true;
    const t2 = countingWrites(cacheFile);
    let files;
    try { files = await idx.get([top], null, []); idx.flush(); } finally { t2.restore(); }
    assert.ok(files.some(f => f.name === '7.mp4'));
    assert.ok(t2.writes() >= 1, 'a changed directory persists the new facts');
});

test('a watched folder that is deleted stops reporting changes', async () => {
    const top = build(tempDir());
    const index = new FolderIndex();
    index.watch([top]);
    let events = 0;
    index.watchers[0].on('change', () => events++);
    const wait = ms => new Promise(r => setTimeout(r, ms));
    fs.rmSync(top, { recursive: true, force: true });
    await wait(300);
    const settled = events;
    await wait(300);
    const more = events - settled;
    for (const w of index.watchers) w.close();
    assert.equal(more, 0);
    assert.equal(index.dirty, true);
});

test('a briefly unreadable subfolder keeps its known files; a deleted one does not', async t => {
    const top = build(tempDir());
    const sub = path.join(top, 'A');
    fs.mkdirSync(path.join(sub, 'deep'));
    fs.writeFileSync(path.join(sub, 'deep', 'z.mp4'), 'x');
    const idx = new FolderIndex();
    const all = sorted(await idx.get([top], null, []));

    const real = fs.promises.readdir;
    const busy = t.mock.method(fs.promises, 'readdir', (dir, o) => path.resolve(dir) === sub
        ? Promise.reject(Object.assign(new Error('busy'), { code: 'EBUSY' })) : real(dir, o));
    idx.dirty = true;
    assert.deepStrictEqual(sorted(await idx.get([top], null, [])), all);
    busy.mock.restore();

    fs.rmSync(sub, { recursive: true });
    idx.dirty = true;
    assert.deepStrictEqual(sorted(await idx.get([top], null, [])), ['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3', 'e.mp3']);
    for (const w of idx.watchers) w.close();
});

test('one folder with 150,000 files is listed and rechecked', async () => {
    const root = tempDir();
    const top = path.join(root, 'Lib');
    fs.mkdirSync(path.join(top, 'New'), { recursive: true });
    fs.writeFileSync(path.join(top, '1.mp4'), 'x');
    const idx = new FolderIndex({ withTimes: false });
    await idx.get([top], null, []);
    const cache = [...idx.dirs.values()][0];
    cache.files = Array(150000).fill(cache.files[0]);
    assert.equal(idx.flatten().length, 150000);
    fs.writeFileSync(path.join(top, 'New', '2.mp4'), 'x');
    idx.dirty = true;
    assert.equal((await idx.get([top], null, [])).length, 150001);
});
