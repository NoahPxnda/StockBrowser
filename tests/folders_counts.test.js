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
