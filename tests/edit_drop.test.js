const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { resolveDrop, zoneOf, noDropWhy, idleText } = require('../plugin/core/editdrop');
const { edgeSpeed } = require('../plugin/core/edgescroll');

const group = (id, name, extra = {}) => ({ id, name, division: 'music', role: 'set', parentId: null, sectionId: null, ...extra });
const ctx = (division = 'music') => {
    const groups = [
        group('f1', 'Zelda', { role: 'umbrella' }),
        group('f2', 'Mario', { role: 'umbrella' }),
        group('a1', 'Ocarina', { parentId: 'f1', sectionId: 'd1' }),
        group('a2', 'Majora', { parentId: 'f1', sectionId: 'd1' }),
        group('a3', 'Twilight', { parentId: 'f1' }),
        group('l1', 'Alpha'),
        group('l2', 'Beta'),
    ].map(g => ({ ...g, division }));
    return {
        division, groups,
        sections: [{ id: 'd1', groupId: 'f1', name: 'Early' }, { id: 'd3', groupId: 'f1', name: 'Late' }, { id: 'd2', groupId: 'f2', name: 'Kart' }],
        counts: new Map([['a1', 3], ['a2', 2], ['a3', 1], ['l1', 4], ['l2', 5]]),
        members: id => (id === 'l1' ? ['t1', 't2', 't3', 't4'] : []),
    };
};
const drag = (k, ids, fromTray = false) => ({ k, ids, fromTray });
const on = (type, extra = {}) => ({ type, zone: 'on', ...extra });
const labels = r => r.menu.map(m => m.label);

test('1 an album on an album offers combine plus a franchise or a place next to it', () => {
    const loose = resolveDrop(ctx(), drag('g', ['l1']), on('group', { g: 'l2' }));
    assert.deepEqual(labels(loose), ['Combine into one album…', 'Put both in a new franchise']);
    const two = resolveDrop(ctx(), drag('g', ['l1', 'a3']), on('tree-g', { g: 'l2' }));
    assert.deepEqual(labels(two), ['Combine into one album…', 'Put all 3 in a new franchise']);
    const inside = resolveDrop(ctx(), drag('g', ['l1']), on('group', { g: 'a1' }));
    assert.deepEqual(labels(inside), ['Combine into one album…', 'Put next to it']);
    for (const target of ['l2']) for (const zone of ['before', 'after']) {
        const r = resolveDrop(ctx(), drag('g', ['l1']), { type: 'group', zone, g: target });
        assert.doesNotMatch(r.cap, /next to/);
    }
    for (const entry of [...loose.menu, ...inside.menu]) {
        assert.ok(entry.steps.length, entry.label);
        assert.equal(typeof entry.sub, 'string');
    }
    assert.deepEqual(loose.menu[0].act, { id: 'combine', ids: ['l2', 'l1'] });
    assert.deepEqual(loose.menu[1].act, { id: 'newFranchise', ids: ['l2', 'l1'] });
});

test('2 a pack or a gallery on its own kind combines straight away', () => {
    for (const [division, word] of [['sfx', 'pack'], ['image', 'gallery']]) {
        const r = resolveDrop(ctx(division), drag('g', ['l1']), on('group', { g: 'l2' }));
        assert.equal(r.cap, `Combine into one ${word}…`);
        assert.deepEqual(r.act, { id: 'combine', ids: ['l2', 'l1'] });
    }
});

test('3 the outer quarter of a franchise album moves next to it; a loose album is one zone', () => {
    const rect = { left: 0, top: 0, width: 100, height: 100 };
    assert.equal(zoneOf('group', 'g', rect, 5, 50, {}), 'before');
    assert.equal(zoneOf('group', 'g', rect, 95, 50, {}), 'after');
    assert.equal(zoneOf('group', 'g', rect, 50, 50, {}), 'on');
    assert.equal(zoneOf('group', 'g', rect, 5, 50, { loose: true }), 'on');
    assert.equal(zoneOf('group', 'g', rect, 95, 50, { loose: true }), 'on');
    assert.equal(zoneOf('item', 'i', rect, 50, 10, { audio: true }), 'before');
    assert.equal(zoneOf('item', 'i', rect, 90, 10, {}), 'after');
    const head = { top: 0, height: 40 };
    assert.equal(zoneOf('fr', 'f', { left: 0, top: 0, width: 100, height: 400 }, 50, 20, { head }), 'on');
    assert.equal(zoneOf('fr', 'f', { left: 0, top: 0, width: 100, height: 400 }, 50, 3, { head }), 'before');
    assert.equal(zoneOf('fr', 'f', { left: 0, top: 0, width: 100, height: 400 }, 50, 300, { head }), 'after');
    const r = resolveDrop(ctx(), drag('g', ['l1']), { type: 'group', zone: 'before', g: 'a2' });
    assert.equal(r.cap, 'Move next to “Majora”');
    assert.deepEqual(r.steps, [{ edit: { action: 'move', keys: ['l1'], targetId: 'f1', sectionId: 'd1', order: ['a1', 'l1', 'a2', 'a3'] } }]);
    const after = resolveDrop(ctx(), drag('g', ['a1']), { type: 'group', zone: 'after', g: 'a2' });
    assert.deepEqual(after.steps[0].edit.order, ['a2', 'a1', 'a3']);
});

test('4 an album cannot go inside an album', () => {
    for (const target of [on('drawer', { g: 'l2' }), on('item', { g: 'l2', i: 't1' })]) {
        const r = resolveDrop(ctx(), drag('g', ['l1']), target);
        assert.equal(r.ok, false);
        assert.equal(r.why, 'An album can\'t go inside an album');
    }
    assert.equal(resolveDrop(ctx(), drag('g', ['l1', 'a1']), on('drawer', { g: 'l2' })).why, '2 albums can\'t go inside an album');
});

test('5 the tray ungroups albums and refuses its own files', () => {
    const r = resolveDrop(ctx(), drag('g', ['l1', 'l2']), on('tray'));
    assert.equal(r.cap, 'Ungroup · 9 tracks back to Ungrouped');
    assert.deepEqual(r.steps, [{ edit: { action: 'ungroup', keys: ['l1'] } }, { edit: { action: 'ungroup', keys: ['l2'] } }]);
    assert.equal(resolveDrop(ctx(), drag('i', ['u1'], true), on('tray')).why, 'Already in Ungrouped');
    const back = resolveDrop(ctx(), drag('i', ['t1']), on('tray'));
    assert.equal(back.cap, 'Back to Ungrouped · 1 track');
    assert.deepEqual(back.steps, [{ edit: { action: 'remove', keys: ['t1'] } }]);
});

test('6 a place the albums are already in is refused', () => {
    assert.equal(resolveDrop(ctx(), drag('g', ['a1']), on('sec', { f: 'f1', v: 'd1' })).why, 'Already in “Zelda › Early”');
    assert.equal(resolveDrop(ctx(), drag('g', ['a3']), on('frloose', { f: 'f1' })).why, 'Already in “Zelda”');
    assert.equal(resolveDrop(ctx(), drag('g', ['l1']), on('loose')).why, 'Already in Albums');
    assert.equal(resolveDrop(ctx(), drag('g', ['l1']), on('group', { g: 'l1' })).idle, true);
    const out = resolveDrop(ctx(), drag('g', ['a1']), on('loose'));
    assert.equal(out.cap, 'Move to Albums');
    assert.deepEqual(out.steps, [{ edit: { action: 'move', keys: ['a1'], targetId: null } }]);
    assert.equal(resolveDrop(ctx(), drag('g', ['a1']), on('group', { g: 'l1' })).menu.length, 2);
    // A franchise group on a loose group's quarter or the tree's loose heading leaves the franchise.
    assert.equal(resolveDrop(ctx(), drag('g', ['a1']), on('tree-loose')).cap, 'Move to Albums');
    const into = resolveDrop(ctx(), drag('g', ['l1']), on('tree-sec', { f: 'f2', v: 'd2' }));
    assert.equal(into.cap, 'Move into Mario › Kart');
    assert.deepEqual(into.steps, [{ edit: { action: 'move', keys: ['l1'], targetId: 'f2', sectionId: 'd2' } }]);
});

test('7 files go into a group, between its files, or make a new group in a place', () => {
    const add = resolveDrop(ctx(), drag('i', ['u1', 'u2'], true), on('group', { g: 'l1' }));
    assert.equal(add.cap, 'Add 2 tracks to “Alpha”');
    assert.deepEqual(add.steps, [{ edit: { action: 'move', keys: ['u1', 'u2'], targetId: 'l1' } }]);
    assert.deepEqual(add.after, { select: 'l1' });
    assert.equal(resolveDrop(ctx(), drag('i', ['t1']), on('group', { g: 'l1' })).why, 'Already in “Alpha”');
    assert.equal(resolveDrop(ctx(), drag('i', ['t1']), on('drawer', { g: 'l1' })).why, 'Drop between two tracks to reorder');
    const move = resolveDrop(ctx(), drag('i', ['t4']), { type: 'item', zone: 'before', g: 'l1', i: 't2' });
    assert.equal(move.cap, 'Move here');
    assert.deepEqual(move.steps[0].edit.members, ['t1', 't4', 't2', 't3']);
    const insert = resolveDrop(ctx(), drag('i', ['u1'], true), { type: 'item', zone: 'after', g: 'l1', i: 't4' });
    assert.equal(insert.cap, 'Add 1 track to “Alpha” here');
    assert.deepEqual(insert.steps[0].edit.members, ['t1', 't2', 't3', 't4', 'u1']);
    const made = resolveDrop(ctx(), drag('i', ['u1'], true), on('sec', { f: 'f2', v: 'd2' }));
    assert.equal(made.cap, 'New album in Mario › Kart · 1 track');
    assert.deepEqual(made.act, { id: 'newGroup', ids: ['u1'], place: { fid: 'f2', sid: 'd2' } });
    assert.equal(resolveDrop(ctx(), drag('i', ['u1'], true), on('loose')).cap, 'New album · 1 track');
});

test('8 a franchise on a franchise head asks; above or below moves it', () => {
    const r = resolveDrop(ctx(), drag('f', ['f1']), on('fr', { f: 'f2' }));
    assert.equal(r.cap, 'Into “Mario”: choose…');
    assert.deepEqual(labels(r), ['Add as a divider in “Mario”', 'Merge into “Mario”']);
    assert.deepEqual(r.menu[0].steps, [{ edit: { action: 'nest', keys: ['f1'], targetId: 'f2' } }]);
    assert.deepEqual(r.menu[1].steps, [{ edit: { action: 'merge', keys: ['f1'], targetId: 'f2' } }]);
    assert.equal(r.menu[0].sub, 'Its 2 dividers go; its 3 albums go under one divider');
    const above = resolveDrop(ctx(), drag('f', ['f2']), { type: 'fr', zone: 'before', f: 'f1' });
    assert.equal(above.cap, 'Move above “Zelda”');
    assert.deepEqual(above.steps, [{ edit: { action: 'reorder', division: 'music', parentId: null, order: ['f2', 'f1'] } }]);
    assert.equal(resolveDrop(ctx(), drag('f', ['f1']), { type: 'tree-fr', zone: 'after', f: 'f2' }).cap, 'Move below “Mario”');
});

test('9 a divider moves beside a divider, to a franchise, or becomes one', () => {
    const beside = resolveDrop(ctx(), drag('v', ['f1|d3']), { type: 'sec', zone: 'before', f: 'f1', v: 'd1' });
    assert.equal(beside.cap, 'Move before “Early”');
    assert.deepEqual(beside.steps, [{ sections: { action: 'reorderSections', groupId: 'f1', order: ['d3', 'd1'] } }]);
    const across = resolveDrop(ctx(), drag('v', ['f1|d1']), { type: 'tree-sec', zone: 'before', f: 'f2', v: 'd2' });
    assert.deepEqual(across.steps, [{ sections: { action: 'moveSection', groupId: 'f1', sectionId: 'd1', destinationId: 'f2', before: 'd2' } }]);
    const end = resolveDrop(ctx(), drag('v', ['f1|d1']), on('fr', { f: 'f2' }));
    assert.equal(end.cap, 'Move to the end of “Mario”');
    assert.deepEqual(end.steps, [{ sections: { action: 'moveSection', groupId: 'f1', sectionId: 'd1', destinationId: 'f2', before: null } }]);
    const own = resolveDrop(ctx(), drag('v', ['f1|d1']), on('tree-fr', { f: 'f1' }));
    assert.deepEqual(own.steps, [{ sections: { action: 'reorderSections', groupId: 'f1', order: ['d3', 'd1'] } }]);
    const loose = resolveDrop(ctx(), drag('v', ['f1|d1']), on('loose'));
    assert.equal(loose.cap, 'Make “Early” its own franchise');
    assert.deepEqual(loose.act, { id: 'toFranchise', ids: ['f1|d1'] });
});

test('10 no Sound caption, reason or label says collection', () => {
    const said = [];
    const say = r => { if (r) said.push(r.cap, r.why, r.label, ...(r.menu || []).flatMap(m => [m.label, m.sub])); };
    for (const k of ['g', 'i']) {
        const ids = k === 'g' ? ['l1'] : ['u1'];
        for (const target of [on('group', { g: 'l2' }), on('drawer', { g: 'l2' }), on('tray'), on('loose')]) say(resolveDrop(ctx('sfx'), drag(k, ids), target));
        said.push(noDropWhy(k, 'sfx', false), idleText(k, 'sfx'));
    }
    assert.doesNotMatch(said.filter(Boolean).join('\n'), /collection/i);
    assert.equal(noDropWhy('g', 'sfx'), 'Packs can\'t go inside a pack');
    assert.equal(idleText('i', 'image'), 'Drop on a gallery or a place');
});

test('11 auto-scroll waits, ramps up and stops outside the box', () => {
    const rect = { left: 0, right: 100, top: 100, bottom: 400 };
    assert.equal(edgeSpeed(rect, 50, 110, 200), 0);
    assert.equal(edgeSpeed(rect, 50, 100, 900), -24);
    assert.equal(edgeSpeed(rect, 50, 400, 900), 24);
    assert.equal(edgeSpeed(rect, 50, 250, 900), 0);
    assert.equal(edgeSpeed(rect, 150, 400, 900), 0);
});

test('every resolved step applies to a real library', () => {
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const { tempDir } = require('./helpers');
    const home = tempDir(), org = new LibraryOrganization({ file: path.join(home, 'organization.json') });
    const keys = ['t1', 't2', 'u1'].map(n => `folders:file:${n}`);
    org.store.reconcile({ soundKeys: new Set(), inventory: keys.map(key => ({ key, kind: 'audio', division: 'music', title: key, path: path.join(home, `${key.slice(-2)}.mp3`) })), groups: [], groupOverrides: {}, coverOverrides: {} });
    const rev = () => org.current().revision;
    const state = () => org.current().state;
    const add = (label, role, extra = {}) => { const before = new Set(state().groups.map(g => g.id)); org.edit({ action: 'create', keys: [], division: 'music', role, label, expectedRevision: rev(), ...extra }); return state().groups.find(g => !before.has(g.id)).id; };
    const f1 = add('Zelda', 'umbrella'), f2 = add('Mario', 'umbrella');
    org.editSections({ action: 'create', groupId: f1, label: 'Early', expectedRevision: rev() });
    org.editSections({ action: 'create', groupId: f2, label: 'Kart', expectedRevision: rev() });
    const sec = name => state().sections.find(s => s.label.value === name).id;
    const a1 = add('Ocarina', 'set', { parentId: f1 }), l1 = add('Alpha', 'set');
    const live = () => ({
        division: 'music',
        groups: state().groups.map(g => ({ id: g.id, name: g.label.value, division: g.division, role: g.role, parentId: g.parent?.value || null, sectionId: g.section?.value || null })),
        sections: state().sections.map(s => ({ id: s.id, groupId: s.groupId, name: s.label.value })),
        counts: new Map(),
        members: id => state().placements.filter(p => p.groupId.value === id).sort((a, b) => (a.order?.value ?? 1e9) - (b.order?.value ?? 1e9)).map(p => p.assetKey),
    });
    const run = (d, target) => {
        const r = resolveDrop(live(), d, target);
        assert.ok(r.ok, r.why);
        for (const step of r.steps) {
            if (step.sections) org.editSections({ ...step.sections, expectedRevision: rev() });
            else org.edit({ ...step.edit, expectedRevision: rev() });
        }
    };
    run(drag('i', [keys[0], keys[1]], true), on('group', { g: l1 }));
    run(drag('i', [keys[2]], true), { type: 'item', zone: 'before', g: l1, i: keys[1] });
    assert.deepEqual(live().members(l1), [keys[0], keys[2], keys[1]]);
    run(drag('g', [l1]), { type: 'group', zone: 'before', g: a1 });
    assert.equal(state().groups.find(g => g.id === l1).parent.value, f1);
    run(drag('g', [l1]), on('sec', { f: f1, v: sec('Early') }));
    run(drag('g', [l1]), on('loose'));
    run(drag('f', [f2]), { type: 'fr', zone: 'before', f: f1 });
    run(drag('v', [`${f1}|${sec('Early')}`]), on('fr', { f: f2 }));
    assert.equal(state().sections.find(s => s.label.value === 'Early').groupId, f2);
    run(drag('i', [keys[0]]), on('tray'));
    run(drag('g', [l1]), on('tray'));
    assert.ok(!state().groups.some(g => g.id === l1));
});
