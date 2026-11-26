const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const folders = require('../plugin/core/sources/folders');
const { tempDir, tempSettings } = require('./helpers');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');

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
    const insideChild = { path: path.join(c, 'cover.png'), kind: 'image' };
    assert.strictEqual(folders.typeAllows(settings)(insideChild), false);
    settings.update({ folderTypes: { [a]: 'music' } });
    assert.strictEqual(folders.typeAllows(settings)(insideChild), true, 'the registered Auto child overrides the parent filter');
});

test('marking a nested folder Sound reclassifies tracks already organized under a Music parent', async t => {
    const parent = path.join(tempDir(), 'A'), child = path.join(parent, 'B'), deeper = path.join(child, 'deeper');
    fs.mkdirSync(deeper, { recursive: true });
    fs.writeFileSync(path.join(parent, 'song.wav'), 'x');
    fs.writeFileSync(path.join(deeper, 'hit.wav'), 'x');
    const settings = tempSettings({ localFolders: [parent], folderTypes: { [parent]: 'music' } });
    const organization = new LibraryOrganization({ file: path.join(path.dirname(settings.file), 'organization.json') });
    folders.setOrganization(organization);
    t.after(() => folders.setOrganization(null));
    const search = async division => (await folders.search({ kind: 'audio', division, page: 1, perPage: 20 }, { settings })).items.map(x => x.title).sort();
    assert.deepStrictEqual(await search('music'), ['hit', 'song']);
    settings.update({ localFolders: [parent, child], folderTypes: { [parent]: 'music', [child]: 'sound' } });
    assert.deepStrictEqual(await search('sfx'), ['hit']);
    assert.deepStrictEqual(await search('music'), ['song']);
    const revision = organization.current().revision;
    await search('sfx');
    assert.strictEqual(organization.current().revision, revision);
    assert.deepStrictEqual(await folders.folderCounts(settings), { [parent]: { shown: 1, skipped: 0 }, [child]: { shown: 1, skipped: 0 } });
    settings.update({ localFolders: [parent], folderTypes: { [parent]: 'music' } });
    assert.deepStrictEqual(await search('music'), ['hit', 'song'], 'removing the child rule restores the parent type');
});
