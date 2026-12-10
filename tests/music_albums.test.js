const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const folders = require('../plugin/core/sources/folders');
const { groupCover } = require('../plugin/core/covers');
const { tempSettings, tempDir } = require('./helpers');

const top = path.resolve('/music/Racing Apex');
const track = (name, dir = top) => ({ path: path.join(dir, name), top, kind: 'audio', name });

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
    assert.deepEqual(r.items.map(i => i.title).sort(), ['a', 'b'], 'only the two files of Album One, ungrouped');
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

test('a franchise whose first track has no picture borrows the first album cover it finds', async () => {
    const dir = tempDir();
    const art = path.join(dir, 'art.jpg');
    fs.writeFileSync(art, 'art');
    const localMedia = { embeddedCover: async file => file === 'b.mp3' ? art : null };
    const album = (id, first) => ({ id, type: 'album', virtual: true, first });
    const group = { id: 'f', type: 'franchise', dir, first: 'a.mp3', albums: [album('a', 'a.mp3'), album('b', 'b.mp3')] };
    assert.equal(await groupCover(group, { localMedia }), art);
});

test('a franchise borrows an album\x27s saved online cover without asking the network', async () => {
    const cacheDir = tempDir();
    const id = require('crypto').createHash('sha1').update('second|').digest('hex').slice(0, 20);
    const saved = path.join(cacheDir, `mb-${id}.jpg`);
    fs.writeFileSync(saved, 'art');
    const localMedia = { embeddedCover: async () => null, tags: async () => null };
    const album = title => ({ id: title, type: 'album', virtual: true, first: `${title}.mp3`, album: title });
    const group = { id: 'f', type: 'franchise', dir: tempDir(), first: 'a.mp3', albums: [album('First'), album('Second')] };
    const fetchFn = () => assert.fail('no network');
    assert.equal(await groupCover(group, { localMedia, online: true, fetchFn, cacheDir }), saved);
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
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'plugin', 'index.html'), 'utf8'), /class="pop" tabindex="-1"/);
});

test('cover choices also come from iTunes and Deezer, also when MusicBrainz is busy', async () => {
    const { coverCandidates } = require('../plugin/core/covers');
    const fetchFn = async url => {
        if (/musicbrainz/.test(url)) return { ok: false };
        if (/itunes/.test(url)) return { ok: true, json: async () => ({ results: [{ collectionName: 'Danganronpa 2 OST', artistName: 'Masafumi Takada', artworkUrl100: 'https://is1-ssl.mzstatic.com/a/100x100bb.jpg', releaseDate: '2012-01-01' }] }) };
        return { ok: true, json: async () => ({ data: [{ title: 'Danganronpa 2', artist: { name: 'X' }, cover_medium: 'https://cdn-images.dzcdn.net/m.jpg', cover_xl: 'https://cdn-images.dzcdn.net/x.jpg' }] }) };
    };
    const list = await coverCandidates({ album: 'Danganronpa 2' }, { fetchFn });
    assert.equal(list.length, 2);
    assert.match(list[0].url, /600x600bb/);
});

test('groupsOnly search returns groups alone, franchises first, loose albums by name', async t => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'a.mp3'), 'x');
    fs.writeFileSync(path.join(dir, 'b.mp3'), 'x');
    const settings = tempSettings({ localFolders: [dir], folderTypes: { [dir]: 'music' } });
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const org = new LibraryOrganization({ file: path.join(settings.get('libraryDir'), 'organization.json') });
    folders.setOrganization(org); t.after(() => folders.setOrganization(null));
    const search = extra => folders.search({ query: '', kind: 'audio', page: 1, perPage: 50, groups: true, ...extra }, { settings });
    await search();
    for (const [label, role] of [['Disc 10', 'set'], ['Disc 2', 'set'], ['Zed', 'umbrella']]) org.edit({ action: 'create', division: 'music', role, label, expectedRevision: org.current().revision });
    assert.equal((await search({ groupsOnly: true })).total, 0); // empty groups: Edit library only
    const zed = org.current().state.groups.find(g => g.label.value === 'Zed').id;
    org.edit({ action: 'create', division: 'music', role: 'set', label: 'Hollow', parentId: zed, expectedRevision: org.current().revision });
    assert.deepEqual((await folders.openGroup(zed, { settings })).items, []);
    org.showEmpty = true;
    const only = await search({ groupsOnly: true });
    assert.deepEqual(only.items.map(i => i.title), ['Zed', 'Disc 2', 'Disc 10']);
    assert.equal(only.total, 3);
    const all = await search();
    assert.deepEqual(all.items.slice(0, 3).map(i => i.title), ['Zed', 'Disc 2', 'Disc 10']);
    assert.equal(all.total, 5);
});
