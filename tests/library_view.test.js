const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const LV = require('../plugin/core/libraryview.js');

const g = (key, extra = {}) => ({ key, playlist: { count: 2 }, ...extra });
const f = (key, extra = {}) => ({ key, ...extra });

test('Chunk 80: unknown views read as Current', () => {
    assert.strictEqual(LV.normalize('rail'), 'rail');
    assert.strictEqual(LV.normalize('inline'), 'inline');
    for (const v of [undefined, null, '', 'grid', 3]) assert.strictEqual(LV.normalize(v), 'current');
});

test('Chunk 80: the chosen view applies only to the Library, outside Organize and random picks', () => {
    assert.strictEqual(LV.effective('rail', { site: 'folders' }), 'rail');
    assert.strictEqual(LV.effective('inline', { site: 'library' }), 'current');
    // Chunk 173: edit mode always lets groups expand in place, whatever view is chosen.
    for (const v of ['current', 'rail', 'inline']) assert.strictEqual(LV.effective(v, { site: 'folders', organizeMode: true }), 'inline');
    assert.strictEqual(LV.effective('rail', { site: 'folders', organizeMode: true, random: true }), 'current');
    assert.strictEqual(LV.effective('rail', { site: 'folders', random: true }), 'current');
    assert.strictEqual(LV.effective('bogus', { site: 'folders' }), 'current');
});

test('Chunk 80: rail rows keep result order and add Ungrouped only with loose files', () => {
    const rows = LV.railRows([g('b'), f('x'), g('a'), f('y')]);
    assert.deepStrictEqual(rows.map(r => r.key || 'ungrouped'), ['b', 'a', 'ungrouped']);
    assert.strictEqual(rows[2].count, 2);
    assert.deepStrictEqual(LV.railRows([g('a'), g('b')]).map(r => r.key), ['a', 'b']);
    assert.deepStrictEqual(LV.railRows([]), []);
    // Inline members are not loose files.
    assert.strictEqual(LV.railRows([g('a'), f('m', { inlineOf: 'a' })]).length, 1);
});

test('Chunk 80: insertMembers places tagged copies right after the group and skips shown keys', () => {
    const items = [g('a'), f('x'), g('b')];
    const m1 = f('m1'), out = LV.insertMembers(items, 'a', [m1, f('x'), f('m2')]);
    assert.deepStrictEqual(out.map(i => i.key), ['a', 'm1', 'm2', 'x', 'b']);
    assert.strictEqual(out[1].inlineOf, 'a');
    assert.strictEqual(m1.inlineOf, undefined, 'the cached member is not mutated');
    assert.strictEqual(items.length, 3, 'the input array is not mutated');
    assert.deepStrictEqual(LV.insertMembers(items, 'zz', [m1]).map(i => i.key), ['a', 'x', 'b']);
});

test('Chunk 80: removeMembers removes nested expansions and leaves other items', () => {
    let items = [g('fr'), g('b'), f('loose')];
    items = LV.insertMembers(items, 'fr', [g('s1'), g('s2')]);
    items = LV.insertMembers(items, 's1', [f('e1'), f('e2')]);
    items = LV.insertMembers(items, 'b', [f('t1')]);
    assert.deepStrictEqual(items.map(i => i.key), ['fr', 's1', 'e1', 'e2', 's2', 'b', 't1', 'loose']);
    assert.deepStrictEqual(LV.removeMembers(items, 'fr').map(i => i.key), ['fr', 'b', 't1', 'loose']);
    assert.deepStrictEqual(LV.removeMembers(items, 's1').map(i => i.key), ['fr', 's1', 's2', 'b', 't1', 'loose']);
});

test('Chunk 80: one shared list builder and the module is loaded by the panel', () => {
    const app = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    const open = app.slice(app.indexOf('async function openListView('), app.indexOf('function leavePlaylistView('));
    assert.match(open, /listNodes\(/, 'openListView builds rows with listNodes');
    assert.strictEqual((app.match(/function listNodes\(/g) || []).length, 1);
    assert.match(html, /<script src="core\/libraryview\.js"><\/script>/);
    assert.match(fs.readFileSync(path.join(__dirname, '../plugin/core/settings.js'), 'utf8'), /libraryView: 'current'/);
});

test('view modes are a Settings > Appearance select, not a toolbar control', () => {
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    const m = html.match(/<select[^>]*name="libraryView"[^>]*>(.*?)<\/select>/s);
    assert.ok(m, 'select[name=libraryView] exists');
    assert.deepStrictEqual([...m[1].matchAll(/value="(\w+)"/g)].map(x => x[1]), [...LV.VIEWS]);
    assert.ok(!html.includes('id="libView"'));
});
