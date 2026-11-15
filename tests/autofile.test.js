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
const { digest, OrganizationJobs } = require('../plugin/core/organizationjobs');

function world({ answer = async () => { throw new Error('AI called'); }, store = {} } = {}) {
    const dir = tempDir();
    const root = path.join(dir, 'video');
    const mk = (folder, name) => { const full = path.join(root, folder, name); fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, name); return { path: full, top: root, root, name, rel: `${folder}/${name}`, kind: 'video' }; };
    const values = { localFolders: [root], folderTypes: { [root]: 'video' }, groupOverrides: {}, coverOverrides: {}, aiProvider: 'fake',
        organizationAuthorization: { version: 1, provider: 'fake', policy: 'metadata-only-v1', endpoint: digest('') }, ...store };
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
    const jobs = new OrganizationJobs(path.join(dir, 'organization-jobs.json'));
    jobs.doc.baseline = [...org.inventory.keys()]; jobs.save();
    const createRun = (extra = {}) => createOrganizeRun({ settings, organization: org, ai: { connection: () => ({}), AiClient: class { ask(...a) { return answer.call(this, ...a); } } }, searcher: { cache: { clear() {} } }, ...extra });
    const run = createRun();
    const groupOf = f => org.doc.state.placements.find(p => p.assetKey === key(f)).groupId;
    return { org, run, added, old, mk, refresh, dir, createRun, key, groupOf, settings, values };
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
    assert.equal(w.groupOf(w.added[0]).value, 'g-ocean'); // the queued sibling match only
    assert.equal(w.groupOf(w.added[1]).value, null);
});

test('autoFile rejects unsupported AI placements and singleton new groups', async () => {
    let id;
    const w = world({ answer: async text => {
        if (!text.startsWith('Suggest organization changes')) throw new Error('unexpected prompt');
        return JSON.stringify({ proposals: [
            { name: 'Lake', why: 'a', evidence: [id], create: [], changes: [{ kind: 'placement', id, field: 'groupId', before: null, after: 'g-lake' }] },
            { name: 'New', why: 'b', evidence: [id], create: [{ token: 'n1', kind: 'group', division: 'video', role: 'set', label: 'River' }], changes: [{ kind: 'placement', id, field: 'groupId', before: null, after: 'n1' }] }] });
    } });
    id = w.key(w.added[1]);
    const r = await w.run.autoFile([id]);
    assert.equal(w.groupOf(w.added[1]).value, null);
    assert.deepEqual(r.filed, []);
    assert.equal(w.org.doc.state.groups.length, 2);
});

test('durable enqueue survives recreation before execution and deduplicates downloads', async () => {
    const w = world({ store: { autoFileNew: false } });
    const key = w.key(w.added[0]);
    w.run.enqueue([key, key]);
    const run = createOrganizeRun({ settings: w.settings, organization: w.org, ai: {} });
    assert.equal(run.status().pending, 1);
    w.values.autoFileNew = true;
    run.start({ retry: true });
    await run.whenIdle();
    assert.equal(w.groupOf(w.added[0]).value, 'g-ocean');
    assert.equal(run.status().processed, 1);
    run.enqueue([key]);
    await run.whenIdle();
    assert.equal(run.status().processed, 1);
});

test('host discovery refreshes records before download enqueue, scans and settings wake the same scheduler', async () => {
    const { organizationDiscovery } = require('../plugin/core/autofile');
    const calls = [];
    const host = organizationDiscovery({ refresh: async () => calls.push('refresh'), run: { enqueue: keys => calls.push(keys), wake: () => calls.push('wake') } });
    await host.download('asset'); host.discovered(['scan']); await host.refresh();
    assert.deepEqual(calls, ['refresh', ['asset'], ['scan'], 'wake']);
    const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    assert.match(main, /organizationDiscovery\.download\(asset.key\)/);
    assert.match(main, /organization\.onNewAssets = keys => .*organizationDiscovery\.discovered\(keys\)/);
    assert.match(main, /organizationDiscovery\.refresh\(\)/);
});

const { automaticProposals } = require('../plugin/core/autofile');
const { proposalInput, compile } = require('../plugin/core/organizationproposals');
function gateFixture(division, { album = '', artist = '', name = 'rain', tags = [], folder = '/source' } = {}) {
    const state = { groups: [], sections: [], assets: ['a', 'b'].map(key => ({ key, source: 'local', kind: ['music', 'sfx'].includes(division) ? 'audio' : division === 'gif' || division === 'texture' ? 'image' : division, division })),
        placements: ['a', 'b'].map(assetKey => ({ assetKey, groupId: d(null) })), exclusions: [], pending: [] };
    const input = proposalInput({ revision: 0, state }, new Map(['a', 'b'].map(key => [key, { title: name, album, author: artist }])), division);
    input.files.forEach(f => Object.assign(f, { tags, folder }));
    const make = label => compile(input, { proposals: [{ name: label, why: 'shared evidence', evidence: ['a', 'b'],
        create: [{ token: 'new0', kind: 'group', division, role: 'set', label }],
        changes: ['a', 'b'].map(id => ({ kind: 'placement', id, field: 'groupId', before: null, after: 'new0' })) }] }, state);
    return { input, make };
}

test('automatic evidence gate supports six divisions, embedded albums and source collections', () => {
    for (const division of ['video', 'music', 'sfx', 'image', 'texture', 'gif']) {
        const f = gateFixture(division, division === 'music' ? { album: 'Rain', artist: 'Artist' } : {});
        assert.equal(automaticProposals(f.make('Rain'), f.input).length, 1, division);
    }
    const source = gateFixture('music', { folder: '/source/Collection', name: 'Track' });
    assert.equal(automaticProposals(source.make('Collection'), source.input).length, 1);
});

test('automatic gate accepts descriptive tags but refuses invented identity, singleton and unrelated edits', () => {
    for (const division of ['video', 'image', 'gif', 'sfx', 'texture']) {
        const f = gateFixture(division, { name: 'item', tags: ['Rain', 'Invented Franchise'] });
        assert.equal(automaticProposals(f.make('Rain'), f.input).length, 1, division);
        assert.equal(automaticProposals(f.make('Invented Franchise'), f.input).length, 0, division);
        const p = f.make('Rain')[0];
        assert.equal(automaticProposals([{ ...p, changes: p.changes.slice(0, 1) }], f.input).length, 0);
        assert.equal(automaticProposals([{ ...p, changes: [...p.changes, { kind: 'group', id: 'unrelated', field: 'label', after: 'Rain' }] }], f.input).length, 0);
    }
    const music = gateFixture('music', { name: 'item', tags: ['Rain'] });
    assert.equal(automaticProposals(music.make('Rain'), music.input).length, 0);
});

test('missing consent blocks legacy discoveries, and provider changes require Start again', async () => {
    const w = world({ store: { organizationAuthorization: null } });
    await w.run.autoFile([w.key(w.added[0])]);
    assert.equal(w.run.status().reasons[0], 'authorization');
    assert.equal(w.groupOf(w.added[0]).value, null);
    w.run.start({ retry: true }); await w.run.whenIdle();
    assert.equal(w.groupOf(w.added[0]).value, 'g-ocean');
    w.values.aiProvider = 'changed';
    w.run.enqueue([w.key(w.added[1])]); await w.run.wake(); await w.run.whenIdle();
    assert.equal(w.run.status().reasons[0], 'authorization');
});

test('initial Start covers the inventory, retry excludes settled files, exceptions persist across reload', async () => {
    let calls = 0;
    const w = world({ answer: async () => { calls++; return '{"proposals":[]}'; } });
    w.run.start(); await w.run.whenIdle();
    assert.equal(w.run.status().total, 5);
    assert.equal(w.run.status().unchanged, 3);
    assert.equal(w.run.status().unresolved, 2);
    const restored = w.createRun();
    assert.equal(restored.status({ exceptions: true }).exceptions.length, 2);
    restored.start({ retry: true }); await restored.whenIdle();
    assert.equal(calls, 2);
    assert.equal(restored.status().total, 5);
});

test('Undo durably pauses pending work and holds the latest changed batch until explicit Resume', async () => {
    const w = world(); const key = w.key(w.added[0]);
    await w.run.autoFile([key]); w.org.undo(w.org.doc.revision);
    const run = w.createRun();
    assert.equal(run.status().state, 'paused');
    run.enqueue([key]); await run.whenIdle();
    assert.equal(w.groupOf(w.added[0]).value, null);
    run.start({ retry: true }); await run.whenIdle();
    assert.equal(w.groupOf(w.added[0]).value, 'g-ocean');
});

test('unavailable assets remain pending without deleting groups or work', async () => {
    const w = world(); const key = w.key(w.added[0]);
    fs.unlinkSync(w.added[0].path);
    await w.run.autoFile([key]);
    assert.equal(w.run.status().reasons[0], 'unavailable');
    assert.equal(w.run.status().pending, 1);
    assert.equal(w.org.doc.state.groups.length, 2);
});

test('pause checkpoints late answers, reuses them on Retry and settles spend once', async () => {
    let release, entered;
    const waiting = new Promise(resolve => { entered = resolve; });
    let calls = 0;
    const w = world({ answer: async function () { calls++; this.onUsage({ input: 7, output: 3 }); entered(); return new Promise(resolve => { release = resolve; }); } });
    const key = w.key(w.added[1]);
    w.run.enqueue([key]); await waiting;
    w.run.pause(); release('{"proposals":[]}'); await w.run.whenIdle();
    assert.equal(w.run.status().state, 'paused');
    const run = w.createRun(); run.start({ retry: true }); await run.whenIdle();
    assert.equal(calls, 1);
    assert.equal(run.status().unresolved, 1);
    assert.equal(w.values.aiSpend.calls, 1);
    assert.equal(w.values.aiSpend.input + w.values.aiSpend.output, 10);
});

test('unknown provider delivery blocks automatic retry and discloses possible extra cost', async () => {
    let calls = 0;
    const w = world({ answer: async () => { calls++; throw new Error('connection lost'); } });
    const key = w.key(w.added[1]); await w.run.autoFile([key]);
    assert.equal(w.run.status().reasons[0], 'request-unknown');
    const run = w.createRun(); await run.wake(); await run.whenIdle();
    assert.equal(calls, 1); assert.match(run.status().retryNotice, /extra cost/);
    run.start({ retry: true }); await run.whenIdle(); assert.equal(calls, 2);
});

for (const afterCommit of [false, true]) test(`candidate recovery ${afterCommit ? 'after' : 'before'} commit acknowledges once without paid replay`, async () => {
    const w = world(); const key = w.key(w.added[0]);
    const commit = w.org.commitCandidate.bind(w.org); let commits = 0;
    w.org.commitCandidate = (...args) => { commits++; if (afterCommit) commit(...args); throw new Error('simulated interruption'); };
    await w.run.autoFile([key]);
    const revision = w.org.doc.revision;
    const journal = new OrganizationJobs(path.join(w.dir, 'organization-jobs.json'));
    assert.ok(journal.doc.candidate);
    assert.equal(JSON.stringify(journal.doc.candidate).includes(w.added[0].path.replaceAll('\\', '\\\\')), false);
    w.org.commitCandidate = (...args) => { commits++; return commit(...args); };
    const restored = w.createRun(); await restored.wake(); await restored.whenIdle();
    assert.equal(w.groupOf(w.added[0]).value, 'g-ocean');
    assert.equal(commits, afterCommit ? 1 : 2);
    assert.equal(w.org.doc.revision, afterCommit ? revision : revision + 1);
    assert.equal(restored.status().processed, 1);
    assert.equal(new OrganizationJobs(path.join(w.dir, 'organization-jobs.json')).doc.candidate, null);
});

test('recovery never overwrites an intervening manual edit', async () => {
    const w = world(); const commit = w.org.commitCandidate.bind(w.org);
    w.org.commitCandidate = () => { throw new Error('interrupted'); };
    await w.run.autoFile([w.key(w.added[0])]);
    w.org.commitCandidate = commit;
    w.org.change(s => { s.groups.find(g => g.id === 'g-ocean').label = d('My edited ocean', 'manual'); });
    const revision = w.org.doc.revision;
    const run = w.createRun(); await run.wake(); await run.whenIdle();
    assert.equal(run.status().reasons[0], 'conflict');
    assert.equal(w.org.doc.revision, revision);
    assert.equal(w.groupOf(w.added[0]).value, null);
});

test('discovery during model latency follows the active batch and does not remain queued', async () => {
    let release, enter; const entered = new Promise(resolve => { enter = resolve; });
    const w = world({ answer: async () => { enter(); return new Promise(resolve => { release = resolve; }); } });
    w.run.enqueue([w.key(w.added[1])]); await entered;
    w.run.enqueue([w.key(w.added[0])]); release('{"proposals":[]}'); await w.run.whenIdle();
    assert.equal(w.groupOf(w.added[0]).value, 'g-ocean');
    assert.equal(w.run.status().pending, 0);
    assert.equal(w.run.status().processed, 2);
});

test('recovery with additional pending work reports partial and schedules the pending batch', async () => {
    const w = world({ answer: async () => '{"proposals":[]}' });
    const commit = w.org.commitCandidate.bind(w.org);
    w.org.commitCandidate = () => { throw new Error('interrupted'); };
    await w.run.autoFile([w.key(w.added[0])]);
    w.run.enqueue([w.key(w.added[1])]); w.org.commitCandidate = commit;
    const events = [], run = w.createRun({ statusTo: status => events.push(status) });
    await run.wake(); await run.whenIdle();
    assert.equal(run.status().pending, 0);
    assert.equal(run.status().processed, 2);
    assert.ok(events.some(s => s.state === 'partial' && s.pending === 1));
});

test('manual edits and changed files during model latency abort the automatic candidate', async () => {
    for (const manual of [false, true]) {
        let release, enter; const entered = new Promise(resolve => { enter = resolve; });
        const w = world({ answer: async () => { enter(); return new Promise(resolve => { release = resolve; }); } });
        w.run.enqueue([w.key(w.added[1])]); await entered;
        const revision = w.org.doc.revision;
        if (manual) { w.run.invalidate(); w.org.change(s => { s.groups[0].label = d('Hand edit', 'manual'); }); }
        else fs.appendFileSync(w.added[1].path, 'changed');
        release('{"proposals":[]}'); await w.run.whenIdle();
        assert.equal(w.run.status().reasons[0], 'conflict');
        assert.equal(w.org.doc.revision, revision + (manual ? 1 : 0));
        assert.equal(w.groupOf(w.added[1]).value, null);
    }
});

test('supported new sets commit once, preserve unrelated groups and deduplicate successful notifications', async () => {
    let calls = 0;
    const w = world({ answer: async text => {
        calls++; const listed = JSON.parse(text.slice(text.indexOf('{"files":')));
        return JSON.stringify({ proposals: [{ name: 'Rain', why: 'Shared source descriptions', evidence: listed.files.map(f => f.id),
            create: [{ token: 'new0', kind: 'group', division: 'video', role: 'set', label: 'Rain' }],
            changes: listed.files.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: f.groupId, after: 'new0' })) }] });
    } });
    const extra = [w.mk('rain', 'Rain 1.mp4'), w.mk('rain', 'Rain 2.mp4')];
    w.refresh([...w.old, ...w.added, ...extra]);
    const before = structuredClone(w.org.doc.state.groups), revision = w.org.doc.revision;
    await w.run.autoFile(extra.map(w.key));
    assert.equal(w.org.doc.revision, revision + 1);
    assert.equal(w.org.doc.state.groups.length, before.length + 1);
    assert.deepEqual(w.org.doc.state.groups.slice(0, before.length), before);
    assert.equal(w.run.status().changed, 2);
    w.run.enqueue(extra.map(w.key)); await w.run.whenIdle();
    assert.equal(calls, 1);
    assert.equal(w.org.doc.revision, revision + 1);
});

test('open advanced review holds durable work; dismiss wakes it without overriding explicit Pause', async () => {
    const w = world({ answer: async () => '{"proposals":[]}' });
    await w.run.preview({ scope: 'all' });
    w.run.enqueue([w.key(w.added[0])]); await w.run.whenIdle();
    assert.equal(w.groupOf(w.added[0]).value, null);
    w.run.cancel(); await w.run.whenIdle();
    assert.equal(w.groupOf(w.added[0]).value, 'g-ocean');
    await w.run.preview({ scope: 'all' }); w.run.pause();
    w.run.enqueue([w.key(w.added[1])]); w.run.cancel(); await w.run.whenIdle();
    assert.equal(w.run.status().state, 'paused');
    assert.equal(w.run.status().pending, 1);
});

test('grouping and global-review request checkpoints replay identically after interruption', async () => {
    const dir = tempDir(), assets = [];
    for (const album of ['Rain', 'Forest']) for (let i = 1; i <= 20; i++) {
        const file = path.join(dir, `${album}-${i}.mp3`); fs.writeFileSync(file, 'fixture');
        assets.push({ key: `${album}:${i}`, kind: 'audio', category: 'music', title: `Track ${i}`, author: 'Artist', album, localFile: file, source: 'fixture' });
    }
    const values = { aiProvider: 'fake', autoFileNew: true };
    const settings = { get: k => values[k], update: patch => Object.assign(values, patch) };
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json'), downloads: () => assets });
    org.refresh([], settings, [], () => {});
    let release, enter, grouping = 0, global = 0;
    const entered = new Promise(resolve => { enter = resolve; });
    const ai = { connection: () => ({}), AiClient: class { async ask(text) {
        if (text.startsWith('You are reviewing groups')) { global++; enter(); return new Promise(resolve => { release = resolve; }); }
        grouping++;
        const listed = JSON.parse(text.slice(text.indexOf('{"files":')));
        const by = new Map();
        for (const f of listed.files) { if (!by.has(f.album)) by.set(f.album, []); by.get(f.album).push(f); }
        return JSON.stringify({ proposals: [...by].map(([album, files], index) => ({ name: album, why: 'Embedded album', evidence: files.map(f => f.id),
            create: [{ token: `new${index}`, kind: 'group', role: 'set', division: 'music', label: album }],
            changes: files.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: null, after: `new${index}` })) })) });
    } } };
    const make = () => createOrganizeRun({ settings, organization: org, ai });
    const run = make(); run.start(); await Promise.race([entered, run.whenIdle()]); assert.equal(global, 1, JSON.stringify(run.status())); run.pause(); release('{"relations":[]}'); await run.whenIdle();
    assert.equal(org.doc.state.groups.length, 0);
    const retry = make(); retry.start({ retry: true }); await retry.whenIdle();
    assert.equal(grouping, 1); assert.equal(global, 1);
    assert.equal(org.doc.state.groups.length, 2);
    assert.equal(retry.status().changed, 40);
});

test('automatic identity gate also protects existing identity sets and ambiguous editions', () => {
    const f = gateFixture('gif', { name: 'item', tags: ['Invented Franchise'] });
    const proposal = f.make('Rain')[0];
    f.input.state.groups.push({ id: 'identity', division: 'gif', role: 'set', label: d('Invented Franchise', 'manual') });
    assert.equal(automaticProposals([{ ...proposal, create: [], changes: proposal.changes.map(c => ({ ...c, after: 'identity' })) }], f.input).length, 0);
    const music = gateFixture('music', { album: 'Album', artist: 'Artist', folder: '/Standard' });
    music.input.files[1].folder = '/Deluxe';
    assert.equal(automaticProposals(music.make('Album'), music.input).length, 0);
});

test('new album disc sections retain source evidence and remain inside the new album', () => {
    const f = gateFixture('music', { album: 'Album', artist: 'Artist', folder: '/Disc 1' });
    f.input.files.forEach(file => { file.disc = '1'; });
    const p = compile(f.input, { proposals: [{ name: 'Album', why: 'Embedded', evidence: ['a', 'b'], create: [
        { token: 'new0', kind: 'group', role: 'set', division: 'music', label: 'Album' },
        { token: 'new1', kind: 'section', groupId: 'new0', label: 'Disc 1' }],
        changes: ['a', 'b'].flatMap(id => [{ kind: 'placement', id, field: 'groupId', before: null, after: 'new0' }, { kind: 'placement', id, field: 'section', before: null, after: 'new1' }]) }] }, f.input.state);
    assert.equal(automaticProposals(p, f.input).length, 1);
    f.input.files[1].disc = '2';
    assert.equal(automaticProposals(p, f.input).length, 0);
});

test('mixed library commits supported sets in all six divisions through one automatic run', async () => {
    const dir = tempDir(), assets = [];
    for (const division of ['video', 'music', 'sfx', 'image', 'texture', 'gif']) for (let i = 1; i <= 2; i++) {
        const file = path.join(dir, `${division}-${i}.bin`); fs.writeFileSync(file, 'fixture');
        assets.push({ key: `${division}:${i}`, kind: ['music', 'sfx'].includes(division) ? 'audio' : ['gif', 'texture'].includes(division) ? 'image' : division,
            category: division, title: `Rain ${i}`, author: 'Artist', album: division === 'music' ? 'Rain' : '', localFile: file, source: 'fixture' });
    }
    const values = { aiProvider: 'fake' }, settings = { get: k => values[k], update: p => Object.assign(values, p) };
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json'), downloads: () => assets }); org.refresh([], settings, [], () => {});
    const revision = org.doc.revision;
    const ai = { connection: () => ({}), AiClient: class { async ask(text) {
        const listed = JSON.parse(text.slice(text.indexOf('{"files":'))), division = listed.files[0].division;
        return JSON.stringify({ proposals: [{ name: 'Rain', why: 'Shared evidence', evidence: listed.files.map(f => f.id),
            create: [{ token: 'new0', kind: 'group', role: 'set', division, label: 'Rain' }],
            changes: listed.files.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', before: null, after: 'new0' })) }] });
    } } };
    const run = createOrganizeRun({ settings, organization: org, ai }); run.start(); await run.whenIdle();
    assert.equal(org.doc.revision, revision + 1);
    assert.deepEqual(org.doc.state.groups.map(g => g.division).sort(), ['gif', 'image', 'music', 'sfx', 'texture', 'video']);
    assert.equal(run.status().changed, 12);
    assert.equal(run.status().state, 'completed');
    assert.equal(run.status().tagging, 'unavailable');
    assert.ok(assets.every(a => fs.readFileSync(a.localFile, 'utf8') === 'fixture'));
});
