const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const folders = require('../plugin/core/sources/folders');
const { tempDir, tempSettings } = require('./helpers');

// Chunk 194: Settings shows per-folder found/skipped counts; a rescan sees new files at once.
test('folderCounts counts shown and skipped files, sees new files after rescan, and Auto skips none', async () => {
    const top = path.join(tempDir(), 'Lib');
    fs.mkdirSync(top, { recursive: true });
    for (const f of ['a.mp4', 'b.mp4', 'c.png', 'd.wav']) fs.writeFileSync(path.join(top, f), 'x');
    const settings = tempSettings({ localFolders: [top], folderTypes: { [top]: 'video' } });
    assert.deepStrictEqual((await folders.folderCounts(settings))[top], { shown: 2, skipped: 2 });
    fs.writeFileSync(path.join(top, 'e.mp4'), 'x');
    folders.rescan();
    assert.deepStrictEqual((await folders.folderCounts(settings))[top], { shown: 3, skipped: 2 });
    settings.update({ folderTypes: { [top]: 'auto' } });
    assert.deepStrictEqual((await folders.folderCounts(settings))[top], { shown: 5, skipped: 0 });
    const kinds = (await folders.allFiles(settings)).map(x => x.asset.kind).sort();
    assert.deepStrictEqual(kinds, ['audio', 'image', 'video', 'video', 'video']);
});

test('a folder added inside another added folder keeps its own type and is listed once', async () => {
    const a = path.join(tempDir(), 'A');
    const c = path.join(a, 'C');
    fs.mkdirSync(c, { recursive: true });
    fs.writeFileSync(path.join(a, 'song.wav'), 'x');
    fs.writeFileSync(path.join(c, 'hit.wav'), 'x');
    const settings = tempSettings({ localFolders: [a, c], folderTypes: { [a]: 'music', [c]: 'sound' } });
    folders.rescan();
    const items = await folders.allFiles(settings);
    const cat = items.map(x => x.asset.category).sort();
    assert.deepStrictEqual(cat, ['music', 'sfx']);
    assert.strictEqual(items.length, 2);
});
