const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { Tags } = require('../plugin/core/tags');
const { Library } = require('../plugin/core/library');
const { Settings } = require('../plugin/core/settings');

function fixture(downloads = []) {
    const dir = tempDir();
    const roots = ['music-a', 'music-b', 'video'].map(name => path.join(dir, name));
    const file = (root, name, kind) => {
        const full = path.join(root, 'JoJo', name);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, name);
        return { path: full, top: root, root, name, rel: `JoJo/${name}`, kind };
    };
    const songs = roots.slice(0, 2).map(root => file(root, 'track.mp3', 'audio'));
    const videos = [file(roots[2], 'S01E01.mkv', 'video'), file(roots[2], 'S01E02.mkv', 'video')];
    const albums = songs.map(f => ({ type: 'album', title: 'JoJo', artist: 'Artist', kind: 'audio', dir: path.dirname(f.path), top: f.top, files: [f] }));
    const season = { type: 'season', title: 'Season 1', number: 1, group: 'Episodes', kind: 'video', dir: path.dirname(videos[0].path), top: roots[2], files: videos };
    const series = { type: 'series', title: 'JoJo', kind: 'video', dir: season.dir, top: roots[2], files: videos, seasons: [season] };
    season.series = series;
    const values = { localFolders: roots, folderTypes: Object.fromEntries(roots.map((root, i) => [root, i === 2 ? 'video' : 'music'])), groupOverrides: {}, coverOverrides: {} };
    const settings = { file: path.join(dir, 'settings.json'), get: key => values[key], update: patch => Object.assign(values, patch) };
    const files = [...songs, ...videos];
    const groups = [...albums, series];
    const makeAsset = f => folders.asset(f, f.kind === 'audio' ? 'music' : 'video');
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json'), downloads: () => downloads });
    // Groups come from an organization stored earlier; refresh() itself groups nothing.
    const refresh = (nextFiles = files, nextGroups = groups) => {
        if (!org.store.load()) org.store.reconcile({ soundKeys: new Set(), inventory: nextFiles.map(f => ({ ...makeAsset(f), path: f.path })), groups: nextGroups, groupOverrides: {}, coverOverrides: {} });
        return org.refresh(nextFiles, settings, makeAsset);
    };
    return { dir, roots, songs, videos, files, groups, settings, org, refresh, makeAsset };
}

test('a new install scans existing and newly added media as ungrouped and keeps manual groups', t => {
    const f = fixture();
    const settings = new Settings(f.settings.file);
    settings.update({ localFolders: f.roots, folderTypes: { [f.roots[0]]: 'music', [f.roots[2]]: 'video' } });
    t.after(() => folders.setOrganization(null));
    const refresh = (org, config) => {
        folders.setOrganization(org);
        return folders.groupsOf(f.files, config);
    };
    assert.equal(refresh(f.org, settings).groups.length, 0);
    assert.equal(f.org.overview().ungrouped, f.files.length);
    assert.equal(f.org.overview().divisions.sfx[0].files[0].key, folders.fileKey(f.songs[1]));

    const keys = [folders.fileKey(f.songs[0])];
    f.org.edit({ action: 'create', keys, label: 'My album', expectedRevision: f.org.current().revision });
    f.files.push({ ...f.videos[0], path: path.join(f.roots[2], 'JoJo', 'S01E03.mkv'), name: 'S01E03.mkv' });
    const reopened = new LibraryOrganization({ file: f.org.store.file });
    assert.deepEqual(refresh(reopened, new Settings(settings.file)).groups.map(g => g.title), ['My album']);
    assert.equal(reopened.overview().ungrouped, f.files.length - keys.length);
});

test('facade migration keeps same-name groups scoped across roots and divisions through reopen', () => {
    const f = fixture();
    const projection = f.refresh();
    assert.equal(projection.groups.filter(g => g.title === 'JoJo').length, 3);
    const ids = projection.groups.map(g => g.id);
    assert.equal(new Set(ids).size, 3);
    for (const g of projection.groups) assert.ok(g.files.every(file => (g.division === 'music') === (file.kind === 'audio')));
    const originalKeys = f.files.map(folders.fileKey);
    assert.deepEqual(f.org.doc.state.assets.map(a => a.key), originalKeys);
    assert.equal(f.org.context(originalKeys[0]), 'JoJo');
    const reopened = new LibraryOrganization({ file: f.org.store.file });
    const again = reopened.refresh(f.files, f.settings, f.makeAsset);
    assert.deepEqual(again.groups.map(g => g.id), ids);
    assert.equal(reopened.doc.revision, 0);
    for (const file of f.files) assert.equal(fs.readFileSync(file.path, 'utf8'), file.name);
});

test('warmed organization lookups follow edits, undo, external reload and new inventory', () => {
    const downloads = [];
    const f = fixture(downloads);
    const album = f.refresh().groups.find(g => g.division === 'music');
    const file = album.files[0];
    const asset = f.makeAsset(file);
    assert.equal(f.org.context(asset.key), 'JoJo');
    assert.equal(f.org.asset(asset).category, 'music');
    f.org.rename(album.id, 'Edited album', undefined, f.org.doc.revision);
    assert.equal(f.org.asset(asset).organizationPath, 'Edited album');
    f.org.doc = f.org.store.undo(f.org.doc.revision);
    assert.equal(f.org.context(asset.key), 'JoJo');
    const external = new LibraryOrganization({ file: f.org.store.file });
    external.current();
    external.rename(album.id, 'External album', undefined, external.doc.revision);
    f.org.current();
    assert.equal(f.org.context(asset.key), 'External album');
    f.org.change(s => { s.groups.find(g => g.id === album.id).aliases = { value: ['Search alias'], origin: 'manual' }; });
    assert.equal(f.org.context(asset.key), 'External album / Search alias');
    assert.equal(f.org.asset(asset).organizationPath, 'External album');
    const sound = path.join(f.dir, 'new-sound.wav');
    fs.writeFileSync(sound, 'fixture');
    downloads.push({ key: 'download:audio:new', kind: 'audio', category: 'sfx', title: 'New sound', localFile: sound });
    f.refresh();
    assert.equal(f.org.asset({ key: 'download:audio:new', kind: 'audio' }).category, 'sfx');
    assert.equal(f.org.context(asset.key), 'External album / Search alias');
    assert.equal(f.org.context('missing'), '');
});

test('manual group edits preserve album identity, division, restart, undo, and files', () => {
    const f = fixture();
    const music = f.refresh().groups.filter(g => g.division === 'music');
    const ids = music.map(g => g.id);
    const videoId = f.org.doc.state.groups.find(g => g.division === 'video' && g.role === 'umbrella').id;
    const original = new Map(f.files.map(file => [file.path, fs.readFileSync(file.path, 'utf8')]));
    const edit = (action, keys, other = {}) => f.org.edit({ action, keys, expectedRevision: f.org.doc.revision, ...other });
    edit('create', ids, { label: 'Danganronpa' });
    const parent = f.org.doc.state.groups.find(g => g.label.value === 'Danganronpa');
    assert.equal(parent.role, 'umbrella');
    assert.deepEqual(f.org.doc.state.groups.filter(g => ids.includes(g.id)).map(g => g.parent.value), [parent.id, parent.id]);
    assert.equal(f.org.doc.state.groups.find(g => g.id === videoId).label.value, 'JoJo');
    assert.deepEqual(f.org.project(f.files).groups.find(g => g.id === parent.id).albums.map(a => a.id).sort(), [...ids].sort());
    assert.throws(() => f.org.change(s => { s.groups.find(g => g.id === parent.id).label = { value: 'AI replacement', origin: 'ai' }; }, f.org.doc.revision, 'ai'), /protected/);
    edit('remove', [ids[0]]);
    assert.equal(f.org.doc.state.groups.find(g => g.id === ids[0]).parent.value, null);
    edit('move', [ids[0]], { targetId: parent.id });
    edit('rename', [ids[0]], { label: music[1].title });
    assert.equal(f.org.doc.state.groups.filter(g => ids.includes(g.id)).length, 2, 'same name does not merge');
    const beforeMerge = f.org.doc.revision;
    edit('merge', [ids[0]], { targetId: ids[1] });
    assert.ok(f.org.doc.state.groups.some(g => g.id === ids[1]));
    assert.ok(!f.org.doc.state.groups.some(g => g.id === ids[0]));
    assert.ok(f.org.doc.state.groups.some(g => g.id === parent.id), 'explicit parent survives one child');
    assert.equal(f.org.doc.revision, beforeMerge + 1);
    const reopened = new LibraryOrganization({ file: f.org.store.file });
    reopened.refresh(f.files, f.settings, f.makeAsset);
    assert.ok(reopened.doc.state.groups.some(g => g.id === ids[1]));
    reopened.doc = reopened.store.undo(reopened.doc.revision);
    assert.ok(reopened.doc.state.groups.some(g => g.id === ids[0]));
    assert.ok(reopened.doc.state.groups.some(g => g.id === parent.id));
    for (const [file, content] of original) assert.equal(fs.readFileSync(file, 'utf8'), content);
});

test('sections keep IDs, batch membership, order, revision and undo across a rescan', () => {
    const f = fixture();
    const groups = f.refresh().groups;
    const video = groups.find(g => g.division === 'video');
    const music = groups.filter(g => g.division === 'music');
    f.org.edit({ action: 'create', keys: music.map(g => g.id), label: 'Music parent', expectedRevision: f.org.doc.revision });
    const parent = f.org.doc.state.groups.find(g => g.label.value === 'Music parent');
    const edit = (groupId, action, rest = {}) => f.org.editSections({ groupId, action, expectedRevision: f.org.doc.revision, ...rest });
    edit(video.id, 'create', { label: 'JoJo clips' });
    edit(parent.id, 'create', { label: 'JoJo clips' });
    const videoSection = f.org.doc.state.sections.find(s => s.groupId === video.id && s.label.value === 'JoJo clips');
    const musicSection = f.org.doc.state.sections.find(s => s.groupId === parent.id && s.label.value === 'JoJo clips');
    assert.notEqual(videoSection.id, musicSection.id);
    const child = f.org.doc.state.groups.find(g => g.parent?.value === video.id);
    edit(video.id, 'assign', { keys: [child.id], destinationId: videoSection.id });
    edit(parent.id, 'assign', { keys: music.map(g => g.id), destinationId: musicSection.id });
    edit(video.id, 'rename', { sectionId: videoSection.id, label: 'Clips and edits' });
    assert.equal(f.org.doc.state.groups.find(g => g.id === child.id).section.value, videoSection.id);
    assert.equal(f.org.doc.state.sections.find(s => s.id === musicSection.id).label.value, 'JoJo clips');
    const sectionIds = f.org.doc.state.sections.filter(s => s.groupId === video.id).map(s => s.id);
    edit(video.id, 'reorderSections', { order: sectionIds.toReversed() });
    edit(parent.id, 'reorderMembers', { sectionId: musicSection.id, order: music.map(g => g.id).toReversed() });
    const reopened = new LibraryOrganization({ file: f.org.store.file });
    reopened.refresh(f.files, f.settings, f.makeAsset);
    assert.equal(reopened.doc.state.sections.find(s => s.id === videoSection.id).label.value, 'Clips and edits');
    assert.deepEqual(reopened.project(f.files).byId.get(parent.id).albums.map(g => g.id), music.map(g => g.id).toReversed());
    const before = fs.readFileSync(f.org.store.file, 'utf8');
    assert.throws(() => edit(video.id, 'assign', { keys: music.map(g => g.id), destinationId: videoSection.id }), /another group/);
    assert.throws(() => edit(video.id, 'remove', { sectionId: videoSection.id, destinationId: musicSection.id }), /another section/);
    assert.throws(() => f.org.editSections({ groupId: video.id, action: 'rename', sectionId: videoSection.id, label: 'Stale', expectedRevision: 0 }), { code: 'STALE' });
    assert.equal(fs.readFileSync(f.org.store.file, 'utf8'), before);
    edit(video.id, 'remove', { sectionId: videoSection.id, destinationId: null });
    assert.equal(f.org.doc.state.groups.find(g => g.id === child.id).section.value, null);
    assert.equal(f.org.project(f.files).byId.get(child.id).section, '');
    f.org.doc = f.org.store.undo(f.org.doc.revision);
    assert.equal(f.org.doc.state.groups.find(g => g.id === child.id).section.value, videoSection.id);
});

test('a divider can be created right after another one; without one it goes to the end', () => {
    const f = fixture();
    const video = f.refresh().groups.find(g => g.division === 'video');
    const create = (label, rest = {}) => f.org.editSections({ groupId: video.id, action: 'create', label, expectedRevision: f.org.doc.revision, ...rest });
    const mine = () => f.org.doc.state.sections.filter(s => s.groupId === video.id);
    const order = () => mine().sort((a, b) => a.order.value - b.order.value).map(s => s.label.value).filter(label => ['One', 'Between', 'Two', 'Last'].includes(label));
    create('One');
    create('Two');
    create('Between', { after: mine().find(s => s.label.value === 'One').id });
    create('Last');
    assert.deepEqual(order(), ['One', 'Between', 'Two', 'Last']);
    assert.throws(() => create('Nowhere', { after: 'gone' }), /library changed/);
});

test('episode fallback is numeric and manual order wins after restart', () => {
    const f = fixture();
    const folder = f.roots[2];
    const add = number => {
        const name = `S01E${String(number).padStart(2, '0')}.mkv`, full = path.join(folder, 'JoJo', name);
        fs.writeFileSync(full, name);
        return { path: full, top: folder, root: folder, name, rel: `JoJo/${name}`, kind: 'video' };
    };
    const extra = [add(10), add(3)];
    const files = [...f.files, ...extra];
    f.groups[2].files.push(...extra);
    f.groups[2].seasons[0].files.push(...extra);
    f.refresh(files);
    const season = f.org.doc.state.groups.find(g => g.division === 'video' && g.role === 'set');
    const names = org => org.project(files).byId.get(season.id).files.map(x => x.name);
    assert.deepEqual(names(f.org), ['S01E01.mkv', 'S01E02.mkv', 'S01E03.mkv', 'S01E10.mkv']);
    const order = f.org.project(files).byId.get(season.id).files.map(folders.fileKey).toReversed();
    f.org.editSections({ action: 'reorderMembers', groupId: season.id, order, expectedRevision: f.org.doc.revision });
    const reopened = new LibraryOrganization({ file: f.org.store.file });
    reopened.refresh(files, f.settings, f.groups, f.makeAsset);
    assert.deepEqual(names(reopened), ['S01E10.mkv', 'S01E03.mkv', 'S01E02.mkv', 'S01E01.mkv']);
});

test('sound pack sections stay within the sound division', () => {
    const f = fixture();
    f.refresh();
    const music = f.org.doc.state.groups.find(g => g.division === 'music');
    const key = f.org.doc.state.placements.find(p => p.groupId.value === music.id).assetKey;
    f.org.change(s => {
        const group = s.groups.find(g => g.id === music.id);
        group.division = 'sfx';
        group.metadata = { value: { ...group.metadata.value, legacyType: 'pack' }, origin: 'manual' };
        s.assets.find(a => a.key === key).division = 'sfx';
    });
    f.org.editSections({ action: 'create', groupId: music.id, label: 'Impacts', expectedRevision: f.org.doc.revision });
    const section = f.org.doc.state.sections.find(s => s.groupId === music.id);
    f.org.editSections({ action: 'assign', groupId: music.id, destinationId: section.id, keys: [key], expectedRevision: f.org.doc.revision });
    assert.equal(f.org.doc.state.placements.find(p => p.assetKey === key).section.value, section.id);
    assert.equal(f.org.project(f.files).byId.get(music.id).type, 'pack');
});

test('manual batches reject stale, duplicate, missing and cross-division keys atomically', () => {
    const f = fixture();
    const groups = f.refresh().groups;
    const albums = groups.filter(g => g.division === 'music');
    const video = groups.find(g => g.division === 'video');
    const key = folders.fileKey(f.songs[0]);
    const edit = (keys, other = {}) => f.org.edit({ action: 'create', keys, label: 'New', expectedRevision: 0, ...other });
    const before = fs.readFileSync(f.org.store.file, 'utf8');
    assert.throws(() => edit([albums[0].id, video.id]), /division/);
    assert.throws(() => edit([albums[0].id, key]), /groups or files/);
    assert.throws(() => edit([key, 'missing']), /changed/);
    assert.throws(() => edit([key, key]), /distinct/);
    assert.throws(() => edit([key], { label: ' ' }), /name/);
    assert.throws(() => edit([key], { expectedRevision: 5 }), /library changed/);
    assert.equal(fs.readFileSync(f.org.store.file, 'utf8'), before);
});

test('moving one file clears only its ungrouped suppression', () => {
    const f = fixture();
    const albums = f.refresh().groups.filter(g => g.division === 'music');
    const [first, second] = f.songs.map(folders.fileKey);
    f.org.edit({ action: 'remove', keys: [first, second], expectedRevision: 0 });
    f.org.edit({ action: 'create', keys: [first], label: 'New', expectedRevision: 1 }); // both albums vanished when emptied
    assert.ok(!f.org.doc.state.exclusions.some(e => e.assetKey === first && e.kind === 'ungrouped'));
    assert.ok(f.org.doc.state.exclusions.some(e => e.assetKey === second && e.kind === 'ungrouped'));
});

test('stable group tags reach music and video members without mixing their groups', () => {
    const f = fixture();
    const albums = f.refresh().groups.filter(g => g.division === 'music');
    f.org.join(albums[0].id, 'JoJo', f.org.doc.revision);
    const music = f.org.project(f.files).groups.find(g => g.type === 'franchise');
    f.org.join(albums[1].id, music.id, f.org.doc.revision);
    f.org.metadata(music.id, 'tag', 'JOJO', f.org.doc.revision);
    const projected = f.org.project(f.files);
    const video = projected.groups.find(g => g.division === 'video');
    assert.equal(video.franchise, true);
    assert.equal(video.music, 2);
    assert.equal(projected.tagByKey.get(folders.fileKey(f.songs[0])), 'JOJO');
    assert.equal(projected.tagByKey.get(folders.fileKey(f.videos[0])), 'JOJO');
    assert.ok(projected.groups.every(g => g.files.every(file => (g.division === 'music') === (file.kind === 'audio'))));
});

test('rename keeps identity, explicit merge retains target, stale edits are atomic', () => {
    const f = fixture();
    const albums = f.refresh().groups.filter(g => g.division === 'music');
    f.org.rename(albums[0].id, albums[1].title, 'New artist', 0);
    assert.equal(f.org.doc.state.groups.filter(g => g.division === 'music').length, 2);
    assert.equal(f.org.doc.state.groups.find(g => g.id === albums[0].id).metadata.value.artist, 'New artist');
    const before = fs.readFileSync(f.org.store.file, 'utf8');
    assert.throws(() => f.org.merge(albums[0].id, albums[1].id, 0), /library changed/);
    assert.equal(fs.readFileSync(f.org.store.file, 'utf8'), before);
    const video = f.org.doc.state.groups.find(g => g.division === 'video' && g.role === 'set');
    assert.throws(() => f.org.merge(albums[0].id, video.id, 1), /same division/);
    f.org.merge(albums[0].id, albums[1].id, 1);
    assert.equal(f.org.doc.state.groups.filter(g => g.division === 'music').length, 1);
    assert.deepEqual(new Set(f.org.keys(f.org.doc.state, albums[1].id)), new Set(f.songs.map(folders.fileKey)));
    f.refresh();
    assert.equal(f.org.doc.state.groups.filter(g => g.division === 'music').length, 1);
});

test('missing members and empty cards survive; undo also keeps newly discovered inventory', () => {
    const f = fixture();
    const album = f.refresh().groups.find(g => g.division === 'music');
    f.org.rename(album.id, 'Kept name', undefined, 0);
    const projection = f.refresh([], []);
    const missing = projection.byId.get(album.id);
    assert.equal(missing.files.length, 0);
    assert.equal(missing.memberKeys.length, 1);
    assert.equal(folders.groupAsset(missing).playlist.count, 0);
    const extra = { ...f.songs[0], path: path.join(path.dirname(f.songs[0].path), 'new.mp3'), name: 'new.mp3', rel: 'JoJo/new.mp3' };
    const groups = structuredClone(f.groups);
    groups[0].files.push(extra);
    f.refresh([...f.files, extra], groups);
    const doc = f.org.store.undo(f.org.doc.revision);
    assert.equal(doc.state.groups.find(g => g.id === album.id).label.value, 'JoJo');
    assert.ok(doc.state.assets.some(a => a.key === folders.fileKey(extra)));
    assert.equal(doc.state.placements.find(p => p.assetKey === folders.fileKey(extra)).groupId.value, null);
});

test('download projection preserves original asset keys, paths and import metadata', () => {
    const downloads = [];
    const f = fixture(downloads);
    const localFile = path.join(f.dir, 'download.mp3');
    fs.writeFileSync(localFile, 'original');
    const downloaded = { key: 'provider:audio:original', source: 'provider', id: 'original', kind: 'audio', category: 'music', title: 'Downloaded song', localFile, license: 'CC0', variants: [{ quality: 'original', url: 'https://example.test/song' }] };
    downloads.push(downloaded);
    const album = f.refresh().groups.find(g => g.division === 'music');
    f.org.change(s => { s.placements.find(p => p.assetKey === downloaded.key).groupId = { value: album.id, origin: 'manual' }; });
    const projection = f.refresh();
    const raw = projection.byId.get(album.id).files.find(x => folders.fileKey(x) === downloaded.key);
    assert.deepEqual(folders.asset(raw), downloaded);
    assert.ok(f.org.keys(f.org.doc.state, album.id).includes(downloaded.key));
    assert.equal(fs.readFileSync(localFile, 'utf8'), 'original');
});

test('removing downloads hides their emptied albums from Library and franchise cards', () => {
    const downloads = [];
    const f = fixture(downloads);
    f.settings.update({ libraryDir: f.dir });
    const library = new Library(f.settings, () => { throw Error('Unexpected fetch'); });
    const tracks = ['loose', 'nested', 'kept'].map(id => {
        const localFile = path.join(f.dir, `${id}.mp3`);
        fs.writeFileSync(localFile, id);
        return { key: `provider:audio:${id}`, source: 'provider', id, kind: 'audio', category: 'music', title: id, localFile };
    });
    library.mutate(index => {
        for (const asset of tracks) index.items[asset.key] = { asset, files: { original: { file: asset.localFile } }, used: true };
    });
    downloads.push(...library.list());
    assert.equal(downloads.length, 3);
    f.refresh([], []);
    const edit = request => f.org.edit({ ...request, expectedRevision: f.org.doc.revision });
    for (const track of tracks) edit({ action: 'create', keys: [track.key], label: track.title });
    const byTitle = title => f.org.doc.state.groups.find(g => g.label.value === title);
    edit({ action: 'create', keys: [byTitle('nested').id, byTitle('kept').id], label: 'Franchise' });
    edit({ action: 'create', division: 'music', role: 'set', label: 'Empty draft' });
    library.removeEntries(tracks.slice(0, 2).map(track => track.key));
    downloads.splice(0, downloads.length, ...library.list());

    const projection = f.refresh([], []);
    assert.deepEqual(projection.groups.map(g => g.title), ['Franchise', 'Empty draft']);
    assert.deepEqual(projection.byId.get(byTitle('Franchise').id).albums.map(g => g.title), ['kept']);
    assert.deepEqual(f.org.groupItems(downloads, { division: 'music' }).map(card => card.title), ['Franchise']);
    assert.equal(fs.readFileSync(tracks[0].localFile, 'utf8'), 'loose');
});

test('join, section edits and divider adapters preserve explicit decisions', () => {
    const f = fixture();
    const album = f.refresh().groups.find(g => g.memberKeys.includes(folders.fileKey(f.songs[0])));
    f.org.join(album.id, 'Collection', 0);
    const parentId = f.org.doc.state.groups.find(g => g.id === album.id).parent.value;
    f.org.section(album.id, 'Soundtracks', 1);
    const sectionNamed = name => f.org.doc.state.sections.find(x => x.groupId === parentId && x.label.value === name).id;
    f.org.editSections({ action: 'rename', groupId: parentId, sectionId: sectionNamed('Soundtracks'), label: 'Scores', expectedRevision: 2 });
    assert.equal(f.refresh().byId.get(album.id).section, 'Scores');
    f.org.divider(folders.fileKey(f.songs[0]), 'Disc A', 3);
    assert.equal(f.org.doc.state.assets.find(a => a.key === folders.fileKey(f.songs[0])).legacy.value.dividers, 'Disc A');
    f.org.editSections({ action: 'remove', groupId: parentId, sectionId: sectionNamed('Scores'), expectedRevision: 4 });
    assert.equal(f.org.doc.state.groups.find(g => g.id === album.id).section.value, null);
    f.org.join(album.id, null, 5);
    assert.equal(f.org.doc.state.groups.find(g => g.id === album.id).parent.value, null);
    assert.equal(f.org.doc.state.exclusions.some(e => e.kind === 'noUmbrella'), false);
});

test('Music sidebar prepares indexed track order without reading media, drops it on edits and releases it on exit', async t => {
    const f = fixture();
    f.refresh(f.files, [{ ...f.groups[0], files: f.songs }]);
    folders.setOrganization(f.org);
    let reads = 0;
    const tags = file => ({ title: path.basename(path.dirname(path.dirname(file))), track: file === f.songs[0].path ? 2 : 1, disc: file === f.songs[0].path ? 2 : 1 });
    folders.setTagsReader(file => { reads++; return tags(file); });
    t.after(() => { folders.setTagsReader(null); folders.setOrganization(null); });
    const settings = f.settings;
    const music = await folders.search({ query: '', kind: 'audio', division: 'music', page: 1, perPage: 100, groups: true }, { settings });
    const album = music.items.find(a => a.group?.type === 'album');
    const normal = await folders.openGroup(album.key, { settings, readTags: async file => tags(file) });
    assert.equal(normal.items.length, 2);
    assert.equal(await folders.prepareAlbum('folders:video:missing', settings), false);
    assert.equal(await folders.prepareAlbum(album.key, settings), true);
    reads = 0;
    const open = () => folders.openGroup(album.key, { settings, sidebar: true, readTags: () => { throw Error('unexpected media probe'); } });
    const fast = await open();
    assert.deepEqual(fast.items, normal.items);
    assert.equal(fast.needsTags, false);
    assert.equal(reads, 0);
    folders.clearAlbums();
    await open();
    assert.ok(reads > 0);
    f.org.rename(album.group.id, 'Changed', undefined, f.org.doc.revision);
    assert.equal((await open()).title, 'Changed');
    folders.setTagsReader(() => null);
    assert.equal((await open()).needsTags, true);
    const enriched = await folders.openGroup(album.key, { settings, sidebar: 'details', readTags: async file => tags(file) });
    assert.deepEqual(enriched.items.map(a => a.key), normal.items.map(a => a.key));
    assert.equal((await open()).needsTags, false);
});

test('idle Music work stops at the track budget, skips unusually large albums and resets on exit', async t => {
    const f = fixture();
    f.refresh();
    folders.setOrganization(f.org);
    t.after(() => folders.setOrganization(null));
    const index = folders.groupsOf(f.files, f.settings);
    const album = [...index.byId.values()].find(g => g.type === 'album');
    const add = (id, count) => {
        const group = { ...album, id, files: Array(count).fill(f.songs[0]) };
        index.byId.set(id, group);
        return folders.groupAsset(group).key;
    };
    const prepare = key => folders.prepareAlbum(key, f.settings);
    assert.equal(await prepare(add('oversize', 257)), false);
    for (let i = 0; i < 16; i++) assert.equal(await prepare(add('album' + i, 256)), true);
    const more = add('next', 1);
    assert.equal(await prepare(more), false);
    folders.clearAlbums();
    assert.equal(await prepare(more), true);
});

test('closing a cold album cancels queued file probes and does not cache a partial tag order', async t => {
    const f = fixture();
    const songs = Array.from({ length: 8 }, (_, i) => {
        const name = `extra-${i}.mp3`, file = path.join(path.dirname(f.songs[0].path), name);
        fs.writeFileSync(file, '');
        return { ...f.songs[0], name, path: file, rel: 'JoJo/' + name };
    });
    f.refresh([...f.files, ...songs], [{ ...f.groups[0], files: songs }]);
    folders.setOrganization(f.org);
    t.after(() => folders.setOrganization(null));
    const { settings } = f;
    const music = await folders.search({ query: '', kind: 'audio', division: 'music', page: 1, perPage: 100, groups: true }, { settings });
    const album = music.items.find(a => a.group?.type === 'album');
    let started = 0;
    const readTags = async () => {
        if (++started === 2) folders.cancelAlbumDetails();
        return { track: 9 - started };
    };
    const cancelled = await folders.openGroup(album.key, { settings, sidebar: 'details', readTags });
    assert.equal(started, 2);
    assert.equal(cancelled, null);
    const fresh = await folders.openGroup(album.key, { settings, sidebar: true });
    assert.equal(fresh.items.length, songs.length);
    assert.equal(fresh.needsTags, true);
});

test('live folders search and open keep media divisions and manual album title', async () => {
    const f = fixture();
    f.refresh();
    folders.setOrganization(f.org);
    try {
        const music = await folders.search({ query: '', kind: 'audio', division: 'music', page: 1, perPage: 100, groups: true }, { settings: f.settings });
        assert.ok(music.items.length > 0);
        assert.ok(music.items.every(a => a.kind === 'audio' && a.category === 'music'));
        const album = music.items.find(a => a.group?.type === 'album');
        assert.ok(album);
        f.org.rename(album.group.id, 'Manual album', undefined, f.org.doc.revision);
        const opened = await folders.openGroup(album.key, { settings: f.settings, readTags: async () => ({ album: 'Embedded title', artist: 'Embedded artist', title: 'Track title' }) });
        assert.equal(opened.title, 'Manual album');
        assert.ok(opened.items.every(a => f.songs.some(song => folders.fileKey(song) === a.key)));
        const matching = await folders.search({ query: 'Manual album', kind: 'audio', division: 'music', page: 1, perPage: 100, groups: true }, { settings: f.settings });
        assert.ok(matching.items.length > 0);
        assert.ok(matching.items.every(a => !a.group));
        const sound = await folders.search({ query: '', kind: 'audio', division: 'sfx', page: 1, perPage: 100, groups: true }, { settings: f.settings });
        assert.equal(sound.total, 0);
    } finally {
        folders.setOrganization(null);
    }
});

test('folder projection is reused until inventory or organization changes', async () => {
    const f = fixture();
    const saved = path.join(f.dir, 'saved');
    fs.mkdirSync(saved);
    f.settings.update({ libraryDir: saved, localFolders: f.roots.slice(0, 2) });
    f.refresh();
    let refreshes = 0;
    const refresh = f.org.refresh.bind(f.org);
    f.org.refresh = (...args) => { refreshes++; return refresh(...args); };
    folders.setOrganization(f.org);
    try {
        await folders.groupList(f.settings);
        await folders.groupList(f.settings);
        assert.equal(refreshes, 1);

        const album = f.org.doc.state.groups.find(g => g.division === 'music');
        f.org.rename(album.id, 'Renamed album', undefined, f.org.doc.revision);
        assert.ok((await folders.groupList(f.settings)).some(g => g.name === 'Renamed album'));
        assert.equal(refreshes, 2);

        const external = new LibraryOrganization({ file: f.org.store.file });
        external.current();
        external.rename(album.id, 'External album', undefined, external.doc.revision);
        assert.ok((await folders.groupList(f.settings)).some(g => g.name === 'External album'));
        assert.equal(refreshes, 3);

        fs.writeFileSync(path.join(f.roots[0], 'JoJo', 'new.mp3'), 'new');
        folders.rescan();
        await folders.groupList(f.settings);
        assert.equal(refreshes, 4);

        fs.writeFileSync(require('./helpers').indexFileOf(f.settings), JSON.stringify({ version: 1, items: { changed: { asset: { key: 'changed', kind: 'image', title: 'Changed' } } } }));
        await folders.groupList(f.settings);
        assert.equal(refreshes, 5);
    } finally {
        folders.setOrganization(null);
    }
});

test('a track marked as music or sound effect moves to that view and scans keep the choice', async () => {
    for (const [type, chosen] of [['sound', 'music'], ['music', 'sfx']]) {
        const f = fixture();
        const saved = path.join(f.dir, 'saved');
        fs.mkdirSync(saved);
        f.settings.update({ libraryDir: saved, localFolders: [f.roots[0]], folderTypes: { [f.roots[0]]: type } });
        const song = f.songs[0], key = folders.fileKey(song), old = type === 'sound' ? 'sfx' : 'music';
        const makeAsset = file => folders.asset(file, type);
        f.org.store.reconcile({ soundKeys: new Set(), inventory: [{ ...makeAsset(song), division: old, path: song.path }],
            groups: [{ type: old === 'sfx' ? 'pack' : 'album', title: 'JoJo', artist: '', kind: 'audio', dir: path.dirname(song.path), top: song.top, files: [song] }], groupOverrides: {}, coverOverrides: {} });
        folders.setOrganization(f.org);
        try {
            const count = async division => (await folders.search({ query: 'track', kind: 'audio', division, page: 1, perPage: 100, groups: true }, { settings: f.settings })).items.filter(a => a.key === key).length;
            await folders.groupList(f.settings);
            f.org.setDivision(key, chosen);
            assert.equal(await count(chosen), 1, `listed under ${chosen}`);
            assert.equal(await count(old), 0);
            assert.equal(f.org.doc.state.groups.length, 0, 'left the group of the other division, which is now empty');
            // A new file forces a full reconcile.
            fs.writeFileSync(path.join(f.roots[0], 'JoJo', 'new.mp3'), 'new');
            folders.rescan();
            assert.equal(await count(chosen), 1, `still ${chosen} after a scan`);
            const { revision } = f.org.doc;
            const files = await folders.libraryFiles(f.settings);
            assert.equal(f.org.coversInventory(f.org.doc, files, [], { groupOverrides: {}, coverOverrides: {} }, f.settings.get('folderTypes')), true, 'the choice does not force a rescan each time');
            f.org.refresh(files, f.settings, makeAsset);
            assert.equal(f.org.doc.revision, revision);
            f.org.setDivision('folders:audio:unknown', chosen); // not scanned yet: nothing to store
        } finally {
            folders.setOrganization(null);
        }
    }
});

test('changing a folder type keeps the stored organization when every track is already sorted', async () => {
    const f = fixture();
    const saved = path.join(f.dir, 'saved');
    fs.mkdirSync(saved);
    f.settings.update({ libraryDir: saved, localFolders: f.roots.slice(0, 2) });
    let refreshes = 0;
    const refresh = f.org.refresh.bind(f.org);
    f.org.refresh = (...args) => { refreshes++; return refresh(...args); };
    folders.setOrganization(f.org);
    try {
        await folders.groupList(f.settings);
        const revision = f.org.doc.revision;
        f.settings.update({ folderTypes: { [f.roots[0]]: 'music' } });
        await folders.groupList(f.settings);
        assert.equal(refreshes, 2);
        assert.equal(f.org.doc.revision, revision, 'nothing was rewritten');
    } finally {
        folders.setOrganization(null);
    }
});

test('group title and alias searches return direct files once with scoped location and page counts', async () => {
    const f = fixture();
    folders.setOrganization(f.org);
    try {
        const musicGroup = f.refresh().groups.find(g => g.memberKeys.includes(folders.fileKey(f.songs[0])));
        f.org.change(s => { s.groups.find(g => g.id === musicGroup.id).aliases = { value: ['Stardust Crusaders'], origin: 'manual' }; });
        const find = (query, division, page = 1, perPage = 20) => folders.search({ query, kind: division === 'music' ? 'audio' : 'video', division, page, perPage, groups: true }, { settings: f.settings });
        const alias = await find('stardust crusaders', 'music');
        assert.equal(alias.total, 1);
        assert.deepEqual(alias.items.map(a => a.key), [folders.fileKey(f.songs[0])]);
        assert.equal(alias.items[0].organizationPath, 'JoJo');
        const music = await find('JoJo', 'music', 1, 1);
        assert.equal(music.total, 2);
        assert.equal(music.hasMore, true);
        assert.equal((await find('JoJo', 'music', 2, 1)).items.length, 1);
        const video = await find('JoJo', 'video');
        assert.equal(video.total, 2);
        assert.ok(video.items.every(a => a.kind === 'video' && !a.playlist));
        assert.equal((await find('stardust crusaders', 'video')).total, 0);
    } finally {
        folders.setOrganization(null);
    }
});

test('music moods stay searchable through groups and survive organization removal', async () => {
    const f = fixture();
    f.settings.update({ libraryDir: path.join(f.dir, 'saved') });
    const tags = new Tags(f.settings);
    const first = folders.fileKey(f.songs[0]);
    const second = folders.fileKey(f.songs[1]);
    // Tags stored by the earlier AI tagger stay readable.
    tags.mutate(d => { d.items[first] = { ai: ['Happy', 'Dramatic'], own: [], removed: [] }; d.items[second] = { ai: ['Sad'], own: [], removed: [] }; });
    f.refresh();
    folders.setOrganization(f.org);
    try {
        const find = (query, tag = '') => folders.search({ query, tag, kind: 'audio', division: 'music', page: 1, perPage: 10, groups: true }, { settings: f.settings, tagsOf: key => tags.shown(key).map(t => t.name) });
        assert.deepEqual((await find('feel good')).items.map(a => a.key), [first]);
        assert.deepEqual((await find('theatrical')).items.map(a => a.key), [first]);
        assert.deepEqual((await find('melancholy')).items.map(a => a.key), [second]);
        assert.deepEqual((await find('', 'sad')).items.map(a => a.key), [second]);
        const album = f.org.doc.state.groups.find(g => g.division === 'music');
        f.org.edit({ action: 'ungroup', keys: [album.id], expectedRevision: f.org.doc.revision });
        assert.deepEqual((await find('happy')).items.map(a => a.key), [first]);
        assert.deepEqual(tags.shown(second).map(t => t.name), ['Sad']);
    } finally {
        folders.setOrganization(null);
    }
});

// Chunk 87: a steady Library open reuses the stored organization instead of rebuilding every
// asset (and reading every tag file) and re-migrating the whole inventory.
test('a steady refresh reuses the stored organization without rebuilding assets', () => {
    const f = fixture();
    f.settings.update({ libraryDir: f.dir });
    f.refresh();
    const revision = f.org.doc.revision;
    let built = 0;
    const counting = file => { built += 1; return f.makeAsset(file); };
    const result = f.org.refresh(f.files, f.settings, counting);
    assert.equal(built, 0, 'no per-file asset rebuild on the fast path');
    assert.equal(f.org.doc.revision, revision, 'the stored document is not rewritten');
    assert.ok(result.groups.length >= 1, 'the projection still has its groups');

    // A newly discovered file is not covered by the stored document: it takes the full path.
    const extra = { ...f.songs[0], path: path.join(path.dirname(f.songs[0].path), 'extra.mp3'), name: 'extra.mp3', rel: 'JoJo/extra.mp3' };
    fs.writeFileSync(extra.path, 'extra');
    f.org.refresh([...f.files, extra], f.settings, counting);
    assert.ok(built > 0, 'a new file rebuilds the inventory');
    assert.ok(f.org.doc.state.assets.some(a => a.key === folders.fileKey(extra)), 'the new file is persisted');
});

// Chunk 87: the division filter used to scan every persisted asset for every file, recomputing the
// file's SHA1 key inside that scan. One lookup per file keeps a Library search linear.
test('a folders search looks up each file division without hashing every asset', async () => {
    const downloads = Array.from({ length: 12 }, (_, i) => ({ key: `youtube:video:d${i}`, kind: 'video', source: 'youtube', title: `Download ${i}` }));
    const f = fixture(downloads);
    f.settings.update({ libraryDir: f.dir });
    f.refresh();
    folders.setOrganization(f.org);
    try {
        const crypto = require('crypto');
        const real = crypto.createHash;
        let hashes = 0;
        crypto.createHash = (...args) => { hashes += 1; return real(...args); };
        try {
            const result = await folders.search({ query: '', kind: 'video', division: 'video', page: 1, perPage: 10, groups: true }, { settings: f.settings });
            assert.ok(result.items.length >= 1 && result.items.every(a => a.kind === 'video'));
        } finally {
            crypto.createHash = real;
        }
        assert.ok(hashes < 20, `one key per file, not one per asset: ${hashes} hashes`);
    } finally {
        folders.setOrganization(null);
    }
});

// Chunk 77: the drag-and-drop Move destinations reuse edit()'s move/remove. These cover the
// batches the renderer sends: a multi-file cross-set move and sets moved between umbrellas / to root.
test('moving a batch of files cross-set keeps manual origins and survives reopen and undo', () => {
    const f = fixture();
    f.refresh();
    const original = new Map(f.files.map(file => [file.path, fs.readFileSync(file.path, 'utf8')]));
    const video = f.org.doc.state.groups.filter(g => g.division === 'video');
    const season = video.find(g => g.role === 'set');
    const videoKeys = f.videos.map(folders.fileKey).slice(0, 1); // the other episode keeps Season 1 from emptying
    const edit = (action, keys, other = {}) => f.org.edit({ action, keys, expectedRevision: f.org.doc.revision, ...other });

    edit('create', videoKeys, { label: 'Season 2' });
    const second = f.org.doc.state.groups.find(g => g.role === 'set' && g.label.value === 'Season 2');
    assert.ok(videoKeys.every(k => f.org.doc.state.placements.find(p => p.assetKey === k).groupId.value === second.id));
    edit('move', videoKeys, { targetId: season.id });
    for (const key of videoKeys) {
        const p = f.org.doc.state.placements.find(x => x.assetKey === key);
        assert.equal(p.groupId.value, season.id);
        assert.equal(p.groupId.origin, 'manual', 'cross-set move is a manual decision');
        assert.equal(p.section, undefined, 'move clears the placement section');
    }

    const reopened = new LibraryOrganization({ file: f.org.store.file });
    reopened.refresh(f.files, f.settings, f.makeAsset);
    assert.ok(videoKeys.every(k => reopened.doc.state.placements.find(p => p.assetKey === k).groupId.value === season.id));
    reopened.doc = reopened.store.undo(reopened.doc.revision);
    assert.ok(videoKeys.every(k => reopened.doc.state.placements.find(p => p.assetKey === k).groupId.value === second.id));

    for (const [file, content] of original) assert.equal(fs.readFileSync(file, 'utf8'), content);
});

test('sets move between umbrellas and to root, clearing sections, and stale batches preserve bytes', () => {
    const f = fixture();
    f.refresh();
    const original = new Map(f.files.map(file => [file.path, fs.readFileSync(file.path, 'utf8')]));
    const music = f.org.doc.state.groups.filter(g => g.division === 'music');
    const edit = (action, keys, other = {}) => f.org.edit({ action, keys, expectedRevision: f.org.doc.revision, ...other });

    edit('create', music.map(g => g.id), { label: 'Music A' });
    const a = f.org.doc.state.groups.find(g => g.role === 'umbrella' && g.label.value === 'Music A');
    edit('create', [music[0].id], { label: 'Music B' });
    const b = f.org.doc.state.groups.find(g => g.role === 'umbrella' && g.label.value === 'Music B');
    assert.equal(f.org.doc.state.groups.find(g => g.id === music[0].id).parent.value, b.id);

    f.org.editSections({ action: 'create', groupId: a.id, label: 'Favourites', expectedRevision: f.org.doc.revision });
    const section = f.org.doc.state.sections.find(s => s.groupId === a.id);
    f.org.editSections({ action: 'assign', groupId: a.id, destinationId: section.id, keys: [music[1].id], expectedRevision: f.org.doc.revision });
    edit('move', [music[1].id], { targetId: b.id });
    assert.equal(f.org.doc.state.groups.find(g => g.id === music[1].id).parent.value, b.id);
    assert.equal(f.org.doc.state.groups.find(g => g.id === music[1].id).section, undefined, 'move clears the section');

    edit('remove', [music[0].id]);
    assert.equal(f.org.doc.state.groups.find(g => g.id === music[0].id).parent.value, null, 'remove returns a set to root');

    const before = fs.readFileSync(f.org.store.file, 'utf8');
    assert.throws(() => f.org.edit({ action: 'move', keys: [music[0].id], targetId: a.id, expectedRevision: 0 }), /library changed/);
    assert.equal(fs.readFileSync(f.org.store.file, 'utf8'), before, 'a stale batch preserves persisted bytes');
    for (const [file, content] of original) assert.equal(fs.readFileSync(file, 'utf8'), content);
});

test('overview lists groups with hierarchy and bounded file names per division, and reads only', () => {
    const f = fixture();
    f.refresh();
    const before = f.org.doc.revision;
    const o = f.org.overview();
    assert.equal(o.revision, before);
    assert.equal(o.canUndo, false);
    assert.deepEqual(o.divisions.video.filter(g => g.role === 'set').map(g => g.files.map(x => x.name)), [['S01E01.mkv', 'S01E02.mkv']]);
    assert.ok(o.divisions.music.length >= 1 && o.divisions.music.every(g => g.files.length && g.id && g.key));
    assert.deepEqual(o.divisions.sfx, []);
    assert.equal(o.ungrouped, 0);
    assert.equal(o.organized, 4);
    const capped = f.org.overview(1);
    assert.equal(capped.divisions.video.find(g => g.role === 'set').files.length, 1);
    assert.equal(capped.divisions.video.find(g => g.role === 'set').more, 1);
    assert.equal(f.org.doc.revision, before);
});

test('overview follows a move edit and undo', () => {
    const f = fixture();
    f.refresh();
    const o = f.org.overview();
    const [a, b] = o.divisions.music;
    assert.ok(b, "fixture needs two music groups");
    const file = a.files[0];
    f.org.edit({ action: 'move', keys: [file.key], targetId: b.id, expectedRevision: o.revision });
    const moved = f.org.overview();
    assert.ok(moved.divisions.music.find(g => g.id === b.id).files.some(x => x.key === file.key));
    assert.equal(moved.canUndo, true);
    f.org.doc = f.org.store.undo(moved.revision);
    assert.ok(f.org.overview().divisions.music.find(g => g.id === a.id).files.some(x => x.key === file.key));
});

test('overview counts a removed file as ungrouped', () => {
    const f = fixture();
    f.refresh();
    const o = f.org.overview();
    f.org.edit({ action: 'remove', keys: [o.divisions.video.find(g => g.role === 'set').files[0].key], expectedRevision: o.revision });
    const after = f.org.overview();
    assert.equal(after.ungrouped, 1);
    assert.equal(after.organized, 3);
});

test('a sound pack linked to a franchise by metadata carries its tag; undo removes it', () => {
    const f = fixture();
    const albums = f.refresh().groups.filter(g => g.division === 'music');
    const key = folders.fileKey(f.songs[1]);
    const holder = albums.find(g => g.memberKeys.includes(key));
    f.org.join(albums.find(g => g !== holder).id, 'JoJo', f.org.doc.revision);
    const pack = f.org.doc.state.groups.find(g => g.id === holder.id);
    f.org.change(s => {
        const g = s.groups.find(x => x.id === pack.id);
        g.division = 'sfx';
        g.label = { ...g.label, value: 'Hits' };
        g.metadata = { value: { ...g.metadata.value, legacyType: 'pack' }, origin: 'manual' };
        s.assets.find(a => a.key === key).division = 'sfx';
    });
    assert.equal(f.org.project(f.files).tagByKey.get(key), undefined);
    f.org.metadata(pack.id, 'franchise', 'JoJo', f.org.doc.revision);
    assert.equal(f.org.project(f.files).tagByKey.get(key), 'JoJo');
    f.org.doc = f.org.store.undo(f.org.doc.revision);
    assert.equal(f.org.project(f.files).tagByKey.get(key), undefined);
});


test('overview exposes all seven populated divisions, including ungrouped files, without writes', () => {
    const org = Object.create(LibraryOrganization.prototype);
    const assets = ['video', 'music', 'sfx', 'image', 'texture', 'illustration', 'gif'].map((division, i) => ({ key: 'fixture-' + i, division, kind: division === 'music' || division === 'sfx' ? 'audio' : division === 'illustration' ? 'image' : division, path: '/fixture/file-' + i }));
    const doc = { revision: 7, state: { assets, placements: [], groups: [] } };
    org.current = () => doc;
    const before = JSON.stringify(doc), o = org.overview();
    assert.deepEqual(Object.keys(o.divisions), ['video', 'music', 'sfx', 'image', 'texture', 'illustration', 'gif']);
    assert.ok(Object.values(o.divisions).every(groups => groups.length === 1 && groups[0].unassigned && groups[0].files.length === 1));
    assert.equal(o.ungrouped, 7); assert.equal(JSON.stringify(doc), before);
});

test('library group search lists franchises before loose groups and files, so page 1 holds them', async () => {
    const f = fixture();
    folders.setOrganization(f.org);
    try {
        const ids = f.refresh().groups.filter(g => g.division === 'music').map(g => g.id);
        // Franchise over the last album only; the first stays loose.
        f.org.edit({ action: 'create', keys: [ids[1]], label: 'Franchise', expectedRevision: f.org.doc.revision });
        const find = perPage => folders.search({ query: '', kind: 'audio', division: 'music', page: 1, perPage, groups: true }, { settings: f.settings });
        const rank = a => (a.group?.role === 'umbrella' || a.playlist?.folder === 'franchise' ? 0 : a.playlist ? 1 : 2);
        const all = (await find(100)).items;
        assert.ok(all.some(a => rank(a) === 0), 'has a franchise');
        assert.deepEqual(all.map(rank), all.map(rank).sort((a, b) => a - b));
        assert.equal(rank((await find(1)).items[0]), 0);
    } finally {
        folders.setOrganization(null);
    }
});

test('franchises without a colour get a random one on refresh, without a new revision; a chosen colour stays', () => {
    const f = fixture();
    f.refresh();
    const umbrellas = () => f.org.doc.state.groups.filter(g => g.role === 'umbrella');
    assert.ok(umbrellas().length && umbrellas().every(g => g.color.value >= 1 && g.color.value <= 6));
    assert.equal(f.org.doc.revision, 0);
    const id = umbrellas()[0].id;
    f.org.edit({ action: 'details', keys: [id], color: 2, expectedRevision: 0 });
    f.refresh();
    assert.equal(umbrellas().find(g => g.id === id).color.value, 2);
});

test('Library search lists downloads that are in no group', async () => {
    const downloads = [];
    const f = fixture(downloads);
    f.settings.update({ libraryDir: path.join(f.dir, 'downloads') });
    const localFile = path.join(f.dir, 'downloads', 'song.mp3');
    downloads.push({ key: 'provider:audio:loose', source: 'provider', id: 'loose', kind: 'audio', category: 'music', title: 'Loose song', tags: '', localFile });
    f.refresh();
    folders.setOrganization(f.org);
    try {
        const find = (query, division) => folders.search({ query, kind: 'audio', division, page: 1, perPage: 100, groups: true }, { settings: f.settings });
        const keys = async (query, division) => (await find(query, division)).items.map(i => i.key);
        assert.ok((await keys('', 'music')).includes('provider:audio:loose'));
        assert.ok((await keys('loose', 'music')).includes('provider:audio:loose'));
        assert.ok(!(await keys('', 'sfx')).includes('provider:audio:loose'));
        const album = f.refresh().groups.find(g => g.division === 'music');
        f.org.change(s => { s.placements.find(p => p.assetKey === 'provider:audio:loose').groupId = { value: album.id, origin: 'manual' }; });
        assert.ok(!(await keys('', 'music')).includes('provider:audio:loose'));
    } finally { folders.setOrganization(null); }
});

test('a download saved inside Your folders shows one card, not one per file', async () => {
    const downloads = [];
    const f = fixture(downloads);
    const [av, silent] = f.videos;
    f.org.filesOf = () => [av.path, silent.path];
    downloads.push({ key: 'youtube:video:abc', source: 'youtube', id: 'abc', kind: 'video', title: 'Clip', tags: '', localFile: av.path });
    f.refresh(f.files, []);
    folders.setOrganization(f.org);
    folders.__setIndex({ get: async () => f.files });
    try {
        const cards = async (query = '') => (await folders.search({ query, kind: 'video', division: 'video', page: 1, perPage: 100, groups: true }, { settings: f.settings })).items.map(i => i.key);
        const tray = () => f.org.ungrouped({ division: 'video' }).items.map(i => i.key);
        assert.deepEqual(await cards(), ['youtube:video:abc']);
        assert.deepEqual(tray(), ['youtube:video:abc']);
        assert.equal(f.org.overview().divisions.video[0].files.length, 1);
        assert.equal(f.org.review({ division: 'video' }).ungrouped, 1);
        // A file already sorted into a group stays there and stands for the download.
        const fileKey = folders.fileKey(av);
        f.org.change(s => {
            s.groups.push({ id: 'g1', division: 'video', role: 'set', label: { value: 'Mine', origin: 'manual' }, parent: { value: null, origin: 'manual' } });
            s.placements.find(p => p.assetKey === fileKey).groupId = { value: 'g1', origin: 'manual' };
        });
        assert.deepEqual(tray(), []);
        assert.deepEqual((await cards()).length, 1);
        assert.deepEqual(folders.groupsOf(f.files, f.settings).byId.get('g1').files.map(x => x.path), [av.path]);
        // Forgetting the download brings the plain files back.
        downloads.length = 0;
        f.refresh(f.files, []);
        assert.ok(tray().includes(folders.fileKey(silent)));
    } finally { folders.setOrganization(null); folders.__setIndex(new folders.FolderIndex()); }
});

test('loose groups are ordered by name in every view; franchises and their groups by hand', () => {
    const dir = tempDir(), org = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    org.store.reconcile({ soundKeys: new Set(), inventory: [], groups: [], groupOverrides: {}, coverOverrides: {} });
    const edit = e => org.edit({ ...e, expectedRevision: org.current().revision });
    const id = label => org.current().state.groups.find(g => g.label.value === label).id;
    for (const division of ['video', 'music', 'sfx', 'image']) {
        const names = ['10', '9', 'b'].map(n => `${division} ${n}`);
        for (const label of [...names].reverse()) edit({ action: 'create', division, role: 'set', label });
        edit({ action: 'reorder', division, parentId: null, order: [id(names[2]), id(names[0]), id(names[1])] });
        const want = [names[1], names[0], names[2]];
        assert.deepEqual(org.tree({ division }).loose.map(g => g.name), want, division);
        assert.deepEqual(org.overview().divisions[division].map(g => g.name), want, division);
        assert.deepEqual(org.review({ division }).groups.map(g => g.name), want, division);
        assert.deepEqual(org.project([]).groups.filter(g => g.division === division).map(g => g.title), want, division);
    }
    for (const label of ['F2', 'F1']) edit({ action: 'create', division: 'video', role: 'umbrella', label });
    edit({ action: 'reorder', division: 'video', parentId: null, order: [id('F2'), id('F1')] });
    assert.deepEqual(org.tree({ division: 'video' }).franchises.map(g => g.name), ['F2', 'F1']);
    for (const label of ['x', 'y']) edit({ action: 'create', division: 'video', role: 'set', label, parentId: id('F2') });
    edit({ action: 'reorder', division: 'video', parentId: id('F2'), order: [id('y'), id('x')] });
    assert.deepEqual(org.tree({ division: 'video' }).franchises[0].groups.map(g => g.name), ['y', 'x']);
});

test('a new franchise lands after the one its groups came from; a divider can become a franchise', () => {
    const f = fixture();
    f.refresh([], []);
    const edit = e => f.org.edit({ ...e, expectedRevision: f.org.current().revision });
    const sections = e => f.org.editSections({ ...e, expectedRevision: f.org.current().revision });
    const id = label => f.org.current().state.groups.find(g => g.label.value === label).id;
    const names = () => f.org.tree({ division: 'video' }).franchises.map(g => g.name);
    for (const label of ['F1', 'F2']) edit({ action: 'create', division: 'video', role: 'umbrella', label });
    edit({ action: 'reorder', division: 'video', parentId: null, order: [id('F1'), id('F2')] });
    for (const label of ['a', 'b', 'c']) edit({ action: 'create', division: 'video', role: 'set', label, parentId: id('F1') });
    edit({ action: 'create', division: 'video', role: 'set', label: 'loose' });
    edit({ action: 'create', keys: [id('c')], label: 'From F1' });
    assert.deepEqual(names(), ['F1', 'From F1', 'F2']);
    edit({ action: 'create', keys: [id('loose')], label: 'From loose' });
    assert.deepEqual(names(), ['From loose', 'F1', 'From F1', 'F2']);
    sections({ action: 'create', groupId: id('F1'), label: 'Part' });
    const sectionId = f.org.current().state.sections[0].id;
    sections({ action: 'assign', groupId: id('F1'), sectionId: '', destinationId: sectionId, keys: [id('b')] });
    sections({ action: 'toFranchise', groupId: id('F1'), sectionId });
    assert.deepEqual(names(), ['From loose', 'F1', 'Part', 'From F1', 'F2']);
    const part = f.org.tree({ division: 'video' }).franchises[2];
    assert.deepEqual([part.groups.map(g => g.name), part.groups[0].sectionId, part.sections], [['b'], null, []]);
    assert.equal(f.org.current().state.sections.length, 0);
});

test('copies the app made (normalized, Resolve-ready, converted) are not listed as files of their own', async () => {
    const f = fixture();
    const dir = path.dirname(f.songs[0].path);
    const made = ['track_norm-peak.wav', 'track_norm-loudness_i-23_tp-1.5_lra11.wav', 'clip_resolve.mp4', 'clip_converted.mov', 'clip_converted_dnxhr_2.mov'];
    for (const name of [...made, 'my_resolve_notes.mp3']) fs.writeFileSync(path.join(dir, name), name);
    f.settings.update({ libraryDir: path.join(f.dir, 'saved'), localFolders: [f.roots[0]], linkedPaths: [] });
    folders.rescan();
    const names = (await folders.libraryFiles(f.settings)).map(x => path.basename(x.path)).sort();
    assert.deepEqual(names, ['my_resolve_notes.mp3', 'track.mp3']);
});

test('Library counts on page 1 are the totals of every page', async () => {
    const f = fixture();
    f.refresh();
    folders.setOrganization(f.org);
    try {
        const LV = require('../plugin/core/libraryview');
        const ask = (page, extra = {}) => folders.search({ query: '', kind: 'audio', division: 'music', page, perPage: 1, groups: true, ...extra }, { settings: f.settings });
        const all = [];
        let first;
        for (let page = 1; ; page++) {
            const r = await ask(page);
            first ||= r;
            all.push(...r.items);
            if (!r.hasMore) break;
        }
        assert.ok(all.length > 1);
        assert.deepEqual(first.counts, LV.countsOf(all));
        assert.equal((await ask(2)).counts, undefined);
        assert.deepEqual((await ask(1, { keep: a => !a.playlist })).counts, LV.countsOf(all.filter(a => !a.playlist)));
    } finally {
        folders.setOrganization(null);
    }
});

test('with a frame rate ticked the Library lists files without groups, so a video inside a series is found', async t => {
    const f = fixture();
    f.refresh();
    folders.setOrganization(f.org);
    t.after(() => folders.setOrganization(null));
    const run = filters => folders.search({ query: '', kind: 'video', division: 'video', page: 1, perPage: 100, groups: true, filters }, { settings: f.settings });
    const keys = f.videos.map(v => folders.fileKey(v));
    assert.ok(!(await run({})).items.some(i => keys.includes(i.key)));
    assert.deepEqual((await run({ fps: '25' })).items.map(i => i.key).sort(), keys.sort());
});

test('with a frame rate ticked, pages run over matching files only and page 1 brings every other file', async t => {
    const f = fixture();
    f.refresh();
    folders.setOrganization(f.org);
    t.after(() => folders.setOrganization(null));
    const keys = f.videos.map(v => folders.fileKey(v));
    const rateFits = a => a.path === f.videos[0].path;
    const run = page => folders.search({ query: '', kind: 'video', division: 'video', page, perPage: 1, groups: true, filters: { fps: '25' }, rateFits }, { settings: f.settings });
    const first = await run(1);
    assert.equal(first.total, 1);
    assert.equal(first.hasMore, false);
    assert.equal(first.items[0].key, keys[0]);
    assert.ok(keys.every(k => first.items.some(i => i.key === k)));
});
