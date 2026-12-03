const test = require('node:test');
const assert = require('node:assert/strict');
const { apply } = require('../plugin/core/editlocal');

const group = (id, title, count, extra = {}) => ({ key: `folders:video:${id}`, title, playlist: { count, unit: 'file' }, group: { id, role: 'set', album: title, ...extra.group }, ...extra.top });
const fixture = () => {
    const f = { key: 'folders:video:F', title: 'Show', playlist: { count: 2, unit: 'group', parts: { groups: 2, files: 5 } }, group: { id: 'F', role: 'umbrella' } };
    const a = group('A', 'Show · One', 3, { top: { show: 'Show', inlineOf: f.key, sectionId: 'S1' } });
    const b = group('B', 'Show · Two', 2, { top: { show: 'Show', inlineOf: f.key, sectionId: null } });
    const loose = group('L', 'Loose', 1);
    const tray = ['t1', 't2', 't3'].map(k => ({ key: `folders:video:${k}`, title: `File ${k}`, name: k }));
    return { items: [f, a, b, loose], inline: { [f.key]: { items: [a, b], sections: [{ id: 'S1', label: 'Seasons' }] } }, tray };
};
const snap = v => JSON.parse(JSON.stringify(v));
const run = (step, ctx) => { const v = fixture(), before = snap(v), r = apply(v, step, ctx); assert.deepEqual(v, before, 'input unchanged'); return { v, r }; };
const card = (view, id) => view.items.find(i => i.group?.id === id);

test('files from the tray go into a group', () => {
    const { r } = run({ edit: { action: 'move', keys: ['folders:video:t1', 'folders:video:t2'], targetId: 'L' } });
    assert.deepEqual(r.view.tray.map(f => f.name), ['t3']);
    assert.equal(card(r.view, 'L').playlist.count, 3);
});

test('a removed file returns to the tray in name order', () => {
    const v = fixture(); v.tray = v.tray.filter(f => f.name !== 't2');
    const item = { key: 'folders:video:t2', title: 'File t2', name: 't2' };
    const r = apply(v, { edit: { action: 'remove', keys: [item.key] } }, { files: { [item.key]: { item, home: 'B' } } });
    assert.deepEqual(r.view.tray.map(f => f.name), ['t1', 't2', 't3']);
    assert.equal(card(r.view, 'B').playlist.count, 1);
    assert.deepEqual(r.undo, v);
});

test('a loose group moves into a franchise divider and back out', () => {
    const { v, r } = run({ edit: { action: 'move', keys: ['L'], targetId: 'F', sectionId: 'S1' } });
    const moved = card(r.view, 'L');
    assert.equal(moved.inlineOf, 'folders:video:F');
    assert.equal(moved.sectionId, 'S1');
    assert.equal(r.view.items[3].group.id, 'L');
    assert.equal(r.view.inline['folders:video:F'].items.length, 3);
    assert.equal(card(r.view, 'F').playlist.count, 3);
    assert.deepEqual(card(r.view, 'F').playlist.parts, { groups: 3, files: 6 });
    assert.deepEqual(r.undo, v);
    const out = apply(r.view, { edit: { action: 'remove', keys: ['A'] } });
    assert.equal(card(out.view, 'A').inlineOf, undefined);
    assert.equal(out.view.inline['folders:video:F'].items.length, 2);
    assert.equal(card(out.view, 'F').playlist.count, 2);
});

test('rename sets the title and album', () => {
    const { r } = run({ edit: { action: 'rename', keys: ['A'], label: 'Uno' } });
    assert.equal(card(r.view, 'A').title, 'Show · Uno');
    assert.equal(r.view.inline['folders:video:F'].items[0].group.album, 'Uno');
});

test('hide and colour set the fields; show clears hidden', () => {
    const { r } = run({ edit: { action: 'details', keys: ['L'], hidden: true, color: 3 } });
    assert.deepEqual([card(r.view, 'L').group.hidden, card(r.view, 'L').group.color], [true, 3]);
    assert.equal(card(apply(r.view, { edit: { action: 'details', keys: ['L'], hidden: false } }).view, 'L').group.hidden, undefined);
});

test('a divider rename changes the franchise sections', () => {
    const { r } = run({ sections: { action: 'rename', groupId: 'F', sectionId: 'S1', label: 'Parts' } });
    assert.equal(r.view.inline['folders:video:F'].sections[0].label, 'Parts');
});

test('a new group takes the picked tray files and sits among the loose groups by name', () => {
    const make = (label, n) => group('NEW', label, n);
    const { r } = run({ edit: { action: 'create', keys: ['folders:video:t1', 'folders:video:t3'], label: 'Alpha' } }, { make });
    assert.deepEqual(r.view.tray.map(f => f.name), ['t2']);
    assert.deepEqual(r.view.items.map(i => i.title), ['Show', 'Show · One', 'Show · Two', 'Alpha', 'Loose']);
    assert.equal(card(r.view, 'NEW').playlist.count, 2);
    assert.equal(run({ edit: { action: 'create', keys: ['x'], label: 'A' } }, { make }).r, null);
    assert.equal(run({ edit: { action: 'create', keys: [], label: 'A', role: 'umbrella' } }, { make }).r, null);
});

test('steps it cannot show return null', () => {
    for (const step of [{ edit: { action: 'disc', keys: ['A', 'B'] } }, { edit: { action: 'reorder', keys: ['A'] } }, { edit: { action: 'move', keys: ['A'], targetId: 'nope' } }, { edit: { action: 'move', keys: ['folders:video:unknown'], targetId: 'L' } }])
        assert.equal(run(step).r, null);
});
