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

// Illustrations are a Library type of their own: a folder typed Illustration, a save folder, a division.
test('the Library Illustrations tab lists the images of a folder typed Illustration', async () => {
    assert.ok(folders.KINDS.includes('illustration') && folders.TYPES.includes('illustration'));
    const settings = tempSettings({ localFolders: ['/i', '/p'], folderTypes: { '/i': 'illustration', '/p': 'image' } });
    const file = (top, name) => ({ path: `${top}/${name}`, name, rel: name, kind: 'image', size: 1, mtime: 1, top });
    const idx = new folders.FolderIndex();
    idx.get = async () => [file('/i', 'fox.png'), file('/p', 'beach.jpg')];
    folders.__setIndex(idx);
    const names = async kind => String((await folders.search({ query: '', kind, division: kind, page: 1, perPage: 50 }, { settings, tagsOf: () => [] })).items.map(i => i.title));
    assert.match(await names('illustration'), /fox/);
    assert.doesNotMatch(await names('illustration'), /beach/);
    assert.doesNotMatch(await names('image'), /fox/);
});

test('a downloaded illustration saves to Images/Illustrations and the organization accepts its division', () => {
    const { saveGroup, SAVE_DIRS } = require('../plugin/core/library');
    assert.equal(saveGroup({ kind: 'image', illustration: true }), 'illustration');
    assert.equal(SAVE_DIRS.illustration, 'Illustrations');
    assert.ok(require('../plugin/core/organization').DIVISIONS.has('illustration'));
});

// With the organization on (the normal app), the stored division decides the tab.
function orgFixture(types) {
    const fs = require('fs'), path = require('path');
    const { tempDir } = require('./helpers');
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const dir = tempDir();
    const tops = { gif: path.join(dir, 'g'), illustration: path.join(dir, 'i'), texture: path.join(dir, 't'), image: path.join(dir, 'p') };
    const mk = (top, name, kind) => { fs.mkdirSync(tops[top], { recursive: true }); fs.writeFileSync(path.join(tops[top], name), name); return { path: path.join(tops[top], name), top: tops[top], name, rel: name, kind, size: 1, mtime: 1 }; };
    const files = [mk('gif', 'wave.mp4', 'video'), mk('illustration', 'fox.png', 'image'), mk('texture', 'rock.png', 'image'), mk('image', 'beach.jpg', 'image')];
    const values = { localFolders: Object.values(tops), folderTypes: Object.fromEntries(Object.keys(tops).map(k => [tops[k], types[k] || k])), groupOverrides: {}, coverOverrides: {} };
    const settings = { get: k => values[k], update: p => Object.assign(values, p) };
    const makeAsset = f => folders.asset(f, values.folderTypes[f.top]);
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json'), downloads: () => [] });
    const idx = new folders.FolderIndex();
    idx.get = async () => files;
    folders.__setIndex(idx);
    folders.setOrganization(org);
    const titles = async kind => (await folders.search({ query: '', kind, division: kind, page: 1, perPage: 50 }, { settings, tagsOf: () => [] })).items.map(i => i.title);
    return { org, files, values, settings, tops, refresh: () => org.refresh(files, settings, makeAsset), titles };
}

test('with the organization on, GIF, Illustration and Texture folders fill their own tabs', async t => {
    t.after(() => folders.setOrganization(null));
    const f = orgFixture({});
    f.refresh();
    assert.deepStrictEqual(await f.titles('gif'), ['wave']);
    assert.deepStrictEqual(await f.titles('video'), []);
    assert.deepStrictEqual(await f.titles('illustration'), ['fox']);
    assert.deepStrictEqual(await f.titles('texture'), ['rock']);
    assert.deepStrictEqual(await f.titles('image'), ['beach']);
    const d = f.org.overview().divisions;
    assert.deepStrictEqual(['gif', 'illustration', 'texture'].map(k => d[k].flatMap(x => x.files.map(y => y.name))), [['wave.mp4'], ['fox.png'], ['rock.png']]);
});

test('retyping a folder to GIF or Illustration re-sorts files already in the organization', async t => {
    t.after(() => folders.setOrganization(null));
    const f = orgFixture({ gif: 'video', illustration: 'image' });
    f.refresh();
    assert.deepStrictEqual(await f.titles('video'), ['wave']);
    f.values.folderTypes = { ...f.values.folderTypes, [f.tops.gif]: 'gif', [f.tops.illustration]: 'illustration' };
    f.refresh();
    assert.deepStrictEqual([await f.titles('gif'), await f.titles('video'), await f.titles('illustration')], [['wave'], [], ['fox']]);
    f.values.folderTypes = { ...f.values.folderTypes, [f.tops.illustration]: 'image' };
    f.refresh();
    assert.deepStrictEqual([await f.titles('illustration'), (await f.titles('image')).sort()], [[], ['beach', 'fox']]);
});
