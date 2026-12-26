const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../plugin/core/savedsearches');

const D = { hideAi: true, commercialOnly: false, hideShortForm: false, orientation: '', minQuality: '', maxLength: 0, sort: 'popular', cc0Only: false, exclude: '', gifType: 'gifs', tag: '', project: 'current', libShow: '' };
const entry = (over = {}) => ({ id: 'a', name: 'n', q: 'drone', site: 'all', kind: 'video', path: '', filters: {}, ...over });

test('saving past capacity warns without starring or dropping another search', () => {
    const app = require('node:fs').readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const full = Array.from({ length: 200 }, (_, id) => entry({ id: String(id) }));
    const warnings = [], writes = [], state = { settings: { savedSearches: full } };
    const ctx = { SS: S, state, toast: msg => warnings.push(msg), api: { saveSettings: async p => writes.push(p) } };
    require('node:vm').runInNewContext(app.slice(app.indexOf('    function storeList('), app.indexOf('    const savedUi')), ctx);
    ctx.storeList('savedSearches', [...full, entry()]);
    assert.equal(state.settings.savedSearches, full);
    assert.match(warnings[0], /200/);
    assert.equal(writes.length, 0);
    ctx.storeList('savedSearches', [...full.slice(1), entry()]);
    assert.equal(writes[0].savedSearches.at(-1).id, 'a');
});

test('onlySet keeps changed filters, never project', () => {
    assert.deepEqual(S.onlySet({ ...D, minQuality: '4k', project: 'all', hideAi: false }, D), { minQuality: '4k', hideAi: false });
});

test('same ignores key order, not values', () => {
    const a = entry({ filters: { minQuality: '4k', sort: 'latest' } });
    assert.ok(S.same(a, entry({ id: 'b', name: 'x', filters: { sort: 'latest', minQuality: '4k' } })));
    for (const k of ['q', 'site', 'kind', 'path']) assert.ok(!S.same(a, { ...a, [k]: 'other' }), k);
    assert.ok(!S.same(a, entry()));
});

test('names and place words tell searches apart', () => {
    const s = entry({ q: '', site: 'folders', filters: { minQuality: '4k' } });
    s.name = S.autoName(s);
    assert.equal(s.name, 'Video · 4K');
    assert.equal(S.whereText(s, { scope: 'folders' }), 'Library · Video');
    assert.equal(S.whereText({ ...s, name: 'Mine' }, { scope: 'folders' }), 'Library · Video · 4K');
    assert.equal(S.whereText(entry({ site: 'pixabay' }), { scope: 'online', siteLabel: 'Pixabay' }), 'Online · Pixabay · Video');
    assert.equal(S.autoName(entry({ q: '', kind: '', site: 'disk' })), 'All files');
    const each = [{ libShow: 'single' }, { gifType: 'stickers' }, { hideShortForm: true }, { hideAi: false }, { sort: 'latest' }, { maxLength: 10 }, { orientation: 'portrait' }, { tag: 'x' }, { commercialOnly: true }, { cc0Only: true }, { exclude: 'y' }];
    const names = each.map(filters => S.autoName(entry({ q: '', filters })));
    assert.ok(!names.includes('Video'));
    assert.equal(new Set(names).size, each.length);
});

test('narrow needs every word in the name or the query', () => {
    const saved = [entry({ name: 'My drone shots', q: 'aerial' }), entry({ id: 'b', name: 'Rain', q: 'rain' })];
    const got = S.narrow(saved, ['drone city', 'rain'], 'DRONE aer');
    assert.deepEqual([got.saved.map(s => s.id), got.recent], [['a'], []]);
    assert.deepEqual(S.narrow(saved, ['rain'], '  '), { saved, recent: ['rain'] });
});

test('reorder trades places only among the rows shown', () => {
    const list = ['a', 'b', 'c', 'd'].map(id => entry({ id }));
    assert.deepEqual(S.reorder(list, ['c', 'a']).map(s => s.id), ['c', 'b', 'a', 'd']);
    assert.equal(list[0].id, 'a');
});

test('remember: newest first, once per text, five at most', () => {
    assert.deepEqual(S.remember(['b', 'Rain', 'c', 'd', 'e'], 'rain'), ['rain', 'b', 'c', 'd', 'e']);
    assert.deepEqual(S.remember(['1', '2', '3', '4', '5'], '6'), ['6', '1', '2', '3', '4']);
});

test('clean and cleanRecent take anything from a file', () => {
    assert.deepEqual(S.clean('x'), []);
    assert.deepEqual(S.cleanRecent({}), []);
    assert.deepEqual(S.clean([null, 1, {}, entry({ id: 5 }), entry({ q: undefined }), entry({ site: 3 }), entry({ kind: null })]), []);
    const [got] = S.clean([{ id: 'a', q: 'q'.repeat(600), site: 'all', kind: 'video', extra: 1, filters: { minQuality: '4k', project: 'all', bad: { x: 1 } } }]);
    assert.deepEqual(got, { id: 'a', name: 'q'.repeat(120), q: 'q'.repeat(500), site: 'all', kind: 'video', path: '', filters: { minQuality: '4k' } });
    assert.equal(S.clean(Array.from({ length: 250 }, (_, i) => entry({ id: String(i) }))).length, 200);
    assert.deepEqual(S.cleanRecent([1, ' ', 'a', 'A', 'x'.repeat(600)]), ['a', 'x'.repeat(500)]);
});

test('a saved search names its frame rates', () => {
    assert.equal(S.autoName(entry({ q: '', filters: { minQuality: '4k', fps: '60' } })), 'Video · 4K · 60+ fps');
    assert.equal(S.autoName(entry({ q: '', filters: { fps: '24,60' } })), 'Video · 24, 60+ fps');
});
