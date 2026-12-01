const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../plugin/core/editactions');
const { DIVISIONS } = require('../plugin/core/organization');

const list = c => A.menuRows(c).filter(r => !r.sep && !r.swatches).map(r => [r.label, r.key || ''].join('|').replace(/\|$/, ''));

test('group menu names the result in the type\'s words', () => {
    assert.deepEqual(list({ kind: 'g', division: 'video', count: 1, inFranchise: true, items: 3 }),
        ['Open|Enter', 'Rename|F2', 'Details…|I', 'Change cover…', 'Put in a new franchise|G', 'Move to…', 'Move to top|P', 'Hide while browsing|H', 'Ungroup|Del']);
    assert.deepEqual(list({ kind: 'g', division: 'video', count: 3, items: 9 }),
        ['Combine 3 into one series…|M', 'Put in a new franchise|G', 'Move to…', 'Hide while browsing|H', 'Ungroup 3|Del']);
    assert.deepEqual(list({ kind: 'g', division: 'sfx', count: 2, hidden: true, items: 1 }),
        ['Combine 2 into one pack…|M', 'Show while browsing|H', 'Ungroup 2|Del']);
    assert.equal(A.menuRows({ kind: 'g', division: 'sfx', count: 1, items: 1 }).at(-1).sub, '1 sound back to Ungrouped');
});

test('a loose group has no Move to top; franchises and their groups do', () => {
    const has = c => A.menuRows(c).some(r => r.id === 'top');
    for (const division of A.NAME_ORDERED) {
        assert.equal(has({ kind: 'g', division, count: 1 }), false, division);
        assert.equal(has({ kind: 'g', division, count: 1, inFranchise: true }), true, division);
        assert.equal(has({ kind: 'f', division, count: 1 }), true, division);
    }
});

test('franchise, divider, file and background menus', () => {
    assert.deepEqual(list({ kind: 'f', division: 'music', count: 1, shut: true, tag: 'Anime', groups: 1 }),
        ['Rename|F2', 'Details…|I', 'Tag: Anime…', 'Add divider|D', 'Expand|Enter', 'Move to top|P', 'Hide while browsing|H', 'Dissolve|Del']);
    assert.equal(A.menuRows({ kind: 'f', division: 'music', count: 1, groups: 1 }).at(-1).sub, '1 album go to Albums');
    assert.ok(list({ kind: 'f', division: 'video', count: 2, first: 'JoJo' }).includes('Merge into “JoJo”'));
    const v = A.menuRows({ kind: 'v', division: 'video', count: 1, atStart: true, franchise: 'JoJo' });
    assert.deepEqual(v.filter(r => !r.sep).map(r => r.label), ['Rename', 'Add divider after', 'Move left', 'Move right', 'Make it a franchise', 'Remove divider']);
    assert.equal(v[2].disabled, true);
    assert.equal(v[3].disabled, false);
    assert.equal(v.at(-1).sub, 'Its seasons stay in “JoJo”');
    assert.deepEqual(list({ kind: 'i', division: 'music', count: 1, inGroup: true, panel: true }),
        ['Quick preview|Space', 'Rename|F2', 'Details…|I', 'This is…', 'Open in Explorer', 'New album from this track|N', 'Add to…', 'Start a divider here|D', 'Back to Ungrouped|Del']);
    assert.deepEqual(list({ kind: 'i', division: 'video', count: 1, inGroup: true }),
        ['Quick preview|Space', 'Rename|F2', 'Details…|I', 'New series from this video|N', 'Add to…', 'Start a divider here|D', 'Use as cover', 'Back to Ungrouped|Del']);
    assert.deepEqual(list({ kind: 'i', division: 'image', count: 3 }), ['New gallery from 3 images|N', 'Add to…']);
    assert.deepEqual(list({ kind: 'bg', division: 'video', hasGroups: true, hasFranchises: true, anyOpen: true }),
        ['New franchise', 'Select all seasons and series|Ctrl+A', 'Collapse all franchises']);
    assert.deepEqual(list({ kind: 'bg', division: 'sfx', hasGroups: false }), ['Select all packs|Ctrl+A']);
});

test('no menu says collection, or a bare Group or Merge', () => {
    for (const division of A.NAME_ORDERED) for (const kind of ['g', 'f', 'v', 'i', 'idiv', 'bg']) for (const count of [1, 2]) {
        for (const r of A.menuRows({ kind, division, count, inGroup: true, inFranchise: true, panel: true, hasGroups: true, hasFranchises: true, first: 'X', franchise: 'X' })) {
            const text = `${r.label || ''} ${r.sub || ''}`;
            assert.doesNotMatch(text, /collection/i);
            assert.doesNotMatch(r.label || '', /^(Group|Merge)$/);
        }
    }
});

test('Move to… disables the current place, filters on name and path, and caps the list', () => {
    const franchises = [{ id: 'f1', name: 'JoJo', dividers: [{ id: 's1', name: 'Part 4' }] }, { id: 'f2', name: 'Other', dividers: [] }];
    const rows = A.pickerRows({ mode: 'groups', division: 'video', franchises, at: 'f1|' });
    assert.deepEqual(rows.map(r => [r.label, r.path, !!r.disabled]), [['Series', 'Not in a franchise', false], ['JoJo', 'Already here', true], ['Part 4', 'JoJo', false], ['Other', 'Franchise', false]]);
    assert.deepEqual(A.pickerRows({ mode: 'groups', division: 'video', franchises, at: null }, 'jojo').map(r => r.label), ['JoJo', 'Part 4']);
    const groups = Array.from({ length: 205 }, (_, i) => ({ id: 'g' + i, name: 'A' + i }));
    const files = A.pickerRows({ mode: 'items', division: 'music', groups: [...groups, { id: 'x', name: 'Here', holds: true }] });
    assert.equal(files.length, 201);
    assert.equal(files[0].label, 'Ungrouped');
    assert.equal(files.at(-1).label, 'and 6 more · type to narrow');
    assert.equal(A.pickerRows({ mode: 'items', division: 'music', groups: [], fromTray: true }).length, 0);
});

test('nudge steps one or a row, and refuses at the edges', () => {
    const order = ['a', 'b', 'c', 'd', 'e'];
    assert.deepEqual(A.nudge(order, ['b'], -1), ['b', 'a', 'c', 'd', 'e']);
    assert.deepEqual(A.nudge(order, ['a', 'b'], 1), ['c', 'a', 'b', 'd', 'e']);
    assert.deepEqual(A.nudge(order, ['b'], 3), ['a', 'c', 'd', 'e', 'b']);
    assert.equal(A.nudge(order, ['a', 'c'], -1), null);
    assert.equal(A.nudge(order, ['b'], -3), null);
    assert.equal(A.nudge(order, ['e'], 3), null);
    assert.deepEqual([A.edgeText(-1), A.edgeText(1), A.edgeText(-1, true), A.edgeText(1, true)],
        ['Already first here', 'Already last here', 'Already in the top row', 'Already in the bottom row']);
});

test('after a removal the neighbour is selected', () => {
    assert.equal(A.afterRemoval(['a', 'b', 'c'], ['b']), 'c');
    assert.equal(A.afterRemoval(['a', 'b', 'c'], ['c']), 'b');
    assert.equal(A.afterRemoval(['a', 'b', 'c'], ['a', 'c']), 'b');
    assert.equal(A.afterRemoval(['a'], ['a']), null);
});

test('every division is ordered by name', () => {
    assert.deepEqual([...A.NAME_ORDERED].sort(), [...DIVISIONS].sort());
});

test('combinePlan keeps the dragged order and names a divider after each group', () => {
    const groups = [
        { name: 'Part 2', items: [{ key: 'c' }, { key: 'd', divider: 'Bonus' }] },
        { name: 'Empty', items: [] },
        { name: 'Part 1', items: [{ key: 'a', divider: 'Disc A' }, { key: 'b' }] },
    ];
    assert.deepEqual(A.combinePlan(groups, true), { members: ['c', 'd', 'a', 'b'], names: { c: 'Part 2', d: 'Bonus', a: 'Part 1 › Disc A' }, dividers: 3 });
    assert.deepEqual(A.combinePlan(groups, false), { members: ['c', 'd', 'a', 'b'], names: { d: 'Bonus', a: 'Disc A' }, dividers: 2 });
});
