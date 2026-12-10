const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { Tags } = require('../plugin/core/tags');
const { openDraft } = require('../plugin/core/organizationdraft');
const { Settings } = require('../plugin/core/settings');

// Two music albums ("A", "B") with two tracks each, and one video file, all in a stored organization.
function fixture() {
    const dir = tempDir();
    const file = (name, kind) => {
        const full = path.join(dir, name);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, name);
        return { path: full, top: dir, root: dir, name: path.basename(name), rel: name, kind };
    };
    const files = ['a/1.mp3', 'a/2.mp3', 'b/1.mp3', 'b/2.mp3'].map(n => file(n, 'audio')).concat(file('v/clip.mkv', 'video'));
    const tags = new Tags(new Settings(path.join(dir, 'settings.json')));
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json'), tags });
    org.store.reconcile({ soundKeys: new Set(), inventory: files.map(f => ({ ...folders.asset(f, f.kind === 'audio' ? 'music' : 'video'), path: f.path })), groups: [], groupOverrides: {}, coverOverrides: {} });
    const keys = files.map(folders.fileKey);
    const edit = (target, edit_) => target.edit({ ...edit_, expectedRevision: target.current().revision });
    edit(org, { action: 'create', keys: keys.slice(0, 2), label: 'A' });
    edit(org, { action: 'create', keys: keys.slice(2, 4), label: 'B' });
    const id = label => org.current().state.groups.find(g => g.label.value === label).id;
    return { org, files, keys, edit, tags, a: id('A'), b: id('B'), bytes: () => fs.readFileSync(org.store.file, 'utf8') };
}
const labels = target => target.current().state.groups.map(g => g.label.value).sort();

test('edits stay in the draft', () => {
    const f = fixture(), before = f.bytes(), d = openDraft(f.org);
    f.edit(d.org, { action: 'rename', keys: [f.a], label: 'A2' });
    f.edit(d.org, { action: 'move', keys: [f.keys[2]], targetId: f.a });
    assert.equal(f.bytes(), before);
    assert.ok(labels(d.org).includes('A2'));
    assert.equal(d.org.current().state.placements.find(p => p.assetKey === f.keys[2]).groupId.value, f.a);
    assert.equal(d.steps(), 2);
});

test('undo and redo walk many steps; a new edit clears redo', () => {
    const f = fixture(), d = openDraft(f.org);
    for (const label of ['one', 'two', 'three']) f.edit(d.org, { action: 'rename', keys: [f.a], label });
    d.org.undo(d.org.current().revision);
    d.org.undo(d.org.current().revision);
    d.org.redo(d.org.current().revision);
    assert.deepEqual(labels(d.org), ['B', 'two']);
    assert.equal(d.steps(), 2);
    assert.deepEqual(d.labels(), { undo: 'Renamed one to two', redo: 'Renamed two to three' });
    assert.ok(d.org.current().undo && d.org.current().redo);
    assert.deepEqual(d.last().ids.includes(f.a), true);
    assert.deepEqual(d.last().divisions, ['music']);
    f.edit(d.org, { action: 'rename', keys: [f.a], label: 'four' });
    assert.ok(!d.org.current().redo);
});

test('save writes once and removes empty dividers only in changed types', () => {
    const f = fixture();
    f.edit(f.org, { action: 'create', keys: [], division: 'music', role: 'umbrella', label: 'M' });
    f.edit(f.org, { action: 'create', keys: [], division: 'video', role: 'umbrella', label: 'V' });
    const id = label => f.org.current().state.groups.find(g => g.label.value === label).id;
    for (const groupId of [id('M'), id('V')]) f.org.editSections({ action: 'create', groupId, label: 'Empty', expectedRevision: f.org.current().revision });
    const revision = f.org.current().revision, d = openDraft(f.org);
    f.edit(d.org, { action: 'rename', keys: [f.a], label: 'A2' });
    f.edit(d.org, { action: 'move', keys: [f.a], targetId: id('M') });
    f.edit(d.org, { action: 'rename', keys: [f.b], label: 'B2' });
    assert.deepEqual(d.save(), { changes: 3, removed: 1, removedGroups: 0, categories: [] });
    assert.equal(f.org.current().revision, revision + 1);
    assert.deepEqual(f.org.current().state.sections.map(s => s.groupId), [id('V')]);
    assert.ok(labels(f.org).includes('A2') && labels(f.org).includes('B2'));
    assert.equal(d.steps(), 0);
});

test('discard leaves the file unchanged', () => {
    const f = fixture(), before = f.bytes(), d = openDraft(f.org);
    f.edit(d.org, { action: 'rename', keys: [f.a], label: 'A2' });
    d.discard();
    assert.equal(f.bytes(), before);
    assert.equal(d.steps(), 0);
    assert.ok(labels(d.org).includes('A'));
});

test('save keeps a change made underneath, including edits that build on a group made in the draft', () => {
    const f = fixture(), d = openDraft(f.org);
    f.edit(d.org, { action: 'create', keys: [f.a], label: 'Franchise' });
    const made = d.org.current().state.groups.find(g => g.label.value === 'Franchise').id;
    f.edit(d.org, { action: 'move', keys: [f.b], targetId: made });
    f.edit(f.org, { action: 'create', keys: [f.keys[4]], label: 'Scanned' });
    const revision = f.org.current().revision;
    d.save();
    assert.equal(f.org.current().revision, revision + 1);
    assert.deepEqual(labels(f.org), ['A', 'B', 'Franchise', 'Scanned']);
    assert.equal(f.org.current().state.groups.filter(g => g.parent?.value === made).length, 2);
});

test('a draft that no longer fits fails to save and is kept', () => {
    const f = fixture(), d = openDraft(f.org);
    f.edit(d.org, { action: 'rename', keys: [f.a], label: 'A2' });
    f.edit(f.org, { action: 'ungroup', keys: [f.a] });
    const after = f.bytes();
    assert.throws(() => d.save(), /“A” was removed in another panel/);
    assert.equal(f.bytes(), after);
    assert.equal(d.steps(), 1);
    assert.ok(labels(d.org).includes('A2'));
});

test('a fork never changes the draft', () => {
    const f = fixture(), d = openDraft(f.org);
    f.edit(d.org, { action: 'rename', keys: [f.a], label: 'A2' });
    const state = structuredClone(d.org.current().state), fork = d.fork();
    assert.ok(labels(fork.org).includes('A2'));
    f.edit(fork.org, { action: 'rename', keys: [f.a], label: 'A3' });
    assert.ok(labels(fork.org).includes('A3'));
    assert.deepEqual(d.org.current().state, state);
    assert.equal(d.steps(), 1);
});

test('a tag edit saves at once and is not a draft step', () => {
    const f = fixture(), d = openDraft(f.org);
    f.edit(d.org, { action: 'tags', keys: [f.keys[0]], tags: { add: ['calm'] } });
    assert.deepEqual(f.tags.entry(f.keys[0]).own, ['Calm']);
    assert.equal(d.steps(), 0);
});

test('a draft without steps follows the real library', () => {
    const f = fixture(), d = openDraft(f.org), first = d.org.current().revision;
    f.edit(f.org, { action: 'rename', keys: [f.a], label: 'Fresh' });
    assert.ok(labels(d.org).includes('Fresh'));
    assert.ok(d.org.current().revision > first);
});

test('a scan through the draft shows draft groups and writes only the real library', () => {
    const f = fixture(), d = openDraft(f.org), settings = { get: () => null };
    f.edit(d.org, { action: 'rename', keys: [f.a], label: 'A2' });
    const scan = target => target.refresh(f.files, settings, x => ({ ...folders.asset(x, x.kind === 'audio' ? 'music' : 'video'), division: x.kind === 'audio' ? 'music' : 'video' }));
    assert.deepEqual(scan(d.org).groups.map(g => g.title).sort(), ['A2', 'B']);
    assert.deepEqual(labels(f.org), ['A', 'B']);
    assert.equal(d.steps(), 1);
});

test('a group of edits is one undo step', () => {
    const f = fixture(), d = openDraft(f.org);
    d.group(() => { f.edit(d.org, { action: 'rename', keys: [f.a], label: 'A2' }); f.edit(d.org, { action: 'rename', keys: [f.b], label: 'B2' }); }, { label: 'Renamed 2' });
    assert.equal(d.steps(), 1);
    assert.equal(d.labels().undo, 'Renamed 2');
    d.org.undo(d.org.current().revision);
    assert.deepEqual(labels(d.org), ['A', 'B']);
});

test('a folded group joins the step before it', () => {
    const f = fixture(), d = openDraft(f.org);
    f.edit(d.org, { action: 'rename', keys: [f.a], label: 'new' });
    d.group(() => f.edit(d.org, { action: 'rename', keys: [f.a], label: 'typed' }), { fold: true });
    assert.equal(d.steps(), 1);
    assert.equal(d.labels().undo, 'Renamed A to new');
    d.group(() => {}, { fold: true });
    assert.equal(d.steps(), 1);
    d.org.undo(d.org.current().revision);
    assert.deepEqual(labels(d.org), ['A', 'B']);
});

test('a failing group of edits changes nothing', () => {
    const f = fixture(), d = openDraft(f.org);
    f.edit(d.org, { action: 'rename', keys: [f.a], label: 'one' });
    f.edit(d.org, { action: 'rename', keys: [f.a], label: 'two' });
    d.org.undo(d.org.current().revision);
    const state = structuredClone(d.org.current().state), kept = d.labels();
    assert.throws(() => d.group(() => { f.edit(d.org, { action: 'rename', keys: [f.b], label: 'x' }); f.edit(d.org, { action: 'rename', keys: ['nope'], label: 'y' }); }));
    assert.deepEqual(d.org.current().state, state);
    assert.equal(d.steps(), 1);
    assert.deepEqual(d.labels(), kept);
});

test('This is… in the draft: one step, saved file untouched, undo restores the album', () => {
    const f = fixture(), before = f.bytes(), d = openDraft(f.org);
    const inA = () => d.org.current().state.placements.some(p => p.assetKey === f.keys[0] && p.groupId.value === f.a);
    assert.ok(inA());
    d.org.setDivision(f.keys[0], 'sfx');
    assert.equal(d.steps(), 1);
    assert.equal(f.bytes(), before);
    assert.ok(!inA());
    assert.equal(d.labels().undo, 'Marked 1 file as a sound effect');
    d.org.undo(d.org.current().revision);
    assert.ok(inA());
});

test('save reports net category changes; discard leaves the saved file', () => {
    const f = fixture();
    let d = openDraft(f.org);
    d.org.setDivision(f.keys[0], 'sfx');
    assert.deepEqual(d.save().categories, [{ key: f.keys[0], category: 'sfx' }]);
    d = openDraft(f.org);
    d.org.setDivision(f.keys[1], 'sfx');
    d.org.undo(d.org.current().revision);
    f.edit(d.org, { action: 'rename', keys: [f.b], label: 'B2' });
    assert.deepEqual(d.save().categories, []);
    d = openDraft(f.org);
    const before = f.bytes();
    d.org.setDivision(f.keys[2], 'sfx');
    d.discard();
    assert.equal(f.bytes(), before);
});

test('a cover change is named', () => {
    const f = fixture(), d = openDraft(f.org);
    const png = path.join(path.dirname(f.files[0].path), 'cover.png');
    fs.writeFileSync(png, 'x');
    d.org.cover(f.a, png, d.org.current().revision);
    assert.equal(d.labels().undo, 'Changed the cover of A');
});
