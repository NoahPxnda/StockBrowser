const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { FolderIndex } = require('../plugin/core/sources/folders');
const { tempDir } = require('./helpers');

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
