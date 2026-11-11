const test = require('node:test');
const assert = require('node:assert/strict');
const { siblingMoves, confidentProposals } = require('../plugin/core/autofile');

const d = (value, origin = 'source') => ({ value, origin });
const group = (id, role = 'set') => ({ id, role, division: 'video', label: d(id) });
const inv = (...keys) => new Map(keys.map(k => [k, { key: k, path: `C:/Lib/${k.split('/')[0]}/${k}.mp4` }]));

test('siblingMoves: new file follows its folder siblings; split or hand-placed files do not move', () => {
    const state = { groups: [group('ocean'), group('other'), group('own')],
        placements: [
            { assetKey: 'ocean/1', groupId: d('ocean', 'ai') }, { assetKey: 'ocean/2', groupId: d('ocean', 'ai') }, { assetKey: 'ocean/3', groupId: d('own') },
            { assetKey: 'split/1', groupId: d('ocean', 'ai') }, { assetKey: 'split/2', groupId: d('other', 'ai') }, { assetKey: 'split/3', groupId: d('own') },
            { assetKey: 'hand/1', groupId: d('ocean', 'ai') }, { assetKey: 'hand/2', groupId: d('ocean', 'ai') }, { assetKey: 'hand/3', groupId: d('own', 'manual') }] };
    const r = siblingMoves(state, inv(...state.placements.map(p => p.assetKey)), ['ocean/3', 'split/3', 'hand/3']);
    assert.deepEqual(r.moves, [{ key: 'ocean/3', groupId: 'ocean' }]);
    assert.deepEqual(r.rest, ['split/3']);
});

test('confidentProposals keeps only placements into existing sets', () => {
    const state = { groups: [group('g'), group('u', 'umbrella')] };
    const place = after => ({ id: after, create: [], changes: [{ kind: 'placement', id: 'a', field: 'groupId', after }] });
    const kept = place('g');
    const proposals = [kept, place('u'), { ...place('g'), id: 'c', create: [{ token: 'n' }] },
        { id: 'l', create: [], changes: [{ kind: 'label', id: 'g', field: 'label', after: 'X' }] }];
    assert.deepEqual(confidentProposals(proposals, state), [kept]);
});

// --- autoFile on a real organization store ---
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { createOrganizeRun } = require('../plugin/core/organizerun');

function world({ answer = async () => { throw new Error('AI called'); }, store = {} } = {}) {
    const dir = tempDir();
    const root = path.join(dir, 'video');
    const mk = (folder, name) => { const full = path.join(root, folder, name); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, name); return { path: full, top: root, root, name, rel: `${folder}/${name}`, kind: 'video' }; };
    const values = { localFolders: [root], folderTypes: { [root]: 'video' }, groupOverrides: {}, coverOverrides: {}, aiProvider: 'fake', ...store };
    const settings = { get: k => values[k], update: p => Object.assign(values, p) };
    const makeAsset = f => folders.asset(f, 'video');
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    const old = [mk('ocean', '1.mp4'), mk('ocean', '2.mp4'), mk('lake', '1.mp4')];
    const refresh = files => org.refresh(files, settings, [], makeAsset);
    refresh(old);
    const key = f => folders.fileKey(f);
    // The user moves both ocean files, and the lake file, into hand-made sets.
    org.change(s => {
        s.groups.push({ id: 'g-ocean', division: 'video', role: 'set', label: { value: 'Ocean footage', origin: 'manual' } });
        s.groups.push({ id: 'g-lake', division: 'video', role: 'set', label: { value: 'Lake', origin: 'manual' } });
        for (const p of s.placements) p.groupId = { value: p.assetKey === key(old[2]) ? 'g-lake' : 'g-ocean', origin: 'manual' };
    });
    const added = [mk('ocean', '3.mp4'), mk('river', '1.mp4')];
    refresh([...old, ...added]);
    const run = createOrganizeRun({ settings, organization: org, ai: { connection: () => ({}), AiClient: class { ask(...a) { return answer(...a); } } }, searcher: { cache: { clear() {} } } });
    const groupOf = f => org.doc.state.placements.find(p => p.assetKey === key(f)).groupId;
    return { org, run, added, key, groupOf, settings, values };
}

test('autoFile files a sibling-matched download with no AI call, and Undo puts it back', async () => {
    const w = world();
    const before = w.groupOf(w.added[0]);
    const r = await w.run.autoFile([w.key(w.added[0])]);
    assert.deepEqual(r.filed, [{ key: w.key(w.added[0]), label: 'Ocean footage' }]);
    assert.equal(w.groupOf(w.added[0]).value, 'g-ocean');
    w.org.undo(w.org.doc.revision);
    assert.deepEqual(w.groupOf(w.added[0]), before);
});

test('autoFile waits during a review, with no provider budget, and when switched off', async () => {
    const w = world({ store: { autoFileNew: false } });
    assert.deepEqual(await w.run.autoFile([w.key(w.added[0])]), { queued: true });
    assert.notEqual(w.groupOf(w.added[0]).value, 'g-ocean');
    w.values.autoFileNew = true;
    const month = new Date(); w.values.aiBudgetK = 1; w.values.aiSpend = { month: month.getFullYear() + '-' + String(month.getMonth() + 1).padStart(2, '0'), input: 5000, output: 0, calls: 1 };
    const r = await w.run.autoFile([w.key(w.added[1])]);
    assert.deepEqual(r.filed.map(f => f.key), [w.key(w.added[0])]); // the queued sibling match only
    assert.equal(w.groupOf(w.added[1]).value, null);
});

test('autoFile commits only the AI placements into existing groups', async () => {
    let id;
    const w = world({ answer: async text => {
        if (!text.startsWith('Suggest organization changes')) throw new Error('unexpected prompt');
        return JSON.stringify({ proposals: [
            { name: 'Lake', why: 'a', evidence: [id], create: [], changes: [{ kind: 'placement', id, field: 'groupId', before: null, after: 'g-lake' }] },
            { name: 'New', why: 'b', evidence: [id], create: [{ token: 'n1', kind: 'group', division: 'video', role: 'set', label: 'River' }], changes: [{ kind: 'placement', id, field: 'groupId', before: null, after: 'n1' }] }] });
    } });
    id = w.key(w.added[1]);
    const r = await w.run.autoFile([id]);
    assert.equal(w.groupOf(w.added[1]).value, 'g-lake');
    assert.deepEqual(r.filed, [{ key: id, label: 'Lake' }]);
    assert.equal(w.org.doc.state.groups.length, 2);
});
