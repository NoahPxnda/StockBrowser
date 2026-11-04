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

test('cover choices: releases from MusicBrainz with their Cover Art Archive pictures, one per release group', async () => {
    const { coverCandidates } = require('../plugin/core/covers');
    const body = { releases: [
        { id: 'r1', title: 'Racing Apex', date: '2019-05-01', 'artist-credit': [{ name: 'Kai' }], 'release-group': { id: 'g1' } },
        { id: 'r2', title: 'Racing Apex (Deluxe)', date: '2020', 'artist-credit': [{ name: 'Kai' }], 'release-group': { id: 'g1' } },
        { id: 'r3', title: 'Racing Apex II', date: '', 'artist-credit': [{ name: 'Kai' }], 'release-group': { id: 'g2' } },
    ] };
    const list = await coverCandidates({ album: 'Racing Apex', artist: 'Kai' }, { fetchFn: async () => ({ ok: true, json: async () => body }) });
    assert.deepEqual(list.map(c => c.label), ['Racing Apex · Kai · 2019 · MusicBrainz', 'Racing Apex II · Kai · MusicBrainz']);
    assert.equal(list[0].thumb, 'https://coverartarchive.org/release/r1/front-250');
});

test('the player takes focus itself, not the X button, so Space cannot close a clip', () => {
    const app = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'js', 'app.js'), 'utf8');
    assert.ok(!/\$\('#pClose'\)\.focus\(\)/.test(app));
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'plugin', 'index.html'), 'utf8'), /class="player-card" tabindex="-1"/);
});
