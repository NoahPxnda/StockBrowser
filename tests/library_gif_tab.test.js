const test = require('node:test');
const assert = require('node:assert');
const folders = require('../plugin/core/sources/folders');
const { tempSettings } = require('./helpers');

// The Library has a GIFs tab: a folder typed GIF holds video clips, and they show there (not under Videos).
test('the Library GIFs tab lists the clips of a folder typed GIF', async () => {
    assert.ok(folders.KINDS.includes('gif'));
    const settings = tempSettings({ localFolders: ['/g', '/v'], folderTypes: { '/g': 'gif', '/v': 'video' } });
    const file = (top, name) => ({ path: `${top}/${name}`, name, rel: name, kind: 'video', size: 1, mtime: 1, top });
    const idx = new folders.FolderIndex();
    idx.get = async () => [file('/g', 'wave.mp4'), file('/v', 'beach.mp4')];
    folders.__setIndex(idx);
    const names = async kind => (await folders.search({ query: '', kind, division: kind, page: 1, perPage: 50 }, { settings, tagsOf: () => [] })).items.map(i => i.title || i.name);
    assert.deepStrictEqual((await names('gif')).length, 1);
    assert.match(String(await names('gif')), /wave/);
    assert.doesNotMatch(String(await names('video')), /wave/);
});
