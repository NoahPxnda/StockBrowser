const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempSettings } = require('./helpers');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { Tags } = require('../plugin/core/tags');
const { memberHash } = require('../plugin/core/enrichment');
const d = value => ({ value, origin: 'manual' });
function fixture() {
    const settings = tempSettings();
    const tags = new Tags(settings);
    const file = path.join(settings.get('libraryDir'), 'organization.json');
    const org = new LibraryOrganization({ file, tags });
    const assets = ['a','b','c'].map(key => ({ key, source: 'folders', kind: 'audio', division: 'music', path: path.join(settings.get('libraryDir'), key + '.mp3') }));
    fs.mkdirSync(settings.get('libraryDir'), { recursive: true });
    for (const a of assets) fs.writeFileSync(a.path, a.key);
    org.store.migrate({ inventory: assets, groups: [], groupOverrides: {}, coverOverrides: {} });
    org.current();
    org.change(s => {
        s.groups.push({ id: 'parent', division: 'music', role: 'umbrella', label: d('Franchise'), parent: d(null) });
        for (const [i,id] of ['one','two'].entries()) {
            const keys = i ? ['c'] : ['a','b'];
            s.groups.push({ id, division: 'music', role: 'set', label: d(id), parent: d('parent'),
                albumIdentity: d({ version: 1, source: 'musicbrainz', releaseGroupId: '11111111-2222-3333-4444-555555555555', title: id, memberKeys: keys, memberHash: memberHash(keys) }) });
            for (const p of s.placements) if (keys.includes(p.assetKey)) p.groupId = d(id);
        }
    });
    return { org, tags, settings, assets, reload: () => new LibraryOrganization({ file, tags: new Tags(settings) }) };
}
function confirmed(org, edit) {
    const expectedRevision = org.current().revision;
    const preview = org.previewEdit({ ...edit, expectedRevision });
    return org.edit({ ...edit, expectedRevision, confirmation: preview.confirmation });
}
test('confirmed recursive dissolve retains accepted evidence and Undo restores all descendants after reload', () => {
    const f = fixture(), before = structuredClone(f.org.current().state);
    const bytes = f.assets.map(a => fs.readFileSync(a.path));
    const stats = f.assets.map(a => { const s = fs.statSync(a.path); return [a.path, s.size, s.mtimeMs]; });
    assert.throws(() => f.org.edit({ action: 'dissolve', keys: ['parent'], expectedRevision: f.org.doc.revision }), /confirm/i);
    confirmed(f.org, { action: 'dissolve', keys: ['parent'] });
    const reopened = f.reload(), doc = reopened.current();
    assert.equal(doc.state.groups.length, 0);
    assert.ok(doc.state.placements.every(p => p.groupId.value === null && p.groupId.origin === 'manual'));
    assert.equal(doc.state.albumHistory.length, 2);
    reopened.undo(doc.revision);
    assert.deepEqual(reopened.current().state, before);
    assert.deepEqual(f.assets.map(a => fs.readFileSync(a.path)), bytes);
    assert.deepEqual(f.assets.map(a => { const s = fs.statSync(a.path); return [a.path, s.size, s.mtimeMs]; }), stats);
});
module.exports = { fixture, confirmed };
test('batch display edits and album fields persist without changing track titles or source files', () => {
    const f = fixture();
    f.org.edit({ action: 'display', keys: ['a','b'], names: { a: 'First title', b: 'Second title' }, expectedRevision: f.org.doc.revision });
    f.org.edit({ action: 'albumMetadata', keys: ['one'], fields: { album: 'Renamed album', artist: 'Composer', year: '2001', genre: 'Score' }, expectedRevision: f.org.doc.revision });
    const org = f.reload(); org.current();
    assert.deepEqual(['a','b'].map(key => org.asset({ key, title: key }).title), ['First title','Second title']);
    assert.deepEqual(org.asset({ key: 'a' }).album, 'Renamed album');
    assert.equal(org.asset({ key: 'a' }).author, 'Composer');
    assert.equal(org.asset({ key: 'c' }).album, 'two');
    assert.deepEqual(f.assets.map(a => fs.readFileSync(a.path, 'utf8')), ['a','b','c']);
    org.undo(org.doc.revision);
    assert.equal(org.asset({ key: 'a' }).album, 'one');
});
test('tag batch is one durable Undo and refuses stale selections', () => {
    const f = fixture();
    f.tags.setAi('a', ['Happy'], { by: 'fixture' });
    f.tags.add('c', 'Unrelated');
    const before = fs.readFileSync(f.tags.file);
    f.org.edit({ action: 'tags', keys: ['a','b'], tags: { add: ['Score'], remove: ['Happy'] }, expectedRevision: f.org.doc.revision });
    assert.deepEqual(f.tags.shown('a').map(t => t.name), ['Score']);
    assert.deepEqual(f.tags.shown('b').map(t => t.name), ['Score']);
    assert.throws(() => f.org.edit({ action: 'tags', keys: ['a'], tags: { add: ['Bad'] }, expectedRevision: 0 }), /Stale/);
    const org = f.reload(); org.current();
    org.undo(org.doc.revision);
    assert.deepEqual(JSON.parse(fs.readFileSync(f.tags.file)), JSON.parse(before));
});

test('cover changes have one Undo and parent covers follow confirmed moves after reload', async () => {
    const f = fixture();
    const { effectiveTrackCover } = require('../plugin/core/groupcover');
    const cover = path.join(f.settings.get('libraryDir'), 'retained.png'); fs.writeFileSync(cover, 'fixture art');
    f.org.cover('two', cover, f.org.doc.revision);
    const revision = f.org.doc.revision;
    assert.equal(f.reload().current().state.groups.find(g => g.id === 'two').metadata.value.reviewCover, cover);
    assert.throws(() => f.org.edit({ action: 'move', keys: ['a'], targetId: 'two', expectedRevision: revision }), /confirm/i);
    confirmed(f.org, { action: 'move', keys: ['a'], targetId: 'two' });
    const org = f.reload(); org.current();
    const standalone = { key: 'a', localThumb: 'original.png', kind: 'audio' };
    assert.equal(await effectiveTrackCover(standalone, org, async g => g.reviewCover || null), cover);
    org.undo(org.doc.revision);
    assert.equal(await effectiveTrackCover(standalone, org, async g => g.reviewCover || null), null);
    org.edit({ action: 'remove', keys: ['a'], expectedRevision: org.doc.revision, confirmation: org.previewEdit({ action: 'remove', keys: ['a'], expectedRevision: org.doc.revision }).confirmation });
    assert.equal(await effectiveTrackCover(standalone, org, async () => cover), 'original.png');
    assert.equal(fs.readFileSync(cover, 'utf8'), 'fixture art');
});
for (const direction of ['edit', 'undo']) for (const stage of ['intent', 'tags-before', 'tags-after', 'commit-before', 'commit-after']) {
    test(`${direction} recovers after failure at ${stage}, retaining unrelated tags`, () => {
        const f = fixture();
        f.tags.add('a', 'Original');
        const edit = () => f.org.edit({ action: 'tags', keys: ['a','b'], tags: { add: ['Score'] }, expectedRevision: f.org.doc.revision });
        if (direction === 'undo') edit();
        let writes = 0;
        const storeWrite = f.org.store.write.bind(f.org.store), tagsWrite = f.tags.write.bind(f.tags);
        f.org.store.write = doc => {
            writes++;
            if (stage === 'intent' && writes === 1 || stage === 'commit-before' && writes === 2) throw Error('Injected');
            storeWrite(doc);
            if (stage === 'commit-after' && writes === 2) throw Error('Injected');
        };
        f.tags.write = data => {
            if (stage === 'tags-before') throw Error('Injected');
            tagsWrite(data);
            if (stage === 'tags-after') throw Error('Injected');
        };
        assert.throws(() => direction === 'edit' ? edit() : f.org.undo(f.org.doc.revision), /Injected/);
        const other = new Tags(f.settings); other.add('c', 'Unrelated');
        const reopened = f.reload(); reopened.current();
        const applied = stage !== 'intent';
        assert.equal(other.fresh().items.a.own.includes('Score'), direction === 'edit' ? applied : !applied);
        assert.deepEqual(other.shown('c').map(t => t.name), ['Unrelated']);
        if (direction === 'edit' && applied) {
            reopened.undo(reopened.doc.revision);
            assert.deepEqual(other.fresh().items.a.own, ['Original']);
            assert.equal(other.entry('b'), null);
        }
    });
}
test('external selected-tag changes block recovery and Undo without overwriting either edit', () => {
    for (const pending of [false, true]) {
        const f = fixture();
        if (pending) f.tags.write = () => { throw Error('Interrupted'); };
        try { f.org.edit({ action: 'tags', keys: ['a'], tags: { add: ['Score'] }, expectedRevision: f.org.doc.revision }); } catch (e) { assert.match(e.message, /Interrupted/); }
        const other = new Tags(f.settings); other.add('a', 'Later edit');
        const bytes = fs.readFileSync(other.file);
        const org = f.reload();
        assert.throws(() => pending ? org.current() : org.undo(org.current().revision), /blocked/);
        assert.deepEqual(fs.readFileSync(other.file), bytes);
    }
});
test('accepted merge keeps destination identity, prior evidence, track names and rejects a stale confirmation', () => {
    const f = fixture(), original = structuredClone(f.org.doc.state);
    const edit = { action: 'merge', keys: ['one'], targetId: 'two', expectedRevision: f.org.doc.revision };
    const preview = f.org.previewEdit(edit);
    assert.deepEqual(preview.memberKeys, ['a','b','c']);
    f.org.rename('two', 'New name', undefined, f.org.doc.revision);
    assert.throws(() => f.org.edit({ ...edit, confirmation: preview.confirmation }), /Stale|confirm/);
    confirmed(f.org, { action: 'merge', keys: ['one'], targetId: 'two' });
    const state = f.reload().current().state;
    assert.ok(!state.groups.some(g => g.id === 'one'));
    const target = state.groups.find(g => g.id === 'two');
    assert.deepEqual(target.albumIdentity, original.groups.find(g => g.id === 'two').albumIdentity);
    assert.notEqual(target.albumIdentity.value.memberHash, memberHash(['a','b','c']));
    assert.deepEqual(state.albumHistory[0].albumIdentity, original.groups.find(g => g.id === 'one').albumIdentity);
    assert.deepEqual(state.assets, original.assets);
});
test('a dead process releases locks so its pending tag edit can recover', () => {
    const f = fixture();
    const script = `const { LibraryOrganization } = require('./plugin/core/libraryorganization');
        const { Tags } = require('./plugin/core/tags');
        const tags = new Tags({ file: ${JSON.stringify(f.settings.file || path.join(f.dir, 'settings.json'))}, get: () => ${JSON.stringify(f.settings.get('libraryDir'))} });
        const org = new LibraryOrganization({ file: ${JSON.stringify(f.org.store.file)}, tags });
        org.current(); tags.write = () => process.exit(7);
        org.edit({ action: 'tags', keys: ['a'], tags: { add: ['Recovered'] }, expectedRevision: org.doc.revision });`;
    const child = require('child_process').spawnSync(process.execPath, ['-e', script], { cwd: path.join(__dirname, '..') });
    assert.equal(child.status, 7, child.stderr.toString());
    const reopened = f.reload(); reopened.current();
    assert.deepEqual(reopened.tags.shown('a').map(t => t.name), ['Recovered']);
    reopened.undo(reopened.doc.revision);
    assert.deepEqual(reopened.tags.shown('a'), []);
});
test('confirmed membership adopts destination artwork while keeping its old evidence scope', () => {
    const f = fixture();
    const cover = path.join(f.settings.get('libraryDir'), 'accepted.png'); fs.writeFileSync(cover, 'accepted picture');
    f.org.acceptedCover = id => id === 'two' ? cover : null;
    confirmed(f.org, { action: 'move', keys: ['a'], targetId: 'two' });
    const reopened = f.reload(); reopened.current();
    assert.equal(reopened.coverOverride('two'), cover);
    assert.deepEqual(reopened.doc.state.groups.find(g => g.id === 'two').albumIdentity.value.memberKeys, ['c']);
    reopened.undo(reopened.doc.revision);
    assert.equal(reopened.coverOverride('two'), undefined);
});
test('invalid review inputs cannot write tags or metadata; a failed intent never leaks cached tags', () => {
    const f = fixture(), before = fs.readFileSync(f.org.store.file);
    for (const edit of [
        { action: 'display', keys: ['a','b'], names: { a: 'Only one' } },
        { action: 'albumMetadata', keys: ['one'], fields: { path: 'bad' } },
        { action: 'albumMetadata', keys: ['one'], fields: { year: 'Yesterday' } },
        { action: 'tags', keys: ['a','missing'], tags: { add: ['Score'] } },
        { action: 'tags', keys: ['a'], tags: { add: [123] } },
    ]) assert.throws(() => f.org.edit({ ...edit, expectedRevision: f.org.doc.revision }));
    assert.deepEqual(fs.readFileSync(f.org.store.file), before);
    f.org.store.write = () => { throw Error('No journal'); };
    assert.throws(() => f.org.edit({ action: 'tags', keys: ['a'], tags: { add: ['Unsaved'] }, expectedRevision: f.org.doc.revision }), /No journal/);
    assert.deepEqual(f.tags.shown('a'), []);
});
test('cover save rejects invalid pictures and stale revisions and never deletes the previous picture', async () => {
    const f = fixture(), { setGroupCover } = require('../plugin/core/groupcover');
    const group = { id: 'one' }, dir = path.join(f.settings.get('libraryDir'), 'covers');
    const options = { settings: f.settings, dir, folderCover: async () => null, validate: bytes => bytes.toString() === 'picture',
        save: file => f.org.cover(group.id, file, f.org.doc.revision) };
    await assert.rejects(setGroupCover(group, 'data', 'data:image/png;base64,YmFk', options), /could not be read/);
    const old = await setGroupCover(group, 'data', 'data:image/png;base64,cGljdHVyZQ==', options);
    const revision = f.org.doc.revision;
    const next = await setGroupCover(group, 'data', 'data:image/png;base64,cGljdHVyZQ==', options);
    assert.ok(fs.existsSync(old)); assert.notEqual(old, next);
    f.org.undo(f.org.doc.revision);
    assert.equal(f.org.coverOverride('one'), old);
    assert.throws(() => f.org.cover('one', next, revision), /Stale/);
});
test('saved rejections remain reviewable after their album is merged and can be reset with Undo', async () => {
    const f = fixture(), review = require('../plugin/core/albumreview');
    f.org.change(s => { s.groups.find(g => g.id === 'one').albumRejections = d([{ version: 1, kind: 'label', target: { assetKey: 'a', label: 'Wrong title' }, memberKeys: ['a','b'], memberHash: memberHash(['a','b']) }]); });
    confirmed(f.org, { action: 'merge', keys: ['one'], targetId: 'two' });
    const input = { state: f.org.doc.state };
    const prepared = await review.prepare(input, { collections: [{ groupId: 'two', memberKeys: ['a','b'], memberHash: memberHash(['a','b']), searchState: 'completed', candidates: [], unmeasuredKeys: [] }] });
    assert.equal(prepared.units[0].rejectionScope.albumRejections.value.length, 1);
    assert.ok(review.display(prepared)[0].resets.some(r => r.label.includes('saved in one')));
    const unit = prepared.units[0], token = [...unit.resets].find(([, value]) => value.rejection)[0];
    const state = await review.accept(prepared, [{ id: unit.id, action: 'reset-decisions', resetTokens: [token], confirmReset: true }]);
    f.org.change(s => Object.assign(s, state));
    assert.equal(f.org.doc.state.albumHistory[0].albumRejections, undefined);
    f.org.undo(f.org.doc.revision);
    assert.equal(f.org.doc.state.albumHistory[0].albumRejections.value.length, 1);
});

test('dissolving a franchise preserves rejected placement evidence about a nonaccepted destination', () => {
    const f = fixture();
    f.org.change(s => {
        delete s.groups.find(g => g.id === 'two').albumIdentity;
        s.groups.find(g => g.id === 'one').albumRejections = d([{ version: 1, kind: 'placement', target: { assetKey: 'a', groupId: 'two' }, memberKeys: ['a','b'], memberHash: memberHash(['a','b']) }]);
    });
    confirmed(f.org, { action: 'dissolve', keys: ['parent'] });
    const state = f.reload().current().state;
    assert.equal(state.albumHistory.find(g => g.id === 'one').albumRejections.value[0].target.groupId, 'two');
    assert.ok(state.albumHistory.some(g => g.id === 'two'));
});
test('late setup results cannot overwrite a review edit or manually saved names and album fields', () => {
    const f = fixture(), revision = f.org.doc.revision, old = structuredClone(f.org.doc.state);
    f.org.edit({ action: 'albumMetadata', keys: ['one'], fields: { artist: 'Manual artist' }, expectedRevision: revision });
    assert.throws(() => f.org.store.commit(revision, old, 'ai'), /Stale/);
    assert.throws(() => f.org.change(s => { s.groups.find(g => g.id === 'one').metadata = { origin: 'ai', value: { artist: 'Late artist' } }; }, f.org.doc.revision, 'ai'), /protected/);
    assert.equal(f.org.current().state.groups.find(g => g.id === 'one').metadata.value.artist, 'Manual artist');
});
