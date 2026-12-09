// Chunk 281: JSON files are replaced whole or not at all.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, tempSettings } = require('./helpers');
const { writeJsonAtomic } = require('../plugin/core/jsonfile');
const { YtDlp } = require('../plugin/core/ytdlp');

test('writeJsonAtomic writes the data and leaves no temp file', () => {
    const dir = tempDir('jat-'), file = path.join(dir, 'a.json');
    writeJsonAtomic(file, { a: 1 });
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { a: 1 });
    assert.deepEqual(fs.readdirSync(dir), ['a.json']);
});

test('writeJsonAtomic keeps the old file intact when the write throws', () => {
    const dir = tempDir('jat-'), file = path.join(dir, 'a.json');
    writeJsonAtomic(file, { old: true });
    const circular = {}; circular.self = circular;
    assert.throws(() => writeJsonAtomic(file, circular));
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { old: true });
    const real = fs.writeFileSync;
    fs.writeFileSync = () => { throw new Error('disk full'); };
    try { assert.throws(() => writeJsonAtomic(file, { new: true }), /disk full/); } finally { fs.writeFileSync = real; }
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { old: true });
    assert.deepEqual(fs.readdirSync(dir), ['a.json']);
});

test('ytdlp.find called three times at once runs one discovery', async () => {
    const run = async n => {
        let began = 0;
        const y = new YtDlp(tempSettings());
        y.log = { begin: () => { began++; return () => {}; } };
        await Promise.allSettled(Array.from({ length: n }, () => y.find()));
        return began;
    };
    const one = await run(1);
    assert.equal(await run(3), one);
});
