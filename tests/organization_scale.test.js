const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const { LibraryOrganization, dropEmptied } = require('../plugin/core/libraryorganization');
const diskview = require('../plugin/core/diskview');
const { FolderIndex } = require('../plugin/core/sources/folders');

const val = value => ({ value, origin: 'manual' });
function bigState(files = 20000, groups = 2000) {
    const state = { assets: [], placements: [], groups: [], sections: [], exclusions: [], pending: [] };
    for (let g = 0; g < groups; g++) state.groups.push({ id: `g${g}`, role: 'set', division: 'music', label: val(`Album ${g}`), order: val(g) });
    for (let i = 0; i < files; i++) {
        state.assets.push({ key: `k${i}`, kind: 'audio' });
        state.placements.push({ assetKey: `k${i}`, groupId: val(`g${i % groups}`) });
    }
    return state;
}

test('dropEmptied removes emptied groups, keeps the rest, fast at 20k placements', () => {
    const before = bigState(), after = JSON.parse(JSON.stringify(before));
    after.placements = after.placements.filter(p => p.groupId.value !== 'g7' && p.groupId.value !== 'g9');
    const t = Date.now();
    dropEmptied(before, after);
    const ms = Date.now() - t;
    assert.equal(after.groups.length, 1998);
    assert.ok(!after.groups.some(g => g.id === 'g7' || g.id === 'g9'));
    assert.ok(ms < 500, `dropEmptied took ${ms} ms`);
});

test('project() sorts 2k groups under 500 ms', () => {
    const state = bigState(20000, 2000);
    state.groups[0] = { ...state.groups[0], role: 'umbrella' };
    for (let g = 1; g < 1500; g++) state.groups[g].parent = val('g0');
    const org = new LibraryOrganization({ file: path.join(tempDir(), 'organization.json') });
    org.doc = { state, revision: 1 };
    const t = Date.now();
    const out = org.project([]);
    const ms = Date.now() - t;
    assert.ok(out.groups.length > 0);
    assert.ok(ms < 500, `project took ${ms} ms`);
    console.log(`scale: project ${ms} ms`);
});

test('diskview.view: tiles, totals and a capped search at 20k files', () => {
    const dirs = new Map();
    for (let d = 0; d < 2000; d++) dirs.set(path.resolve(`/lib/sub${d % 50}/dir${d}`), { files: Array.from({ length: 10 }, (_, i) => ({ path: path.resolve(`/lib/sub${d % 50}/dir${d}/song${i}.mp3`), name: `song${i}.mp3`, kind: 'audio' })) });
    for (let s = 0; s < 50; s++) dirs.set(path.resolve(`/lib/sub${s}`), { files: [] });
    dirs.set(path.resolve('/lib'), { files: [] });
    const roots = [{ path: path.resolve('/lib'), name: 'Lib' }];
    const t = Date.now();
    const v = diskview.view(dirs, roots, path.resolve('/lib'), {});
    const ms = Date.now() - t;
    assert.equal(v.subs.length, 50);
    assert.equal(v.total, 20000);
    assert.equal(v.subs[0].files, 400);
    assert.equal(v.subs[0].folders, 40);
    const s = diskview.view(dirs, roots, path.resolve('/lib'), { query: 'song' });
    assert.equal(s.files.length, 500);
    assert.equal(s.matches, 20000);
    console.log(`scale: diskview.view ${ms} ms`);
    assert.ok(ms < 1500, `view took ${ms} ms`);
});

test('folder index: a change during a scan is picked up by the next get', async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'a.mp3'), 'a');
    const index = new FolderIndex({ withTimes: false });
    const real = index.scan.bind(index);
    index.scan = async (...args) => { const out = await real(...args); index.dirty = true; return out; };
    await index.get([root], null);
    assert.equal(index.dirty, true);
    index.scan = real;
    fs.writeFileSync(path.join(root, 'b.mp3'), 'b');
    const files = await index.get([root], null);
    assert.equal(files.length, 2);
});

test('folder index: an unreadable root keeps its cached facts', async () => {
    const root = tempDir();
    fs.writeFileSync(path.join(root, 'a.mp3'), 'a');
    const index = new FolderIndex({ withTimes: false });
    await index.get([root], null);
    assert.equal(index.dirs.size, 1);
    const readdir = fs.promises.readdir;
    fs.promises.readdir = async () => { throw Object.assign(new Error('gone'), { code: 'ENOENT' }); };
    try { index.dirty = true; await index.get([root], null); } finally { fs.promises.readdir = readdir; }
    assert.equal(index.dirs.size, 1);
    assert.equal(index.files.length, 1);
});

test('candidate previews 200 one-file proposals on a 10k-asset library under 1.5 s', () => {
    const P = require('../plugin/core/organizationproposals');
    const state = bigState(10000, 200);
    for (const a of state.assets) { a.source = 'folders'; a.division = 'music'; }
    for (const p of state.placements) p.groupId.origin = 'ai';
    const inventory = new Map(state.assets.map(a => [a.key, { ...a, path: a.key }]));
    const input = P.proposalInput({ revision: 1, state }, inventory, 'all');
    const proposals = input.state.placements.slice(0, 200).map((p, i) => ({ id: `p${i}`, name: 'move', create: [], evidence: [p.assetKey], affected: [p.assetKey], why: '', status: 'changed',
        changes: [{ kind: 'placement', id: p.assetKey, field: 'groupId', before: p.groupId.value, after: `g${(Number(p.groupId.value.slice(1)) + 1) % 200}` }] }));
    const t = Date.now();
    const out = P.candidate(input, proposals, proposals.map(p => ({ id: p.id })), { includeProtected: true });
    const ms = Date.now() - t;
    assert.equal(out.outcomes.changed, 200);
    assert.ok(ms < 1500, `candidate took ${ms} ms`);
});

test('apply with share leaves the input state untouched and matches the default path', () => {
    const P = require('../plugin/core/organizationproposals');
    const state = bigState(300, 20);
    for (const a of state.assets) { a.source = 'folders'; a.division = 'music'; }
    for (const p of state.placements) p.groupId.origin = 'ai';
    const inventory = new Map(state.assets.map(a => [a.key, { ...a, path: a.key }]));
    const input = P.proposalInput({ revision: 1, state }, inventory, 'all');
    const p0 = input.state.placements[0];
    const proposals = [{ id: 'p0', name: 'move', create: [], evidence: [p0.assetKey], affected: [p0.assetKey], why: '', status: 'changed',
        changes: [{ kind: 'placement', id: p0.assetKey, field: 'groupId', before: p0.groupId.value, after: 'g5' }] }];
    const frozen = JSON.stringify(input.state);
    const shared = P.apply(input.state, input, proposals, [{ id: 'p0' }], false, false, { share: true }).state;
    assert.equal(JSON.stringify(input.state), frozen);
    const plain = P.apply(input.state, input, proposals, [{ id: 'p0' }], false).state;
    assert.deepEqual(shared, plain);
    assert.equal(shared.placements[0].groupId.value, 'g5');
});

test('shared-base check rejects a scoped invalid change with the same message as the full check', () => {
    const P = require('../plugin/core/organizationproposals');
    const { checkState } = require('../plugin/core/organization');
    const state = bigState(300, 20);
    for (const a of state.assets) { a.source = 'folders'; a.division = 'music'; }
    for (const p of state.placements) p.groupId.origin = 'ai';
    const inventory = new Map(state.assets.map(a => [a.key, { ...a, path: a.key }]));
    const input = P.proposalInput({ revision: 1, state }, inventory, 'all');
    const base = input.state;
    checkState(base);
    const p0 = base.placements[0];
    const proposals = [{ id: 'p0', name: 'move', create: [], evidence: [p0.assetKey], affected: [p0.assetKey], why: '', status: 'changed',
        changes: [{ kind: 'placement', id: p0.assetKey, field: 'groupId', before: p0.groupId.value, after: 'missing' }] }];
    const message = opts => { try { P.apply(base, input, proposals, [{ id: 'p0' }], false, false, opts); } catch (e) { return e.message; } return 'ok'; };
    assert.equal(message({ share: true, base }), message({ fullCheck: true }));
    assert.match(message({ share: true, base }), /placement division or group/);
    // A shared row moved to another index has a different key from the base row there: the full walk must catch the duplicate.
    const none = { groups: new Set(), sections: new Set(), assets: new Set(), base };
    const dupAsset = { ...base, assets: [...base.assets] };
    dupAsset.assets[1] = base.assets[0];
    const fullAsset = (() => { try { checkState(dupAsset); } catch (e) { return e.message; } })();
    assert.match(fullAsset, /asset key/);
    assert.throws(() => checkState(dupAsset, none), { message: fullAsset });
    const dupPlacement = { ...base, placements: [...base.placements] };
    dupPlacement.placements[1] = base.placements[0];
    const fullPlacement = (() => { try { checkState(dupPlacement); } catch (e) { return e.message; } })();
    assert.match(fullPlacement, /asset placement/);
    assert.throws(() => checkState(dupPlacement, none), { message: fullPlacement });
});
