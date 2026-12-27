const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const { fileKey, groupAsset } = require('../plugin/core/sources/folders');
const { OrganizationStore } = require('../plugin/core/organizationstore');

function fixture() {
    const dir = tempDir();
    const music = path.join(dir, 'music');
    const video = path.join(dir, 'video');
    fs.mkdirSync(music); fs.mkdirSync(video);
    const file = (root, name, kind) => {
        const full = path.join(root, name);
        fs.writeFileSync(full, name);
        return { path: full, top: root, name, kind };
    };
    const songs = [file(music, 'one.mp3', 'audio'), file(music, 'two.mp3', 'audio')];
    const episodes = [file(video, 'S01E01.mkv', 'video'), file(video, 'S01E01-special.mkv', 'video')];
    const loose = file(music, 'loose.mp3', 'audio');
    const album = { type: 'album', kind: 'audio', title: 'JoJo', dir: music, top: music, artist: 'Artist', files: songs };
    const season = { type: 'season', kind: 'video', title: 'Season 1', dir: video, top: video, number: 1, group: 'Episodes', files: episodes };
    const series = { type: 'series', kind: 'video', title: 'JoJo', dir: video, top: video, seasons: [season], files: episodes };
    season.series = series;
    const overrides = {
        albums: { [songs[0].path.toLowerCase()]: { album: 'JoJo', artist: 'Artist', disc: 1 } },
        dividers: { [songs[0].path.toLowerCase()]: '' },
        single: { [loose.path.toLowerCase()]: true, [songs[0].path.toLowerCase()]: true },
        mine: { [songs[0].path.toLowerCase()]: true },
        kinds: { 'missing/video.mkv': 'ova' },
        groupMeta: { jojo: { name: 'JoJo', type: 'franchise', tag: 'JOJO', aliases: ['JJBA'], sections: ['Songs'] } },
    };
    const covers = { [groupAsset(album).id]: 'cover.jpg', missing: 'lost.jpg' };
    return { dir, songs, episodes, loose, album, season, series, input: { inventory: [...songs, ...episodes, loose], groups: [album, series], groupOverrides: overrides, coverOverrides: covers } };
}

test('migration keeps scoped IDs, every asset once, legacy records and original media', () => {
    const f = fixture();
    const before = f.input.inventory.map(x => fs.readFileSync(x.path));
    const store = new OrganizationStore(path.join(f.dir, 'organization.json'));
    const doc = store.migrate(f.input);
    assert.equal(doc.state.groups.filter(g => g.label.value === 'JoJo').length, 2);
    assert.notEqual(doc.state.groups.find(g => g.division === 'music').id, doc.state.groups.find(g => g.division === 'video').id);
    assert.equal(doc.state.placements.length, f.input.inventory.length);
    assert.equal(new Set(doc.state.placements.map(p => p.assetKey)).size, f.input.inventory.length);
    assert.equal(doc.state.placements.find(p => p.assetKey === fileKey(f.loose)).groupId.value, null);
    assert.equal(doc.state.exclusions.length, 1); // The later album placement wins over single.
    assert.equal(doc.state.assets.find(a => a.key === fileKey(f.songs[0])).legacy.value.dividers, '');
    assert.equal(doc.state.groups.find(g => g.division === 'video').metadata.value.tag, 'JOJO');
    assert.equal(doc.state.groups.find(g => g.division === 'music').metadata.value.tag, 'JOJO');
    assert.equal(doc.migration.groupIds[`music:${groupAsset(f.album).id}`], doc.state.groups.find(g => g.division === 'music').id);
    assert.equal(doc.migration.unmatchedCovers.missing, 'lost.jpg');
    assert.equal(doc.state.pending[0].key, 'missing/video.mkv');
    assert.deepEqual(store.migrate({ inventory: [], groups: [] }), doc);
    assert.deepEqual(f.input.inventory.map(x => fs.readFileSync(x.path)), before);
});

test('a commit does not re-read the document it just wrote', () => {
    const f = fixture();
    const store = new OrganizationStore(path.join(f.dir, 'organization.json'));
    const initial = store.migrate(f.input);
    store.commit(0, initial.state, 'manual');
    const read = fs.readFileSync;
    let reads = 0;
    fs.readFileSync = (...args) => { reads++; return read(...args); };
    try {
        const next = store.commit(1, initial.state, 'manual');
        assert.equal(store.load().revision, next.revision);
    } finally { fs.readFileSync = read; }
    assert.equal(reads, 0);
    assert.equal(new OrganizationStore(store.file).load().revision, 2);
});

// The store hands out its cached document, and the current state shares unchanged rows with the undo state.
test('edits, undo and redo never change a stored state, and a used candidate stays separate', () => {
    const f = fixture();
    const store = new OrganizationStore(path.join(f.dir, 'organization.json'));
    const initial = store.migrate(f.input);
    const rename = (doc, value) => {
        const state = structuredClone(doc.state);
        state.groups[0].label = { value, origin: 'manual' };
        const next = store.commit(doc.revision, state, 'manual');
        state.groups[0].label.value = 'changed after the save';
        state.placements.length = 0;
        return next;
    };
    const onDisk = () => JSON.parse(fs.readFileSync(store.file, 'utf8'));
    const kept = [];
    const check = doc => {
        assert.deepEqual(store.load(), onDisk());
        kept.push([doc, JSON.stringify(doc)]);
        for (const [old, text] of kept) assert.equal(JSON.stringify(old), text);
        return doc;
    };
    let doc = check(rename(check(initial), 'First'));
    doc = check(rename(doc, 'Second'));
    assert.equal(doc.undo.groups[0].label.value, 'First');
    doc = check(store.undo(doc.revision));
    assert.equal(doc.state.groups[0].label.value, 'First');
    doc = check(store.redo(doc.revision));
    assert.equal(doc.state.groups[0].label.value, 'Second');
    check(store.paint({ [doc.state.groups[0].id]: 3 }));
    check(store.reconcile(f.input));
    assert.deepEqual(new OrganizationStore(store.file).load(), onDisk());
});

test('validation, provenance, stale revision and durable undo are atomic', () => {
    const f = fixture();
    const store = new OrganizationStore(path.join(f.dir, 'organization.json'));
    const initial = store.migrate(f.input);
    const bad = structuredClone(initial.state);
    bad.placements.push(structuredClone(bad.placements[0]));
    assert.throws(() => store.commit(0, bad, 'manual'), /duplicate|placement/);
    const parentCycle = structuredClone(initial.state);
    parentCycle.groups[0].parent = { value: parentCycle.groups[1].id, origin: 'manual' };
    assert.throws(() => store.commit(0, parentCycle, 'manual'), /parent/);
    const foreign = structuredClone(initial.state);
    foreign.placements[0].groupId = { value: foreign.groups.find(g => g.division === 'video').id, origin: 'manual' };
    assert.throws(() => store.commit(0, foreign, 'manual'), /division/);
    const badOrder = structuredClone(initial.state);
    badOrder.groups[0].order = { value: -1, origin: 'manual' };
    assert.throws(() => store.commit(0, badOrder, 'manual'), /order/);
    const ai = structuredClone(initial.state);
    ai.groups[0].label = { value: 'Renamed', origin: 'ai' };
    assert.throws(() => store.commit(0, ai, 'ai'), /protected/);
    const spoof = structuredClone(initial.state);
    spoof.assets.find(a => a.path === f.episodes[0].path).legacy = { value: { kinds: 'clip' }, origin: 'manual' };
    assert.throws(() => store.commit(0, spoof, 'ai'), /origin/);
    const edited = structuredClone(initial.state);
    edited.groups[0].label = { value: 'New JoJo', origin: 'manual' };
    const committed = store.commit(0, edited, 'manual');
    assert.equal(committed.revision, 1);
    assert.throws(() => store.commit(0, edited, 'manual'), /library changed/);
    const reopened = new OrganizationStore(store.file);
    assert.deepEqual(reopened.load(), committed);
    const undone = reopened.undo(1);
    assert.equal(undone.revision, 2);
    assert.deepEqual(undone.state, initial.state);
    assert.equal(undone.undo, null);
    assert.throws(() => reopened.undo(2), /Nothing to undo/);
});

test('occupied lock, malformed document and failed rename leave files untouched', () => {
    const f = fixture();
    const store = new OrganizationStore(path.join(f.dir, 'organization.json'));
    const initial = store.migrate(f.input);
    const original = fs.readFileSync(store.file);
    fs.writeFileSync(`${store.file}.lock`, 'owner');
    assert.throws(() => store.commit(0, initial.state, 'manual'), /locked/);
    assert.equal(fs.readFileSync(`${store.file}.lock`, 'utf8'), 'owner');
    fs.unlinkSync(`${store.file}.lock`);
    const rename = fs.renameSync;
    fs.renameSync = () => { throw new Error('rename failed'); };
    try { assert.throws(() => store.commit(0, initial.state, 'manual'), /rename failed/); }
    finally { fs.renameSync = rename; }
    assert.deepEqual(fs.readFileSync(store.file), original);
    assert.deepEqual(store.load(), initial);
    assert.equal(fs.readdirSync(f.dir).filter(x => x.endsWith('.tmp')).length, 0);
    fs.writeFileSync(store.file, '{bad json');
    assert.throws(() => store.load());
    assert.equal(fs.readFileSync(store.file, 'utf8'), '{bad json');
});
