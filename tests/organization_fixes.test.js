const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const { fixExamples, FixLog } = require('../plugin/core/organizationfixes');
const { examplesNote, proposeOrganization } = require('../plugin/core/organize');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { createOrganizeRun } = require('../plugin/core/organizerun');
const folders = require('../plugin/core/sources/folders');

const d = value => ({ value, origin: 'manual' });
const state = (placements, groups) => ({
    assets: placements.map(([key, division]) => ({ key, division })),
    placements: placements.map(([assetKey, , groupId]) => ({ assetKey, groupId: d(groupId) })),
    groups: groups.map(([id, label, parent = null]) => ({ id, division: 'video', role: 'set', label: d(label), parent: d(parent) })),
});
const nameOf = key => ({ name: `${key}.mkv`, folder: 'Shows/Ocean' });

test('fixExamples: move, rename, parent; no paths', () => {
    const groups = [['g1', 'Ocean'], ['g2', 'Beach']];
    const before = state([['a', 'video', 'g1'], ['b', 'video', 'g1']], groups);
    const moved = state([['a', 'video', 'g2'], ['b', 'video', 'g1']], groups);
    assert.deepEqual(fixExamples(before, moved, nameOf), [{ kind: 'move', division: 'video', file: { name: 'a.mkv', folder: 'Shows/Ocean' }, from: 'Ocean', to: 'Beach' }]);
    const renamed = state([['a', 'video', 'g1'], ['b', 'video', 'g1']], [['g1', 'Seaside'], ['g2', 'Beach', 'g1']]);
    const kinds = fixExamples(before, renamed, nameOf);
    assert.deepEqual(kinds.map(e => e.kind), ['rename', 'parent']);
    assert.deepEqual(kinds[0].sample, ['a.mkv', 'b.mkv']);
    assert.doesNotMatch(JSON.stringify(kinds), /Users|[A-Z]:\\/);
});

test('FixLog caps, orders newest first, survives reload, drops a revision', () => {
    const file = path.join(tempDir(), 'fixes.json');
    const log = new FixLog(file);
    for (let i = 0; i < 60; i++) log.record([{ kind: 'move', division: 'video', i }], i);
    assert.equal(log.count(), 50);
    const again = new FixLog(file);
    assert.equal(again.recent(20).length, 20);
    assert.equal(again.recent(1)[0].i, 59);
    again.dropRevision(59);
    assert.equal(again.recent(1)[0].i, 58);
});

function fixture(grouped = true) {
    const dir = tempDir();
    const root = path.join(dir, 'Users', 'bob', 'video');
    const mk = (n, s) => { const full = path.join(root, s, n); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, n); return { path: full, top: root, root, name: n, rel: `${s}/${n}`, kind: 'video' }; };
    const files = [mk('a.mkv', 'Ocean'), mk('b.mkv', 'Ocean'), mk('c.mkv', 'Beach')];
    const mkGroup = (title, list) => { const season = { type: 'season', title: 'Season 1', number: 1, group: 'Episodes', kind: 'video', dir: path.dirname(list[0].path), top: root, files: list }; const series = { type: 'series', title, kind: 'video', dir: season.dir, top: root, files: list, seasons: [season] }; season.series = series; return series; };
    const groups = [mkGroup('Ocean', files.slice(0, 2)), mkGroup('Beach', files.slice(2))];
    const values = { localFolders: [root], folderTypes: { [root]: 'video' }, groupOverrides: {}, coverOverrides: {} };
    const settings = { get: k => values[k], update: p => Object.assign(values, p) };
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json'), downloads: () => [] });
    const makeAsset = f => folders.asset(f, 'video');
    org.refresh(files, settings, grouped ? groups : [], makeAsset);
    return { org, files, settings, groups, makeAsset };
}

test('manual edit records an example; AI commit none; undo forgets; log failure is harmless', () => {
    const { org } = fixture();
    const s = org.current().state;
    const placed = s.placements.find(p => p.groupId.value);
    const target = s.groups.find(g => g.id !== placed.groupId.value && g.role === 'set');
    org.edit({ action: 'move', keys: [placed.assetKey], targetId: target.id, expectedRevision: org.doc.revision });
    const rev = org.doc.revision;
    const [ex] = org.fixes.recent();
    assert.equal(ex.revision, rev);
    assert.equal(ex.kind, 'move');
    assert.doesNotMatch(JSON.stringify(ex), /bob|Users/);
    org.undo(rev);
    assert.equal(org.fixes.count(), 0);
    const real = org.fixes;
    org.fixes = { record: () => { throw new Error('disk full'); } };
    assert.doesNotThrow(() => org.edit({ action: 'move', keys: [placed.assetKey], targetId: target.id, expectedRevision: org.doc.revision }));
    org.fixes = real;
    org.change(next => { next.placements.find(p => p.assetKey !== placed.assetKey).groupId = { value: target.id, origin: 'ai' }; }, org.doc.revision, 'ai');
    assert.equal(org.fixes.count(), 0);
});

test('examplesNote: division filter, 2 KB cap, empty when none', async () => {
    const ex = (division, i) => ({ kind: 'move', division, file: { name: 'x'.repeat(80) + i, folder: 'y'.repeat(80) }, from: 'a'.repeat(80), to: 'b'.repeat(80), revision: i, at: 'now' });
    assert.ok(Buffer.byteLength(examplesNote(Array.from({ length: 30 }, (_, i) => ex('video', i)), 'video')) <= 2048 + 4);
    assert.equal(examplesNote([], 'video'), '');
    const prompts = [];
    const input = { state: { groups: [], placements: [] }, groups: [], sections: [], allowedDivisions: ['music', 'video'],
        files: [{ id: 'm1', kind: 'audio', division: 'music', path: '', folder: '' }, { id: 'v1', kind: 'video', division: 'video', path: '', folder: '' }] };
    const client = { ask: async p => { prompts.push(p); return '{"proposals":[]}'; } };
    await proposeOrganization(client, input, { examples: [{ ...ex('music', 1), file: { name: 'MUSICONLY', folder: '' } }] }).catch(() => {});
    const music = prompts.find(p => p.includes('Scope: music')), video = prompts.find(p => p.includes('Scope: video'));
    assert.match(music, /MUSICONLY/);
    assert.doesNotMatch(video, /MUSICONLY|fixed these by hand/);
    prompts.length = 0;
    await proposeOrganization(client, input, {}).catch(() => {});
    assert.ok(prompts.every(p => !p.includes('fixed these by hand')));
});

test('preview with useFixes reports fixed file count', async () => {
    const { org, files, settings, makeAsset } = fixture(false);
    org.fixes.record([{ kind: 'move', division: 'video', file: { name: 'a.mkv', folder: 'Ocean' }, from: null, to: 'Ocean' }], 1);
    const sent = [];
    const run = createOrganizeRun({ settings: { get: () => 'x' }, organization: org,
        ai: { connection: () => ({}), AiClient: class { async ask(prompt) {
            sent.push(prompt);
            const { files: listed } = JSON.parse(prompt.slice(prompt.indexOf('{"files":')));
            if (!listed.length) return '{"proposals":[]}';
            return JSON.stringify({ proposals: [{ name: 'Fixed', fromFix: true, evidence: [listed[0].id],
                create: [{ token: 'new0', kind: 'group', division: 'video', role: 'set', label: 'Fixed set' }],
                changes: listed.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: null, after: 'new0' })) }] });
        } } },
        refreshInventory: async () => { org.refresh(files, settings, [], makeAsset); } });
    const plan = await run.preview({ mode: 'organize', scope: 'video', useFixes: true });
    assert.ok(sent.some(p => p.includes('fixed these by hand')));
    assert.equal(plan.fixed, 3);
});
