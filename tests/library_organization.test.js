const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { Tags } = require('../plugin/core/tags');
const { compile } = require('../plugin/core/organizationproposals');
const { createOrganizeRun } = require('../plugin/core/organizerun');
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
    const refresh = (nextFiles = files, nextGroups = groups) => org.refresh(nextFiles, settings, nextGroups, makeAsset);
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

test('existing settings still migrate folder-derived groups', () => {
    const f = fixture();
    fs.writeFileSync(f.settings.file, JSON.stringify({ localFolders: f.roots, folderTypes: f.settings.get('folderTypes') }));
    const settings = new Settings(f.settings.file);
    const projection = f.org.refresh(f.files, settings, f.groups, f.makeAsset);
    assert.equal(projection.groups.filter(g => g.type === 'album').length, 2);
    assert.equal(f.org.overview().ungrouped, 0);
});

test('reset then explicit AI review releases only accepted ungrouped placements durably', async () => {
    const f = fixture();
    for (const album of f.groups.filter(g => g.type === 'album')) {
        const song = { ...album.files[0], name: 'second.mp3', path: path.join(album.dir, 'second.mp3'), rel: 'JoJo/second.mp3' };
        fs.writeFileSync(song.path, 'second');
        album.files.push(song);
        f.files.push(song);
    }
    f.settings.update({ libraryDir: f.dir, unrelatedSetting: 'kept', coverOverrides: { unmatched: 'custom-cover.jpg' } });
    const library = new Library(f.settings, () => { throw Error('No live downloads'); });
    const download = { key: 'youtube:video:fixture', kind: 'video', source: 'youtube', title: 'Fixture download' };
    library.mutate(idx => { idx.items[download.key] = { asset: download, file: f.videos[0].path, at: '2026-11-08', used: true, projects: { fixture: 'Fixture project' } }; });
    const collection = library.createCollection('Fixture collection');
    library.addToCollection(collection, download);
    const tags = new Tags(f.settings);
    tags.setAi(folders.fileKey(f.songs[0]), ['Happy'], { by: 'local' });
    f.refresh();
    const settingsBefore = JSON.stringify(['libraryDir', 'unrelatedSetting', 'groupOverrides', 'coverOverrides'].map(k => f.settings.get(k)));
    const protectedFiles = [...f.files.map(file => file.path), require('./helpers').indexFileOf(f.settings), tags.file];
    const protectedBytes = protectedFiles.map(file => fs.readFileSync(file));
    const original = structuredClone(f.org.doc.state);
    let failAI = false;
    const run = createOrganizeRun({ settings: { get: () => 'fixture' }, organization: f.org,
        ai: { connection: () => ({}), AiClient: class { async ask(prompt) {
            if (failAI) throw Error('Fixture AI unavailable');
            const { files } = JSON.parse(prompt.slice(prompt.indexOf('{"files":')));
            const pairs = [...new Set(files.map(file => file.folder))].map(folder => files.filter(file => file.folder === folder));
            return JSON.stringify({ proposals: pairs.map(pair => ({ name: pair[0].name, evidence: pair.map(file => file.id),
                create: [{ token: 'new0', kind: 'group', division: 'music', role: 'set', label: 'Reviewed album' }],
                changes: pair.map(file => ({ kind: 'placement', id: file.id, field: 'groupId', before: null, after: 'new0' })) })) });
        } } } });
    const empty = await run.preview({ mode: 'remove', scope: 'sfx' });
    assert.equal(empty.outcomes.changed, 0);
    assert.throws(() => run.apply({ id: empty.id, picks: [{ id: 'remove-scope' }] }), /Nothing selected/);
    assert.deepEqual(f.org.doc.state, original);
    const reset = await run.preview({ mode: 'remove', scope: 'music', includeProtected: true });
    run.apply({ id: reset.id, picks: [{ id: 'remove-scope' }] });
    f.refresh();
    const resetState = structuredClone(f.org.doc.state);
    assert.deepEqual(protectedFiles.map(file => fs.readFileSync(file)), protectedBytes);
    assert.equal(JSON.stringify(['libraryDir', 'unrelatedSetting', 'groupOverrides', 'coverOverrides'].map(k => f.settings.get(k))), settingsBefore);
    assert.deepEqual(resetState.assets, original.assets, 'media types and file metadata stay intact');
    failAI = true;
    await assert.rejects(run.preview({ mode: 'organize', scope: 'music' }), /Fixture AI unavailable/);
    assert.deepEqual(f.org.doc.state, resetState, 'failed AI never releases suppression');
    failAI = false;
    const review = await run.preview({ mode: 'organize', scope: 'music' });
    assert.equal(review.proposals.length, 2);
    assert.equal(review.suppressed.length, 4);
    assert.deepEqual(f.org.doc.state, resetState, 'preview never releases suppression');
    run.cancel();
    assert.deepEqual(f.org.doc.state, resetState, 'cancel keeps every suppression');
    const accepted = await run.preview({ mode: 'organize', scope: 'music' });
    const selected = accepted.proposals[0];
    const key = selected.evidence[0];
    run.apply({ id: accepted.id, picks: [{ id: selected.id }] });
    const reopened = new LibraryOrganization({ file: f.org.store.file });
    reopened.refresh(f.files, f.settings, f.groups, f.makeAsset);
    assert.ok(reopened.doc.state.placements.find(p => p.assetKey === key).groupId.value);
    assert.ok(!reopened.doc.state.exclusions.some(e => e.assetKey === key));
    const rejected = f.songs.map(folders.fileKey).find(k => k !== key);
    assert.equal(reopened.doc.state.placements.find(p => p.assetKey === rejected).groupId.value, null);
    assert.ok(reopened.doc.state.exclusions.some(e => e.assetKey === rejected && e.kind === 'ungrouped'));
    assert.deepEqual(reopened.doc.state.groups.filter(g => g.division === 'video'), original.groups.filter(g => g.division === 'video'));
    reopened.doc = reopened.store.undo(reopened.doc.revision);
    assert.deepEqual(reopened.doc.state, resetState, 'accepted edit replaces the single undo snapshot');
    assert.deepEqual(protectedFiles.map(file => fs.readFileSync(file)), protectedBytes);
});

test('explicit ungrouped review cannot release other manual choices or bypass stale inventory', () => {
    const f = fixture();
    f.refresh();
    const video = f.org.doc.state.groups.find(g => g.division === 'video');
    f.org.rename(video.id, 'Manual video title', undefined, f.org.doc.revision);
    const input = f.org.proposalInput('music', null, 'remove');
    const reset = f.org.candidate(input, [], [{ id: 'remove-scope' }], { mode: 'remove', includeProtected: true });
    f.org.commitCandidate(input, reset.state, 'manual');
    const review = f.org.proposalInput('music');
    const keys = review.files.map(file => file.id);
    const proposals = compile(review, { proposals: [{ name: 'Reviewed', evidence: keys,
        create: [{ token: 'new0', kind: 'group', division: 'music', role: 'set', label: 'Reviewed' }],
        changes: keys.map(id => ({ kind: 'placement', id, field: 'groupId', before: null, after: 'new0' })) }] }, review.proposalState);
    const accepted = f.org.candidate(review, proposals, [{ id: proposals[0].id }]);
    const bytes = fs.readFileSync(f.org.store.file);
    assert.throws(() => f.org.store.commit(review.revision, accepted.state, 'ai'), /protected/);
    const malicious = structuredClone(accepted.state);
    malicious.groups.find(g => g.division === 'video').label = { value: 'Unexpected rename', origin: 'ai' };
    assert.throws(() => f.org.commitCandidate(review, malicious), /protected/);
    f.org.inventory.set('new', { key: 'new', path: '/new.mp3', kind: 'audio', division: 'music' });
    assert.throws(() => f.org.commitCandidate(review, accepted.state), /inventory changed/);
    assert.deepEqual(fs.readFileSync(f.org.store.file), bytes);
});

test('group rebuild keeps its scoped files after clearing AI membership in the proposal baseline', () => {
    const f = fixture();
    const album = f.refresh().groups.find(g => g.division === 'music');
    const key = folders.fileKey(album.files[0]);
    f.org.change(state => { state.placements.find(p => p.assetKey === key).groupId.origin = 'ai'; });
    const input = f.org.proposalInput('music', { groupId: album.id }, 'rebuild');
    assert.deepEqual(input.files.map(file => file.id), [key]);
    assert.equal(input.files[0].groupId, null);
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
    const again = reopened.refresh(f.files, f.settings, f.groups, f.makeAsset);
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
    assert.deepEqual(f.org.project(f.files).groups.find(g => g.id === parent.id).albums.map(a => a.id), ids);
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
    reopened.refresh(f.files, f.settings, f.groups, f.makeAsset);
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
    reopened.refresh(f.files, f.settings, f.groups, f.makeAsset);
    assert.equal(reopened.doc.state.sections.find(s => s.id === videoSection.id).label.value, 'Clips and edits');
    assert.deepEqual(reopened.project(f.files).byId.get(parent.id).albums.map(g => g.id), music.map(g => g.id).toReversed());
    const before = fs.readFileSync(f.org.store.file, 'utf8');
    assert.throws(() => edit(video.id, 'assign', { keys: music.map(g => g.id), destinationId: videoSection.id }), /another group/);
    assert.throws(() => edit(video.id, 'remove', { sectionId: videoSection.id, destinationId: musicSection.id }), /another section/);
    assert.throws(() => f.org.editSections({ groupId: video.id, action: 'rename', sectionId: videoSection.id, label: 'Stale', expectedRevision: 0 }), /Stale/);
    assert.equal(fs.readFileSync(f.org.store.file, 'utf8'), before);
    edit(video.id, 'remove', { sectionId: videoSection.id, destinationId: null });
    assert.equal(f.org.doc.state.groups.find(g => g.id === child.id).section.value, null);
    assert.equal(f.org.project(f.files).byId.get(child.id).section, '');
    f.org.doc = f.org.store.undo(f.org.doc.revision);
    assert.equal(f.org.doc.state.groups.find(g => g.id === child.id).section.value, videoSection.id);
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
    assert.throws(() => edit([key], { expectedRevision: 5 }), /Stale/);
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
    assert.throws(() => f.org.merge(albums[0].id, albums[1].id, 0), /Stale/);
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
    assert.equal(doc.state.placements.find(p => p.assetKey === folders.fileKey(extra)).groupId.value, album.id);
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
    assert.deepEqual(projection.groups.map(g => g.title), ['Empty draft', 'Franchise']);
    assert.deepEqual(projection.byId.get(byTitle('Franchise').id).albums.map(g => g.title), ['kept']);
    assert.deepEqual(f.org.groupItems(downloads, { division: 'music' }).map(card => card.title), ['Franchise', 'Empty draft']);
    assert.equal(fs.readFileSync(tracks[0].localFile, 'utf8'), 'loose');
});

test('join, section edits and divider adapters preserve explicit decisions', () => {
    const f = fixture();
    const album = f.refresh().groups.find(g => g.division === 'music');
    f.org.join(album.id, 'Collection', 0);
    const parentId = f.org.doc.state.groups.find(g => g.id === album.id).parent.value;
    f.org.section(album.id, 'Soundtracks', 1);
    f.org.editSection(parentId, 'Soundtracks', 'Scores', 2);
    assert.equal(f.refresh().byId.get(album.id).section, 'Scores');
    f.org.divider(folders.fileKey(f.songs[0]), 'Disc A', 3);
    assert.equal(f.org.doc.state.assets.find(a => a.key === folders.fileKey(f.songs[0])).legacy.value.dividers, 'Disc A');
    f.org.editSection(parentId, 'Scores', null, 4);
    assert.equal(f.org.doc.state.groups.find(g => g.id === album.id).section.value, null);
    f.org.join(album.id, null, 5);
    assert.equal(f.org.doc.state.groups.find(g => g.id === album.id).parent.value, null);
    assert.ok(f.org.doc.state.exclusions.some(e => e.assetKey === folders.fileKey(f.songs[0]) && e.kind === 'noUmbrella'));
});

test('video adapter moves a batch into one newly named group atomically', () => {
    const f = fixture();
    f.refresh();
    f.org.videos(f.videos.map(folders.fileKey), 'New show', 'clip', false, 0);
    const show = f.org.doc.state.groups.find(g => g.label.value === 'New show');
    assert.deepEqual(new Set(f.org.keys(f.org.doc.state, show.id)), new Set(f.videos.map(folders.fileKey)));
    assert.equal(f.org.doc.revision, 1);
    assert.ok(f.org.doc.state.assets.filter(a => a.kind === 'video').every(a => a.legacy.value.kinds === 'clip'));
    assert.throws(() => f.org.videos([folders.fileKey(f.songs[0])], show.id, 'clip', false, 1), /Video changed/);
    assert.equal(f.org.current().revision, 1);
});

test('reset clears AI placements only in scope while preserving manual and legacy groups', () => {
    const f = fixture();
    f.refresh();
    f.org.change(s => {
        const music = s.groups.find(g => g.division === 'music');
        music.label.origin = 'legacy';
        const aiMusic = f.org.target(s, 'AI music', 'music', 'set', 'ai');
        const aiVideo = f.org.target(s, 'AI video', 'video', 'set', 'ai');
        s.placements.find(p => p.assetKey === folders.fileKey(f.songs[1])).groupId = { value: aiMusic.id, origin: 'ai' };
        s.placements.find(p => p.assetKey === folders.fileKey(f.videos[0])).groupId = { value: aiVideo.id, origin: 'ai' };
    });
    const protectedGroup = structuredClone(f.org.doc.state.groups.find(g => g.label.origin === 'legacy'));
    const input = f.org.proposalInput('music');
    const result = f.org.candidate(input, [], [{ id: 'remove-scope' }], { mode: 'remove' });
    f.org.commitCandidate(input, result.state, 'manual');
    assert.ok(!f.org.doc.state.groups.some(g => g.id === protectedGroup.id), 'the legacy group lost its only file, so it vanishes');
    assert.ok(!f.org.doc.state.groups.some(g => g.label.value === 'AI music'));
    assert.ok(f.org.doc.state.groups.some(g => g.label.value === 'AI video'));
    assert.equal(f.org.doc.state.placements.find(p => p.assetKey === folders.fileKey(f.songs[1])).groupId.value, null);
});

test('live folders search and open keep media divisions and manual album title', async () => {
    const f = fixture();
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
        const musicGroup = f.refresh().groups.find(g => g.division === 'music');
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
    tags.setAi(first, ['Happy', 'Dramatic'], { by: 'local' });
    tags.setAi(second, ['Sad'], { by: 'local' });
    folders.setOrganization(f.org);
    try {
        const find = (query, tag = '') => folders.search({ query, tag, kind: 'audio', division: 'music', page: 1, perPage: 10, groups: true }, { settings: f.settings, tagsOf: key => tags.shown(key).map(t => t.name) });
        assert.deepEqual((await find('feel good')).items.map(a => a.key), [first]);
        assert.deepEqual((await find('theatrical')).items.map(a => a.key), [first]);
        assert.deepEqual((await find('melancholy')).items.map(a => a.key), [second]);
        assert.deepEqual((await find('', 'sad')).items.map(a => a.key), [second]);
        f.org.change(s => {
            const aiGroup = f.org.target(s, 'AI music', 'music', 'set', 'ai');
            s.placements.find(p => p.assetKey === first).groupId = { value: aiGroup.id, origin: 'ai' };
        });
        const input = f.org.proposalInput('music');
        const result = f.org.candidate(input, [], [{ id: 'remove-scope' }], { mode: 'remove' });
        f.org.commitCandidate(input, result.state, 'manual');
        assert.deepEqual((await find('happy')).items.map(a => a.key), [first]);
        assert.deepEqual(tags.shown(second).map(t => t.name), ['Sad']);
    } finally {
        folders.setOrganization(null);
    }
});

test('organizer input uses current stable groups and captures their revision', async () => {
    const f = fixture();
    folders.setOrganization(f.org);
    try {
        const album = f.refresh().groups.find(g => g.division === 'music');
        f.org.rename(album.id, 'Edited album', undefined, f.org.doc.revision);
        const input = f.org.proposalInput('music');
        assert.equal(input.revision, f.org.doc.revision);
        assert.ok(input.groups.some(g => g.id === album.id && g.label === 'Edited album'));
        assert.ok(input.files.every(a => a.division === 'music'));
    } finally {
        folders.setOrganization(null);
    }
});

test('source discovery runs only when reconciliation needs it, preserving edits and new files', () => {
    const f = fixture();
    let discoveries = 0;
    const discover = () => { discoveries++; return f.groups; };
    const refresh = () => f.org.refresh(f.files, f.settings, discover, f.makeAsset);
    refresh();
    assert.equal(discoveries, 1);
    const album = f.org.doc.state.groups.find(g => g.division === 'music');
    f.org.rename(album.id, 'Personal album');
    refresh();
    assert.equal(discoveries, 1, 'manual edits do not need source grouping again');
    assert.equal(f.org.doc.state.groups.find(g => g.id === album.id).label.value, 'Personal album');
    const added = { ...f.songs[0], path: path.join(f.roots[0], 'new.mp3'), name: 'new.mp3', rel: 'new.mp3' };
    fs.writeFileSync(added.path, 'new');
    f.files.push(added);
    refresh();
    assert.equal(discoveries, 2, 'new discoveries still reconcile');
    assert.ok(f.org.doc.state.assets.some(a => a.key === folders.fileKey(added)));
    assert.equal(f.org.doc.state.groups.find(g => g.id === album.id).label.value, 'Personal album');
});

test('accepted canonical candidate commits against the captured revision', () => {
    const f = fixture();
    f.refresh();
    const key = folders.fileKey(f.songs[0]);
    const input = f.org.proposalInput('music', { assetKeys: [key] });
    const preview = f.org.candidate(input, [], [{ id: 'remove-scope' }], { mode: 'remove' });
    f.org.commitCandidate(input, preview.state, 'manual');
    assert.equal(f.org.context(key), '');
    assert.throws(() => f.org.commitCandidate(input, preview.state, 'manual'), /Stale/);
});

test('canonical organizer accepts scoped stable IDs atomically and rejects a stale selection', () => {
    const f = fixture();
    f.refresh();
    const input = f.org.proposalInput('audio');
    const [a, b] = input.groups.filter(g => g.role === 'set');
    const proposals = compile(input, { proposals: [{ name: 'JoJo music', evidence: input.files.map(x => x.id), create: [{ token: 'new0', kind: 'group', division: 'music', role: 'umbrella', label: 'JoJo music' }], changes: [
        { kind: 'group', id: a.id, field: 'parent', before: null, after: 'new0' },
        { kind: 'group', id: b.id, field: 'parent', before: null, after: 'new0' },
    ] }] }, input.state);
    const bytes = f.files.map(x => fs.readFileSync(x.path));
    const result = f.org.candidate(input, proposals, [{ id: proposals[0].id }], { mode: 'organize' });
    f.org.commitCandidate(input, result.state, 'ai');
    assert.equal(f.org.doc.revision, input.revision + 1);
    assert.equal(f.org.doc.state.groups.find(g => g.id === a.id).parent.value, f.org.doc.state.groups.find(g => g.id === b.id).parent.value);
    assert.throws(() => f.org.commitCandidate(input, result.state, 'ai'), /Stale/);
    assert.deepEqual(f.files.map(x => fs.readFileSync(x.path)), bytes);
});

test('reset preserves a manual section whose parent link was assigned by AI', () => {
    const f = fixture();
    const album = f.refresh().groups.find(g => g.division === 'music');
    f.org.join(album.id, 'Collection', 0);
    f.org.section(album.id, 'Manual section', 1);
    f.org.change(s => {
        s.groups.find(g => g.id === album.id).parent.origin = 'ai';
        s.placements.find(p => p.groupId.value === album.id).groupId.origin = 'manual'; // keeps the album from emptying on reset
    });
    const section = structuredClone(f.org.doc.state.groups.find(g => g.id === album.id).section);
    const input = f.org.proposalInput('music');
    const result = f.org.candidate(input, [], [{ id: 'remove-scope' }], { mode: 'remove' });
    f.org.commitCandidate(input, result.state, 'manual');
    assert.deepEqual(f.org.doc.state.groups.find(g => g.id === album.id).section, section);
    assert.equal(f.refresh().byId.get(album.id).section, 'Manual section');
});

test('accepted Music removal survives rescan and restart; durable undo keeps new assets', () => {
    const f = fixture();
    f.refresh();
    const before = structuredClone(f.org.doc.state);
    const settings = JSON.stringify({ groupOverrides: f.settings.get('groupOverrides'), coverOverrides: f.settings.get('coverOverrides') });
    const bytes = f.files.map(x => fs.readFileSync(x.path));
    const input = f.org.proposalInput('music');
    const preview = f.org.candidate(input, [], [], { mode: 'remove' });
    const accepted = f.org.candidate(input, [], [{ id: preview.units[0].id }], { mode: 'remove' });
    assert.ok(preview.units[0].before.length);
    assert.deepEqual(preview.units[0].after, accepted.units[0].after);
    f.org.commitCandidate(input, accepted.state, 'manual');
    const video = before.groups.filter(g => g.division === 'video');
    assert.deepEqual(f.org.doc.state.groups.filter(g => g.division === 'video'), video);
    assert.ok(f.org.doc.state.placements.filter(p => f.songs.some(s => folders.fileKey(s) === p.assetKey)).every(p => p.groupId.value === null));
    f.refresh();
    const reopened = new LibraryOrganization({ file: f.org.store.file });
    reopened.refresh(f.files, f.settings, f.groups, f.makeAsset);
    assert.ok(reopened.doc.state.placements.filter(p => f.songs.some(s => folders.fileKey(s) === p.assetKey)).every(p => p.groupId.value === null));
    const extra = { ...f.songs[0], path: path.join(path.dirname(f.songs[0].path), 'new.mp3'), name: 'new.mp3', rel: 'JoJo/new.mp3' };
    fs.writeFileSync(extra.path, 'new');
    const groups = structuredClone(f.groups);
    groups[0].files.push(extra);
    reopened.refresh([...f.files, extra], f.settings, groups, f.makeAsset);
    const restored = reopened.store.undo(reopened.doc.revision);
    for (const p of before.placements) assert.deepEqual(restored.state.placements.find(x => x.assetKey === p.assetKey), p);
    assert.ok(restored.state.assets.some(a => a.key === folders.fileKey(extra)));
    assert.equal(JSON.stringify({ groupOverrides: f.settings.get('groupOverrides'), coverOverrides: f.settings.get('coverOverrides') }), settings);
    assert.deepEqual(f.files.map(x => fs.readFileSync(x.path)), bytes);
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
    const result = f.org.refresh(f.files, f.settings, f.groups, counting);
    assert.equal(built, 0, 'no per-file asset rebuild on the fast path');
    assert.equal(f.org.doc.revision, revision, 'the stored document is not rewritten');
    assert.ok(result.groups.length >= 1, 'the projection still has its groups');

    // A newly discovered file is not covered by the stored document: it takes the full path.
    const extra = { ...f.songs[0], path: path.join(path.dirname(f.songs[0].path), 'extra.mp3'), name: 'extra.mp3', rel: 'JoJo/extra.mp3' };
    fs.writeFileSync(extra.path, 'extra');
    f.org.refresh([...f.files, extra], f.settings, f.groups, counting);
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
    reopened.refresh(f.files, f.settings, f.groups, f.makeAsset);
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
    assert.throws(() => f.org.edit({ action: 'move', keys: [music[0].id], targetId: a.id, expectedRevision: 0 }), /Stale/);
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
    f.org.join(albums[0].id, 'JoJo', f.org.doc.revision);
    const key = folders.fileKey(f.songs[1]);
    const pack = f.org.doc.state.groups.find(g => g.id === albums[1].id);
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

test('refresh reports exactly the newly added keys; first scan and fast path report none', () => {
    const f = fixture();
    const seen = [];
    f.org.onNewAssets = keys => seen.push(keys);
    f.refresh();
    assert.deepEqual(seen, []);
    f.refresh();
    assert.deepEqual(seen, []);
    const extra = path.join(f.roots[2], 'JoJo', 'S01E03.mkv');
    fs.writeFileSync(extra, 'x');
    const added = { path: extra, top: f.roots[2], root: f.roots[2], name: 'S01E03.mkv', rel: 'JoJo/S01E03.mkv', kind: 'video' };
    f.refresh([...f.files, added]);
    assert.deepEqual(seen, [[folders.fileKey(added)]]);
});


test('all six divisions receive bounded descriptive and factual evidence without persisting it', () => {
    const divisions = ['music', 'sfx', 'video', 'image', 'texture', 'gif'];
    const downloads = divisions.map((division, i) => ({ key: `local:${i}`, source: 'local', kind: i < 2 ? 'audio' : division === 'texture' ? 'image' : division, category: division, title: `file${i}`, duration: 2.5, width: 640, height: 480, genre: 'g'.repeat(130), year: '2024', description: 'd'.repeat(510) }));
    const f = fixture(downloads);
    const tags = new Tags({ file: path.join(f.dir, 'settings.json'), get: () => f.dir });
    for (const asset of downloads) {
        tags.setAi(asset.key, ['Rain', 'Fire'], { by: 'local', sig: 'same' });
        tags.remove(asset.key, 'Fire');
        tags.add(asset.key, `Own ${asset.category}`);
    }
    const dirty = tags.shown.bind(tags);
    f.org.tags = { shown: key => [...dirty(key), { name: 'https://secret.invalid/a' }, { name: 'C:\\secret' }, { name: '../secret' }, { name: 'x'.repeat(81) }, { name: {} }, ...Array.from({ length: 15 }, (_, i) => ({ name: `Extra ${i}` }))] };
    f.refresh();
    const before = fs.readFileSync(f.org.store.file, 'utf8');
    const input = f.org.proposalInput('all');
    for (const asset of downloads) {
        const row = input.files.find(file => file.id === asset.key);
        assert.equal(row.tags.length, 12);
        assert.deepEqual(row.tags.slice(0, 2), [`Own ${asset.category}`, 'Rain']);
        assert.ok(row.tags.every(name => typeof name === 'string' && name.length <= 80 && !/[\\/]/.test(name)));
        assert.equal(row.duration, 2.5);
        assert.equal(row.width, 640);
        assert.equal(row.height, 480);
        assert.equal(row.genre, 'g'.repeat(120));
        assert.equal(row.year, '2024');
        assert.equal(row.description, 'd'.repeat(500));
    }
    assert.equal(fs.readFileSync(f.org.store.file, 'utf8'), before);
    Object.assign(f.org.inventory.get(downloads[0].key), { duration: Infinity, width: -1, height: '480', genre: {}, year: '2024-01', description: null });
    const invalid = f.org.proposalInput('all').files.find(file => file.id === downloads[0].key);
    for (const field of ['duration', 'width', 'height', 'genre', 'year', 'description']) assert.equal(Object.hasOwn(invalid, field), false, field);
});

test('overview exposes all six populated divisions, including ungrouped files, without writes', () => {
    const org = Object.create(LibraryOrganization.prototype);
    const assets = ['video', 'music', 'sfx', 'image', 'texture', 'gif'].map((division, i) => ({ key: 'fixture-' + i, division, kind: division === 'music' || division === 'sfx' ? 'audio' : division, path: '/fixture/file-' + i }));
    const doc = { revision: 7, state: { assets, placements: [], groups: [] } };
    org.current = () => doc;
    const before = JSON.stringify(doc), o = org.overview();
    assert.deepEqual(Object.keys(o.divisions), ['video', 'music', 'sfx', 'image', 'texture', 'gif']);
    assert.ok(Object.values(o.divisions).every(groups => groups.length === 1 && groups[0].unassigned && groups[0].files.length === 1));
    assert.equal(o.ungrouped, 6); assert.equal(JSON.stringify(doc), before);
});

test('needsLook marks medium source groups until confirmed or edited by hand', () => {
    const f = fixture();
    const [first, second] = f.groups.filter(g => g.type === 'album');
    first.evidence = { level: 'medium', reasons: ['folder-name'] };
    second.evidence = { level: 'high', reasons: ['album-tag'] };
    f.groups.find(g => g.type === 'series').evidence = { level: 'medium', reasons: ['merged-by-name'] };
    f.groups.find(g => g.type === 'series').seasons[0].title = 'Season 1'; // no evidence: stored before this feature
    const look = () => f.refresh().groups.filter(g => g.needsLook).map(g => g.id);
    let result = f.refresh();
    const albums = result.groups.filter(g => g.type === 'album');
    const medium = albums.find(g => g.evidence.level === 'medium');
    assert.deepEqual(medium.evidence, { level: 'medium', reasons: ['folder-name'] });
    assert.equal(medium.needsLook, true);
    assert.equal(albums.find(g => g.evidence.level === 'high').needsLook, false);
    const series = result.groups.find(g => g.type === 'series');
    assert.equal(series.seasons[0].evidence, undefined);
    assert.equal(series.seasons[0].needsLook, false);
    const revision = f.org.doc.revision;
    assert.equal(look().length, 2);
    assert.equal(f.org.doc.revision, revision, 'a rescan with the same files changes nothing');
    f.org.confirm(medium.id, revision);
    assert.equal(f.refresh().groups.find(g => g.id === medium.id).needsLook, false);
    assert.equal(f.refresh().groups.find(g => g.id === medium.id).evidence.level, 'medium');
    const sid = series.id;
    f.org.change(s => { const g = s.groups.find(x => x.id === sid); g.label = { value: 'JoJo Renamed', origin: 'manual' }; });
    assert.equal(f.refresh().groups.find(g => g.id === sid).needsLook, false);
});

test('a library stored before evidence existed gets evidence on the next rescan, never touching manual work or membership', () => {
    const f = fixture();
    f.refresh();
    // Simulate a pre-evidence document: no marker, no stored evidence.
    const old = JSON.parse(JSON.stringify(f.org.store.load()));
    delete old.migration.evidenceVersion;
    f.org.store.write(old);
    const [first, second] = f.groups.filter(g => g.type === 'album');
    first.evidence = { level: 'medium', reasons: ['folder-name'] };
    second.evidence = { level: 'high', reasons: ['album-tag'] };
    f.groups.find(g => g.type === 'series').evidence = { level: 'medium', reasons: ['merged-by-name'] };
    const before = f.org.store.load(), members = JSON.stringify(before.state.placements.map(p => [p.assetKey, p.groupId.value]));
    const renamed = before.state.groups.find(g => g.division === 'video');
    f.org.change(s => { s.groups.find(g => g.id === renamed.id).label = { value: 'My show', origin: 'manual' }; });
    const result = f.refresh();
    const stored = f.org.store.load().state;
    const albums = result.groups.filter(g => g.type === 'album');
    assert.deepEqual(albums.map(g => g.evidence.level).sort(), ['high', 'medium']);
    assert.equal(albums.filter(g => g.needsLook).length, 1);
    assert.equal(stored.groups.find(g => g.id === renamed.id).metadata.value.evidence, undefined, 'manual label: untouched');
    assert.equal(JSON.stringify(stored.placements.map(p => [p.assetKey, p.groupId.value])), members);
    const revision = f.org.doc.revision;
    f.refresh();
    assert.equal(f.org.doc.revision, revision, 'second rescan changes nothing');
});

test('overview counts groups that need a look', () => {
    const f = fixture();
    f.groups.find(g => g.type === 'album').evidence = { level: 'medium', reasons: ['folder-name'] };
    f.refresh();
    assert.equal(f.org.overview().needsLook, 1);
});

test('Chunk 217: overview marks each group needsLook with its why code', () => {
    const f = fixture();
    f.groups.find(g => g.type === 'album').evidence = { level: 'medium', reasons: ['folder-name'] };
    f.refresh();
    const music = f.org.overview().divisions.music.filter(g => !g.unassigned);
    const look = music.filter(g => g.needsLook);
    assert.equal(look.length, 1);
    assert.equal(look[0].why, 'folder-name');
    f.org.confirm(look[0].id, f.org.doc.revision);
    assert.ok(f.org.overview().divisions.music.every(g => !g.needsLook));
});

test('undoRun restores the pre-run organization after AI commits, refuses after a hand edit, and touches no media', () => {
    const f = fixture();
    f.refresh();
    const first = f.org.current();
    const original = JSON.stringify(first.state);
    f.org.runSnapshot('run-1');
    const target = first.state.groups[0].id;
    f.org.change(s => { s.groups.find(g => g.id === target).label = { value: 'Named by AI', origin: 'ai' }; }, first.revision, 'ai');
    const ran = f.org.current();
    assert.throws(() => f.org.undoRun('other-run', ran.revision), /no organize run/i);
    f.org.undoRun('run-1', ran.revision);
    const restored = f.org.current();
    assert.equal(JSON.stringify(restored.state), original);
    assert.equal(restored.revision, ran.revision + 1);
    assert.deepEqual(restored.state.assets, first.state.assets, 'media records untouched');
    // A hand edit after the run blocks Undo organize and changes nothing.
    f.org.runSnapshot('run-2');
    const base = f.org.current();
    f.org.change(s => { s.groups.find(g => g.id === target).label = { value: 'AI again', origin: 'ai' }; }, base.revision, 'ai');
    f.org.change(s => { s.groups.find(g => g.id === target).label = { value: 'Mine', origin: 'manual' }; });
    const edited = JSON.stringify(f.org.current());
    assert.throws(() => f.org.undoRun('run-2', f.org.current().revision), /You changed groups after organizing/);
    assert.equal(JSON.stringify(f.org.current()), edited);
});

test('runSnapshot keeps the first snapshot of a run and overview reports Needs a look per division', () => {
    const f = fixture();
    f.groups.find(g => g.type === 'album').evidence = { level: 'medium', reasons: ['folder-name'] };
    f.refresh();
    f.org.runSnapshot('run-1');
    const revision = f.org.current().revision;
    f.org.change(s => { s.groups[0].label = { value: 'Later', origin: 'ai' }; }, revision, 'ai');
    f.org.runSnapshot('run-1'); // a resumed run must not overwrite the true "before"
    assert.equal(f.org.undoRun('run-1', f.org.current().revision).state.groups.some(g => g.label.value === 'Later'), false);
    assert.deepEqual(f.org.overview().needsLookBy, { music: 1 });
});

test('Rebuild regroups from folders like a fresh library, clears hand edits and can be undone', () => {
    const f = fixture(), fresh = fixture();
    const expected = fresh.refresh().groups.length;
    f.refresh();
    // Reset organization… shape: every file hand-ungrouped; one album renamed by hand and left alone.
    const before = f.org.change(s => {
        const album = s.groups.find(g => g.division === 'music');
        album.label = { value: 'My JoJo', origin: 'manual' };
        for (const p of s.placements) if (p.groupId.origin === 'source' && p.groupId.value !== album.id) p.groupId = { value: null, origin: 'manual' };
        s.exclusions = s.placements.filter(p => !p.groupId.value).map(p => ({ assetKey: p.assetKey, kind: 'ungrouped', decision: { value: true, origin: 'manual' } }));
    });
    assert.ok(before.state.placements.some(p => p.groupId.value === null));
    const oldIds = new Set(before.state.groups.map(g => g.id));
    f.org.fixes.record([{ action: 'rename' }], before.revision);
    assert.ok(f.org.fixes.count() > 0);
    f.settings.update({ coverOverrides: { fixture: 'previous-cover' } });
    f.org.startOver(f.settings);
    const run = f.org.lastRunId();
    const after = f.refresh();
    assert.equal(f.org.doc.state.placements.filter(p => !p.groupId.value).length, 0, JSON.stringify([f.org.doc.state.placements.filter(p => !p.groupId.value), f.org.doc.state.groups.map(g=>[g.id,g.label,g.role])]));
    assert.equal(f.org.doc.state.exclusions.length, 0);
    assert.ok(f.org.doc.state.groups.every(g => g.label.value !== 'My JoJo' && !oldIds.has(g.id)));
    assert.deepEqual(f.settings.get('coverOverrides'), {});
    assert.equal(f.org.fixes.count(), 0);
    assert.equal(after.groups.length, expected);
    f.org.undoRun(run, f.org.current().revision, f.settings);
    assert.ok(f.org.doc.state.groups.some(g => g.label.value === 'My JoJo'));
    assert.deepEqual(f.settings.get('coverOverrides'), { fixture: 'previous-cover' });
    assert.ok(f.org.fixes.count() > 0);
    assert.ok(f.org.doc.state.placements.some(p => p.groupId.value === null));
});

test('Rebuild clears a manually created divider and Undo restores it', () => {
    const f = fixture(); f.refresh();
    f.org.videos([folders.fileKey(f.videos[0])], null, 'clip');
    const state = f.org.doc.state, umbrella = state.groups.find(g => g.role === 'umbrella' && g.division === 'video');
    const clips = state.groups.find(g => g.parent?.value === umbrella.id && g.label.value === 'Clips');
    const divider = state.sections.find(s => s.id === clips.section?.value);
    assert.equal(divider.label.value, 'Clips');
    assert.equal(divider.groupId, umbrella.id);
    f.org.editSections({ action: 'create', groupId: umbrella.id, label: 'Araki extras', expectedRevision: f.org.doc.revision });
    f.org.startOver(f.settings); f.refresh();
    assert.ok(!f.org.doc.state.sections.some(s => s.label.value === 'Araki extras'));
    f.org.undoRun(f.org.lastRunId(), f.org.current().revision, f.settings);
    assert.ok(f.org.doc.state.sections.some(s => s.label.value === 'Araki extras'));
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
