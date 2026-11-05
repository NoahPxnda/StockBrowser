const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { FolderIndex } = require('../plugin/core/sources/folders');
const { tempDir } = require('./helpers');

test('scan skips excluded subfolders by path and by name pattern, and they come back when removed', async () => {
    const root = tempDir();
    const top = path.join(root, 'Lib');
    for (const d of ['Keep', 'Old', 'Keep/Samples', 'Keep/backup-2020']) fs.mkdirSync(path.join(top, d), { recursive: true });
    for (const f of ['Keep/a.mp3', 'Old/b.mp3', 'Keep/Samples/c.mp3', 'Keep/backup-2020/d.mp3']) fs.writeFileSync(path.join(top, f), 'x');
    const names = async ex => (await new FolderIndex({ withTimes: false }).get([top], null, ex)).map(f => f.name).sort();
    assert.deepStrictEqual(await names([]), ['a.mp3', 'b.mp3', 'c.mp3', 'd.mp3']);
    assert.deepStrictEqual(await names([path.join(top, 'Old')]), ['a.mp3', 'c.mp3', 'd.mp3']);
    assert.deepStrictEqual(await names(['samples', '*BACKUP*']), ['a.mp3', 'b.mp3']);
    // A changed list rescans the same index instance (old entries disappear).
    const idx = new FolderIndex({ withTimes: false });
    assert.strictEqual((await idx.get([top], null, [])).length, 4);
    assert.strictEqual((await idx.get([top], null, ['Old'])).length, 3);
});
