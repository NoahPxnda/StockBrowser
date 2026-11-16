const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./helpers');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { Tags } = require('../plugin/core/tags');
const createReview = require('../plugin/js/libraryreview');

// Two albums of two tracks plus one loose track, all real files in a disposable folder.
function host() {
    const dir = tempDir(), root = path.join(dir, 'Music');
    const file = (album, name) => {
        const full = path.join(root, album, name);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, name);
        return { path: full, top: root, root, name, rel: `${album}/${name}`, kind: 'audio' };
    };
    const a = [file('Coast', '01 Shore.mp3'), file('Coast', '02 Tide.mp3')];
    const b = [file('City', '01 Street.mp3'), file('City', '02 Night.mp3')];
    const loose = file('', 'Loose.mp3');
    const values = { localFolders: [root], folderTypes: { [root]: 'music' }, groupOverrides: {}, coverOverrides: {}, libraryDir: dir };
    const settings = { file: path.join(dir, 'settings.json'), get: key => values[key], update: patch => Object.assign(values, patch) };
    const groups = [a, b].map(files => ({ type: 'album', title: path.basename(path.dirname(files[0].path)), artist: 'Artist', kind: 'audio', dir: path.dirname(files[0].path), top: root, files }));
    const open = () => {
        const org = new LibraryOrganization({ file: path.join(dir, 'organization.json'), tags: new Tags(settings) });
        org.refresh([...a, ...b, loose], settings, groups, f => folders.asset(f, 'music'));
        return org;
    };
    return { dir, open, files: [...a, ...b, loose] };
}

test('review read returns host group IDs, card keys, files, tags and revision for one pool', () => {
    const f = host(), org = f.open();
    const view = org.review({ division: 'music' });
    assert.equal(view.division, 'music');
    assert.equal(view.revision, org.current().revision);
    assert.deepEqual(view.groups.map(g => g.name).sort(), ['City', 'Coast']);
    const coast = view.groups.find(g => g.name === 'Coast');
    assert.equal(coast.key, 'folders:audio:' + coast.id);
    assert.equal(coast.role, 'set');
    assert.deepEqual(coast.files.map(x => x.name.replace(/\.mp3$/, '')).sort(), ['01 Shore', '02 Tide']);
    assert.equal(view.ungrouped, 1);
    assert.throws(() => org.review({ division: 'nope' }), /Invalid review/);
    assert.deepEqual(org.review({ division: 'video' }).groups, []);
});

test('review corrections persist through reload and Undo after reload restores them', () => {
    const f = host(), org = f.open();
    const view = org.review({ division: 'music' });
    const coast = view.groups.find(g => g.name === 'Coast'), key = coast.files[0].key;
    org.edit({ action: 'tags', keys: [key], tags: { add: ['Calm'] }, expectedRevision: view.revision });
    const tagged = org.review({ division: 'music' });
    assert.deepEqual(tagged.groups.find(g => g.id === coast.id).files.find(x => x.key === key).tags, ['Calm']);
    assert.deepEqual(tagged.tags, [{ name: 'Calm', count: 1 }]);
    org.edit({ action: 'rename', keys: [coast.id], label: 'Seaside', expectedRevision: tagged.revision });
    const reopened = f.open().review({ division: 'music' });
    assert.ok(reopened.groups.some(g => g.id === coast.id && g.name === 'Seaside'));
    assert.equal(reopened.canUndo, true);
    const again = f.open();
    again.undo(reopened.revision);
    assert.equal(f.open().review({ division: 'music' }).groups.find(g => g.id === coast.id).name, 'Coast');
    for (const file of f.files) assert.equal(fs.readFileSync(file.path, 'utf8'), file.name);
});

// ---------- renderer: a minimal DOM stand-in, like the guide fixture ----------
class Element {
    constructor(tag, attrs = {}, children = []) { this.tag = tag; this.attrs = attrs; Object.assign(this, attrs); this.children = children.flat().filter(x => x != null && x !== false); this.textContent = attrs.text || ''; }
    replaceChildren(...children) { this.children = children.flat().filter(x => x != null && x !== false); }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    focus() { this.focused = true; }
    // Handlers start host calls without returning them, as in the DOM; wait until those settle.
    async emit(name, event = {}) { await this['on' + name]?.({ preventDefault() {}, stopPropagation() {}, target: this, currentTarget: this, ...event }); for (let i = 0; i < 5; i++) await new Promise(setImmediate); }
}
const walk = node => [node, ...(node.children || []).filter(c => c instanceof Element).flatMap(walk)];

function renderer(org, options = {}) {
    const calls = [];
    const h = (tag, attrs, ...children) => new Element(tag, attrs || {}, children);
    const call = (name, fn) => async (...args) => { calls.push([name, ...args]); return fn(...args); };
    const api = {
        organizationReview: call('review', o => org.review(o)),
        organizationUngrouped: call('ungrouped', o => org.ungrouped(o)),
        editGroups: call('edit', e => org.edit(e)),
        previewGroupEdit: call('preview', e => org.previewEdit(e)),
        undoOrganization: call('undo', r => org.undo(r)),
        ...options.api,
    };
    const ui = createReview({ h, api, confirm: options.confirm || (async () => true), prompt: options.prompt || (async () => null),
        covers: options.covers || (() => {}), exceptions: options.exceptions || null, modalOpen: () => false });
    const text = () => walk(ui.element).map(n => n.textContent).join(' ');
    const find = test => walk(ui.element).find(test);
    const button = label => find(n => n.tag === 'button' && (n.textContent === label || n.attrs['aria-label'] === label));
    return { ui, calls, text, find, button, all: () => walk(ui.element) };
}

test('review workspace renders host groups and a rename reloads from the host with Undo by keyboard', async () => {
    const f = host(), org = f.open(), r = renderer(org);
    await r.ui.open({ divisions: ['video', 'image', 'music', 'sfx'], division: 'music' });
    assert.match(r.text(), /Review your music/);
    assert.match(r.text(), /Coast/); assert.match(r.text(), /Loose/);
    const tabs = r.all().filter(n => n.attrs['data-review-tab']);
    assert.deepEqual(tabs.map(n => n.attrs['data-review-tab']), ['video', 'image', 'music', 'sfx']);
    assert.ok(r.find(n => n.attrs.role === 'separator'), 'visual and audio tab families are divided');
    assert.doesNotMatch(r.text(), /Undo/, 'no review Undo button');
    const coast = org.review({ division: 'music' }).groups.find(g => g.name === 'Coast');
    await r.button('Coast').emit('click');
    const input = r.find(n => n.tag === 'input' && n.attrs['data-rename'] === coast.id);
    input.value = 'Seaside';
    await input.emit('keydown', { key: 'Enter' });
    assert.equal(f.open().review({ division: 'music' }).groups.find(g => g.id === coast.id).name, 'Seaside');
    assert.match(r.text(), /Seaside/);
    await r.ui.keydown({ key: 'z', ctrlKey: true, target: { tagName: 'DIV' } });
    assert.equal(f.open().review({ division: 'music' }).groups.find(g => g.id === coast.id).name, 'Coast');
    assert.match(r.text(), /Coast/);
    await r.ui.keydown({ key: 'z', ctrlKey: true, target: { tagName: 'INPUT' } });
    assert.equal(r.calls.filter(c => c[0] === 'undo').length, 1, 'Undo is ignored while typing');
});

test('drag moves files and groups through host operations; merge and dissolve confirm first', async () => {
    const f = host(), org = f.open();
    const confirms = [];
    const r = renderer(org, { confirm: async text => { confirms.push(text); return true; } });
    await r.ui.open({ divisions: ['music'], division: 'music' });
    const view = org.review({ division: 'music' });
    const coast = view.groups.find(g => g.name === 'Coast'), city = view.groups.find(g => g.name === 'City');
    const loose = (await org.ungrouped({ division: 'music' })).items[0].key;
    await r.ui.drop({ file: loose }, coast.id);
    assert.ok(org.review({ division: 'music' }).groups.find(g => g.id === coast.id).files.some(x => x.key === loose));
    await r.ui.drop({ file: loose }, 'ungrouped');
    assert.equal(org.review({ division: 'music' }).ungrouped, 1);
    await r.ui.drop({ group: city.id }, coast.id);
    assert.match(confirms.at(-1), /not deleted/);
    const merged = org.review({ division: 'music' });
    assert.equal(merged.groups.length, 1);
    assert.equal(merged.groups[0].files.length, 4);
    await r.button('Ungroup ' + merged.groups[0].name).emit('click');
    assert.match(confirms.at(-1), /not deleted/);
    assert.equal(org.review({ division: 'music' }).groups.length, 0);
    assert.equal(org.review({ division: 'music' }).ungrouped, 5);
    for (const file of f.files) assert.ok(fs.existsSync(file.path));
});

test('selection: Ctrl-click toggles, Escape clears, Delete ungroups selected files; tags apply to the selection', async () => {
    const f = host(), org = f.open(), r = renderer(org);
    await r.ui.open({ divisions: ['music'], division: 'music' });
    const coast = org.review({ division: 'music' }).groups.find(g => g.name === 'Coast');
    const [one, two] = coast.files.map(x => x.key);
    const row = key => r.find(n => n.attrs['data-select'] === key);
    await row(one).emit('click', { ctrlKey: true });
    await row(two).emit('click', { ctrlKey: true });
    assert.match(r.text(), /2 selected/);
    await r.ui.keydown({ key: 'Escape', target: { tagName: 'DIV' } });
    assert.doesNotMatch(r.text(), /selected/);
    await row(one).emit('click', { ctrlKey: true });
    await row(two).emit('click', { ctrlKey: true });
    await r.ui.drop({ tag: 'Calm' }, one);
    const tagged = org.review({ division: 'music' }).groups.find(g => g.id === coast.id).files;
    assert.deepEqual(tagged.map(x => x.tags), [['Calm'], ['Calm']]);
    await r.ui.keydown({ key: 'Delete', target: { tagName: 'DIV' } });
    assert.equal(org.review({ division: 'music' }).ungrouped, 3);
    assert.doesNotMatch(r.text(), /selected/);
});

test('a stale revision keeps the state and offers Refresh instead of guessing success', async () => {
    const f = host(), org = f.open();
    let fail = true;
    const r = renderer(org, { api: { editGroups: async e => { if (fail) { fail = false; throw Error('Stale organization revision. Refresh and confirm again.'); } return org.edit(e); } } });
    await r.ui.open({ divisions: ['music'], division: 'music' });
    const coast = org.review({ division: 'music' }).groups.find(g => g.name === 'Coast');
    await r.button('Coast').emit('click');
    const input = r.find(n => n.tag === 'input' && n.attrs['data-rename'] === coast.id);
    input.value = 'Seaside';
    await input.emit('keydown', { key: 'Enter' });
    assert.match(r.text(), /Stale organization revision/);
    assert.ok(r.button('Refresh'));
    assert.equal(org.review({ division: 'music' }).groups.find(g => g.id === coast.id).name, 'Coast');
});

test('album menu edits approved fields and opens existing cover choices; Ask AI stays unavailable', async () => {
    const f = host(), org = f.open(), covered = [];
    const r = renderer(org, { prompt: async () => ({ album: 'Coast (Deluxe)', artist: 'Mira Vale', year: '2024', genre: 'Ambient' }), covers: item => covered.push(item) });
    await r.ui.open({ divisions: ['music'], division: 'music' });
    const coast = org.review({ division: 'music' }).groups.find(g => g.name === 'Coast');
    await r.ui.albumMenu(coast.id, 'metadata');
    const after = org.review({ division: 'music' }).groups.find(g => g.id === coast.id);
    assert.equal(after.name, 'Coast (Deluxe)'); assert.equal(after.artist, 'Mira Vale'); assert.equal(after.year, '2024');
    await r.ui.albumMenu(coast.id, 'cover');
    assert.equal(covered[0].key, coast.key); assert.equal(covered[0].title, 'Coast (Deluxe)');
    const ask = r.button('Ask AI about this media pool');
    assert.equal(ask.disabled, true);
    assert.match(r.text(), /not available yet/);
});

const { fixture: guide } = require('./library_setup_guide_fixture');
function fakeReviewer(log) {
    return h => { let opened = null;
        return { element: h('div', { text: 'REVIEW WORKSPACE' }), divisions: () => opened?.divisions || [],
            open: v => { opened = v; log.push(['open', v]); }, show: id => { log.push(['show', id]); opened.changed(id); } }; };
}

test('guide: completion precedes review; rail rows switch pool; guided Continue and Finish return correctly', async () => {
    const log = [];
    const f = guide({ reviewer: fakeReviewer(log) });
    await f.controller.enter(); await f.click('Guide me through it'); await f.consent();
    await f.click('Start guided setup'); await f.click('Organisation choices'); await f.consent(); await f.click('Prepare video');
    await f.event({ ...f.controller.getStatus(), revision: 2, state: 'review', reviewDivision: 'video', division: 'image', reviewAvailable: true });
    assert.match(f.text(), /Organisation complete/);
    assert.equal(log.length, 0, 'review never opens before completion is shown');
    await f.click('Review organisation');
    const opened = log.find(c => c[0] === 'open')[1];
    assert.deepEqual(opened.divisions, ['video']);
    assert.match(f.text(), /REVIEW WORKSPACE/);
    assert.equal(f.controller.reviewing(), true);
    assert.equal(opened.next().label, 'Continue with Images');
    await f.event({ ...f.controller.getStatus(), revision: 3 });
    assert.match(f.text(), /REVIEW WORKSPACE/, 'an unrelated host status keeps the review open');
    opened.next().run();
    assert.match(f.text(), /Where are your images/);
});

test('guide: automatic completion reviews all pools; cancellation reviews only settled pools; rail rows are keyboard buttons', async () => {
    const log = [];
    const f = guide({ reviewer: fakeReviewer(log) });
    await f.controller.enter(); await f.consent(); await f.controller.start();
    const status = f.controller.getStatus();
    await f.event({ ...status, revision: 2, state: 'completed', reviewAvailable: true });
    await f.click('Review organisation');
    assert.deepEqual(log.at(-1)[1].divisions, status.divisions);
    const row = f.descendants().find(n => n.attrs['aria-label'] === 'Review Images');
    assert.equal(row.attrs.role, 'button'); assert.equal(row.attrs.tabindex, '0');
    row.onkeydown({ key: 'Enter', preventDefault() {} });
    assert.deepEqual(log.at(-1), ['show', 'image']);
    assert.equal(f.descendants().find(n => n.attrs['aria-label'] === 'Review Images').attrs['aria-current'], 'true');
    await log.find(c => c[0] === 'open')[1].finish();
    assert.equal(f.calls.filter(c => c[0] === 'library').length, 1);

    const c = guide({ reviewer: fakeReviewer(log) });
    await c.controller.enter(); await c.consent(); await c.controller.start();
    await c.event({ ...c.controller.getStatus(), revision: 3, state: 'cancelled', reviewAvailable: true,
        stages: [{ id: 'organise', division: 'video', state: 'completed', processed: 5 }, { id: 'organise', division: 'image', state: 'cancelled', processed: 0 }] });
    await c.click('Review organisation');
    assert.deepEqual(log.at(-1)[1].divisions, ['video']);
});

test('a group or file target selects only live items and a stale target fails closed', async () => {
    const f = host(), org = f.open(), r = renderer(org);
    const coast = org.review({ division: 'music' }).groups.find(g => g.name === 'Coast');
    await r.ui.open({ divisions: ['music'], division: 'music', target: { division: 'music', groupId: coast.id } });
    assert.doesNotMatch(r.text(), /no longer in this media type/);
    assert.equal(r.calls.filter(c => ['edit', 'undo'].includes(c[0])).length, 0);
    await r.ui.open({ divisions: ['music'], division: 'music', target: { division: 'music', groupId: 'gone' } });
    assert.match(r.text(), /no longer in this media type/);
    await r.ui.open({ divisions: ['music'], division: 'music', target: { division: 'music', assetKeys: ['folders:missing'] } });
    assert.match(r.text(), /no longer in this media type/);
    assert.equal(r.calls.filter(c => ['edit', 'undo'].includes(c[0])).length, 0);
});
