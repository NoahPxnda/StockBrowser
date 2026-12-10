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
const A = require('../plugin/core/editactions');
const source = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
const dialogs = fs.readFileSync(require.resolve('../plugin/js/editdialogs.js'), 'utf8');
const group = (org, id) => org.current().state.groups.find(g => g.id === id);
const sections = (org, id) => org.current().state.sections.filter(s => s.groupId === id);
// A franchise holding both albums.
function franchise() {
    const f = fixture();
    f.edit(f.org, { action: 'create', keys: [f.a, f.b], role: 'umbrella', label: 'Franchise' });
    f.f = f.org.current().state.groups.find(g => g.label.value === 'Franchise').id;
    return f;
}

test('the colour None stays None on a franchise', () => {
    const f = franchise();
    f.edit(f.org, { action: 'details', keys: [f.f], color: 3 });
    f.edit(f.org, { action: 'details', keys: [f.f], color: 0 });
    assert.equal(group(f.org, f.f).color.value, 0);
});

test('names stop at one limit; stripped characters are removed, long names are refused', () => {
    const f = fixture();
    assert.throws(() => f.edit(f.org, { action: 'rename', keys: [f.a], label: 'x'.repeat(81) }), /up to 80/);
    f.edit(f.org, { action: 'rename', keys: [f.a], label: ' "Hi" *there* ' });
    assert.equal(group(f.org, f.a).label.value, 'Hi there');
    assert.throws(() => f.edit(f.org, { action: 'details', keys: [f.f || f.a], tag: 'toolongtag' }), /not valid|tag|characters/i);
});

test('Franchise details saves the name, tag, colour and a reorder inside a divider as one draft step', () => {
    const f = franchise();
    f.org.editSections({ action: 'create', groupId: f.f, label: 'Games', expectedRevision: f.org.current().revision });
    const sec = sections(f.org, f.f)[0].id;
    f.org.editSections({ action: 'assign', groupId: f.f, sectionId: '', destinationId: sec, keys: [f.a, f.b], expectedRevision: f.org.current().revision });
    const d = openDraft(f.org);
    d.group(() => d.org.edit({ action: 'details', keys: [f.f], label: 'Renamed', color: 2, layout: [{ sectionId: sec, ids: [f.b, f.a] }], expectedRevision: d.org.current().revision }), { label: 'Saved the details' });
    assert.equal(d.steps(), 1);
    const g = group(d.org, f.f), order = id => group(d.org, id).order.value;
    assert.equal(g.label.value, 'Renamed');
    assert.equal(g.color.value, 2);
    assert.ok(order(f.b) < order(f.a));
});

test('making an empty divider a franchise is refused', () => {
    const f = franchise();
    f.org.editSections({ action: 'create', groupId: f.f, label: 'Empty', expectedRevision: f.org.current().revision });
    const sec = sections(f.org, f.f)[0].id;
    assert.throws(() => f.org.editSections({ action: 'toFranchise', groupId: f.f, sectionId: sec, expectedRevision: f.org.current().revision }), /empty/);
});

test('the built-in block moves like any divider and then is a real one', () => {
    const f = franchise();
    f.org.editSections({ action: 'create', groupId: f.f, label: 'Games', expectedRevision: f.org.current().revision });
    const real = sections(f.org, f.f)[0].id;
    f.org.editSections({ action: 'assign', groupId: f.f, sectionId: '', destinationId: real, keys: [f.a], expectedRevision: f.org.current().revision });
    f.org.editSections({ action: 'reorderSections', groupId: f.f, order: ['', real], expectedRevision: f.org.current().revision });
    const list = sections(f.org, f.f).sort((x, y) => x.order.value - y.order.value);
    assert.equal(list.length, 2);
    assert.notEqual(list[0].id, real);
    assert.throws(() => f.org.editSections({ action: 'remove', groupId: f.f, sectionId: '', expectedRevision: f.org.current().revision }), /Rename or move/);
});

test('Combine without writing dividers never gives a file another Group\'s divider', () => {
    const groups = [{ name: 'A', items: [{ key: 'a1', divider: 'Disc 1' }, { key: 'a2' }] }, { name: 'B', items: [{ key: 'b1' }, { key: 'b2' }] }];
    assert.deepEqual(A.combinePlan(groups, false).names, { a1: 'Disc 1', b1: 'B' });
});

test('Done names a row removed in another panel and can drop just that change', () => {
    const f = fixture(), d = openDraft(f.org);
    f.edit(d.org, { action: 'rename', keys: [f.a], label: 'A2' });
    f.edit(d.org, { action: 'rename', keys: [f.b], label: 'B2' });
    f.edit(f.org, { action: 'ungroup', keys: [f.a] });
    assert.throws(() => d.save(), /“A”.*removed in another panel/);
    assert.equal(d.dirty(), true);
    const saved = d.save({ dropGone: true });
    assert.equal(saved.changes, 2);
    assert.ok(labels(f.org).includes('B2'));
    assert.ok(!labels(f.org).includes('A2'));
});

test('the panel queues Undo, Redo and edits and refuses them during an Explorer drop', () => {
    for (const name of ['editStepsNow', 'undoNow', 'redoNow', 'applyNow']) {
        const body = source.slice(source.indexOf(`async function ${name}(`));
        assert.match(body.slice(0, 300), /guardDrop\(\)/, name);
    }
    // A local step is shown only while no drop runs (tryLocal checks dropBusy); every other way in goes through the queue.
    assert.match(source, /if \(!editMode \|\| listView \|\| editBusy \|\| slowEdits \|\| dropBusy/);
    assert.match(source, /if \(!local\) return serial\(\(\) => editStepsNow\(/);
    for (const [name, run] of [['undoGroupEdit', 'undoNow'], ['redoGroupEdit', 'redoNow']]) assert.ok(new RegExp(`function ${name}\\([^)]*\\) \\{[^}]*serial\\(${run}\\)`).test(source), name);
    assert.ok(/function applyGroupEdit\([^)]*\) \{ return serial\(/.test(source), 'applyGroupEdit');
    assert.match(source, /Wait until the files are added/);
});

test('Done offers Drop that change or Keep editing for a removed row', () => {
    assert.match(source, /openConflictDialog\(/);
    assert.match(source, /draftSave\(\{ dropGone: true \}\)/);
    assert.match(dialogs, /okLabel: 'Drop that change'/);
    assert.match(dialogs, /cancelLabel: 'Keep editing'/);
});

test('Done saves without empty Groups and an empty Franchise, and names them first', () => {
    const f = fixture(), d = openDraft(f.org);
    for (const [role, label] of [['set', 'Empty'], ['umbrella', 'Bare']]) f.edit(d.org, { action: 'create', division: 'music', role, label });
    assert.deepEqual(d.empties().sort(), ['Bare', 'Empty']);
    assert.equal(d.save().removedGroups, 2);
    assert.deepEqual(labels(f.org), ['A', 'B']);
});

test('an empty Group is listed in Edit library only, not in the Library', () => {
    const f = fixture();
    f.edit(f.org, { action: 'create', division: 'music', role: 'set', label: 'Empty' });
    const listed = org => org.groupItems([], { division: 'music' }).map(a => a.title);
    assert.ok(!listed(f.org).includes('Empty'));
    assert.ok(listed(openDraft(f.org).org).includes('Empty'));
});
