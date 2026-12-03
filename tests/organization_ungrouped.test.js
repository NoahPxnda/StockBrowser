const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { tempDir } = require('./helpers');

test('Ungrouped searches all 10000 assets with bounded stable pages, downloads and snapshot restart', () => {
    const assets = Array.from({ length: 10000 }, (_, i) => ({ key: `folders:image:${String(i).padStart(5, '0')}`, source: 'folders', kind: 'image', division: 'image', path: path.join('fixture', `Picture ${i}.png`) }));
    const download = { key: 'download:audio:one', source: 'download', kind: 'audio', category: 'music', title: 'Downloaded Song', localFile: '/fixture/song.mp3', duration: 12 };
    const org = new LibraryOrganization({ file: path.join(tempDir(), 'organization.json'), downloads: () => [download] });
    org.store.reconcile({ inventory: [...assets, download], groups: [], groupOverrides: {}, coverOverrides: {} });
    org.inventory = new Map([[download.key, download]]);
    org.hydrate = { files: [], makeAsset: () => { throw new Error('No metadata hydration'); } };
    const before = fs.readFileSync(org.store.file, 'utf8');
    const page = org.ungrouped({ division: 'image', offset: 9990, limit: 30 });
    assert.equal(page.total, 10000); assert.equal(page.matching, 10000);
    assert.equal(page.items.length, 10); assert.equal(page.items[0].key, assets[9990].key);
    const found = org.ungrouped({ division: 'image', query: 'Picture 9876', limit: 1 });
    assert.equal(found.total, 10000); assert.equal(found.matching, 1);
    assert.equal(found.items[0].name, 'Picture 9876.png');
    assert.equal(found.items[0].kind, 'image');
    assert.equal(org.ungrouped({ division: 'image', limit: 200 }).items.length, 200);
    assert.equal(org.ungrouped({ division: 'image', offset: 10000 }).items.length, 0);
    assert.equal(org.ungrouped({ division: 'music', query: 'downloaded' }).items[0].title, 'Downloaded Song');
    assert.equal(fs.readFileSync(org.store.file, 'utf8'), before);
    org.edit({ action: 'create', division: 'image', role: 'set', label: 'New', expectedRevision: page.revision });
    const restarted = org.ungrouped({ division: 'image', offset: 9990, expectedRevision: page.revision });
    assert.equal(restarted.restart, true); assert.equal(restarted.offset, 0);
    assert.equal(restarted.items[0].key, assets[0].key);
    const group = org.current().state.groups.at(-1);
    org.edit({ action: 'move', keys: [assets[0].key], targetId: group.id, expectedRevision: org.doc.revision });
    assert.equal(org.ungrouped({ division: 'image' }).total, 9999);
    for (const bad of [null, [], { division: 'bad' }, { division: 'image', offset: -1 }, { division: 'image', limit: 20001 }, { division: 'image', limit: 0 }, { division: 'image', query: {} }, { division: 'image', offset: 0.5 }, { division: 'image', expectedRevision: '1' }, { division: 'image', path: 'secret' }]) assert.throws(() => org.ungrouped(bad), /not valid/);
});

test('Ungrouped leaves out folder files that are no longer listed, and keeps them stored', () => {
    const file = name => ({ key: `folders:image:${name}`, kind: 'image', name, path: path.join('fixture', name), top: 'fixture' });
    const files = [file('stays.png'), file('goes.png')];
    const org = new LibraryOrganization({ file: path.join(tempDir(), 'organization.json') });
    const refresh = list => org.refresh(list, { get: () => undefined }, f => ({ key: f.key, source: 'folders', kind: f.kind, division: 'image', title: f.name }));
    refresh(files);
    assert.equal(org.ungrouped({ division: 'image' }).total, 2);
    refresh(files.slice(0, 1));
    const page = org.ungrouped({ division: 'image' });
    assert.deepEqual([page.total, page.matching, page.items.map(i => i.key)], [1, 1, [files[0].key]]);
    assert.equal(org.doc.state.assets.length, 2);
    refresh(files);
    assert.equal(org.ungrouped({ division: 'image' }).total, 2);
});

const asset = (n, title) => ({ key: `folders:audio:${n}`, source: 'folders', kind: 'audio', division: 'music', title, path: path.join('fixture', `${n}.mp3`) });
function stocked(assets) {
    const org = new LibraryOrganization({ file: path.join(tempDir(), 'organization.json') });
    org.store.reconcile({ inventory: assets, groups: [], groupOverrides: {}, coverOverrides: {} });
    org.inventory = new Map(assets.map(a => [a.key, a]));
    org.current();
    const edit = change => { org.edit({ ...change, expectedRevision: org.doc.revision }); return org.doc.state.groups.at(-1)?.id; };
    return { org, edit };
}

test('Ungrouped is ordered by shown name, across pages, and a removed file returns to its place', () => {
    const assets = [asset('a', 'item 10'), asset('b', 'item 2'), asset('c', 'zzz'), asset('d', 'item 1')];
    const { org, edit } = stocked(assets);
    edit({ action: 'display', keys: [assets[2].key], names: { [assets[2].key]: 'Alpha' } });
    const names = options => org.ungrouped({ division: 'music', ...options }).items.map(i => i.name);
    assert.deepEqual(names(), ['Alpha', 'item 1', 'item 2', 'item 10']);
    assert.deepEqual([...names({ limit: 2 }), ...names({ offset: 2, limit: 2 })], names());
    const group = edit({ action: 'create', division: 'music', role: 'set', label: 'Set' });
    edit({ action: 'move', keys: [assets[1].key], targetId: group });
    assert.deepEqual(names(), ['Alpha', 'item 1', 'item 10']);
    edit({ action: 'remove', keys: [assets[1].key] });
    assert.deepEqual(names(), ['Alpha', 'item 1', 'item 2', 'item 10']);
});

test('tree lists franchises with dividers and their own album order, and loose albums by name', () => {
    const assets = [1, 2, 3, 4, 5].map(n => asset(String(n), `Track ${n}`));
    const { org, edit } = stocked(assets);
    const create = (label, role = 'set', parentId = null) => edit({ action: 'create', division: 'music', role, label, parentId });
    const loose10 = create('Loose 10'), loose2 = create('Loose 2'), gone = create('Gone');
    const fr = create('Franchise', 'umbrella'), alpha = create('Alpha', 'set', fr), omega = create('Omega', 'set', fr);
    edit({ action: 'reorder', division: 'music', parentId: fr, order: [omega, alpha] });
    org.editSections({ action: 'create', groupId: fr, label: 'Disc', expectedRevision: org.doc.revision });
    const section = org.doc.state.sections[0].id;
    [loose10, loose2, gone, omega].forEach((targetId, i) => edit({ action: 'move', keys: [assets[i].key], targetId }));
    org.listed = new Set(assets.filter((_, i) => i !== 2).map(a => a.key));
    const tree = org.tree({ division: 'music' });
    assert.equal(tree.revision, org.doc.revision);
    assert.equal(tree.franchises.length, 1);
    const [f] = tree.franchises;
    assert.deepEqual([f.id, f.key, f.name, typeof f.color], [fr, `folders:audio:${fr}`, 'Franchise', 'number']);
    assert.deepEqual(f.sections, [{ id: section, name: 'Disc', count: 0 }]);
    assert.deepEqual(f.groups.map(g => [g.name, g.count, g.sectionId]), [['Omega', 1, null], ['Alpha', 0, null]]);
    assert.deepEqual(tree.loose.map(g => [g.name, g.count]), [['Loose 2', 1], ['Loose 10', 1]]);
    assert.deepEqual(tree.loose[0], { id: loose2, key: `folders:audio:${loose2}`, name: 'Loose 2', count: 1, files: [{ key: assets[1].key, name: 'Track 2' }] });
    edit({ action: 'move', keys: [alpha], targetId: fr, sectionId: section });
    assert.equal(org.tree({ division: 'music' }).franchises[0].sections[0].count, 1);
    for (const bad of [null, [], {}, { division: 'bad' }, { division: 'music', query: '' }]) assert.throws(() => org.tree(bad), /not valid/);
});

test('Ungrouped returns 8000 loose files in one call; a limit past 20000 is refused', () => {
    const assets = Array.from({ length: 8000 }, (_, i) => ({ key: `folders:image:${String(i).padStart(5, '0')}`, source: 'folders', kind: 'image', division: 'image', path: path.join('fixture', `Picture ${i}.png`) }));
    const org = new LibraryOrganization({ file: path.join(tempDir(), 'organization.json'), downloads: () => [] });
    org.store.reconcile({ inventory: assets, groups: [], groupOverrides: {}, coverOverrides: {} });
    org.inventory = new Map();
    const t = Date.now();
    const page = org.ungrouped({ division: 'image', limit: 20000 });
    const ms = Date.now() - t;
    assert.equal(page.items.length, 8000); assert.equal(page.hasMore, false);
    assert.ok(ms < 150, `ungrouped took ${ms} ms`);
    assert.throws(() => org.ungrouped({ division: 'image', limit: 20001 }), /not valid/);
});
