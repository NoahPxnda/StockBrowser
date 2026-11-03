const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { groupFiles } = require('../plugin/core/foldergroups');
const folders = require('../plugin/core/sources/folders');
const { groupCover } = require('../plugin/core/covers');
const { SYSTEM } = require('../plugin/core/assistant');
const { tempSettings, tempDir } = require('./helpers');

const top = path.resolve('/music/Racing Apex');
const track = (name, dir = top) => ({ path: path.join(dir, name), top, kind: 'audio', name });

test('loose tracks of a Music folder form an album from their tags', () => {
    const files = [track('01.mp3'), track('02.mp3'), track('03.mp3'), track('single.mp3')];
    const meta = { [files[0].path]: { album: 'Racing Apex' }, [files[1].path]: { album: 'Racing Apex' }, [files[2].path]: { album: 'racing apex' }, [files[3].path]: { album: 'Other' } };
    const { groups, member } = groupFiles(files, () => 'music', p => meta[p]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].title, 'Racing Apex');
    assert.equal(groups[0].files.length, 3);
    assert.ok(groups[0].virtual);
    assert.ok(!member.has(files[3].path), 'a lone track with an album tag stays a single');
    assert.equal(groupFiles(files, () => 'music').groups.length, 0, 'no tags known yet: nothing grouped');
});

test('the panel\'s own "YouTube" folder is left out of the Folders tab, other folders stay', async () => {
    const dir = tempDir();
    const music = path.join(dir, 'Music');
    for (const sub of ['youtube', 'Album One']) {
        fs.mkdirSync(path.join(music, sub), { recursive: true });
        fs.writeFileSync(path.join(music, sub, 'a.mp3'), 'x');
        fs.writeFileSync(path.join(music, sub, 'b.mp3'), 'x');
    }
    const settings = tempSettings({ localFolders: [music], folderTypes: { [music]: 'music' } });
    const r = await folders.search({ query: '', kind: 'audio', page: 1, perPage: 50, groups: true }, { settings });
    assert.deepEqual(r.items.map(i => i.title), ['Album One']);
});

test('a cover the user chose wins over the folder picture', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'cover.jpg'), 'folder');
    const mine = path.join(dir, 'mine.png');
    fs.writeFileSync(mine, 'mine');
    const group = { id: 'g1', type: 'album', dir };
    assert.equal(await groupCover(group, { custom: () => mine }), mine);
    assert.equal(await groupCover(group, { custom: () => null }), path.join(dir, 'cover.jpg'));
});

test('the assistant is told grouping songs into albums is a suggestion only', () => {
    assert.match(SYSTEM, /album/i);
    assert.match(SYSTEM, /never move, rename or delete files/);
});
