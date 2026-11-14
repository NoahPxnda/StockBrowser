const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { createOrganizeRun } = require('../plugin/core/organizerun');
const { clearScope } = require('../plugin/core/organizationproposals');

// Music albums: [title, artist, [tag per track]] -> real temp files, a real organization store, mocked tags and AI.
function fixture(albums, { choose = c => c.map(x => x.token), values = {} } = {}) {
    const dir = tempDir();
    const root = path.join(dir, 'music');
    const tags = new Map(), files = [], groups = [];
    for (const [title, artist, trackTags] of albums) {
        const dirOf = path.join(root, title.replace(/\W/g, '_'));
        fs.mkdirSync(dirOf, { recursive: true });
        const mine = trackTags.map((tag, i) => {
            const full = path.join(dirOf, `t${i}.mp3`);
            fs.writeFileSync(full, `${title}${i}`);
            tags.set(full, tag);
            return { path: full, top: root, root, name: `t${i}.mp3`, rel: `${title}/t${i}.mp3`, kind: 'audio' };
        });
        files.push(...mine);
        groups.push({ type: 'album', title, artist, kind: 'audio', dir: dirOf, top: root, files: mine });
    }
    const settings = { get: key => ({ aiProvider: 'fixture', localFolders: [root], folderTypes: { [root]: 'music' }, groupOverrides: {}, coverOverrides: {}, ...values })[key], update: () => {} };
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    org.refresh(files, settings, groups, f => folders.asset(f, 'music'));
    const prompts = [];
    const run = createOrganizeRun({ settings, organization: org, readMetadata: async p => tags.get(p) || null,
        ai: { connection: () => ({}), AiClient: class { async ask(prompt) {
            prompts.push(prompt);
            const { candidates } = JSON.parse(prompt.slice(prompt.indexOf('{"candidates":')));
            return JSON.stringify({ picks: choose(candidates) });
        } } } });
    return { dir, files, org, run, prompts, tags };
}
const both = (album, artist) => ({ album, album_artist: artist });
const groupOf = (org, title) => org.doc.state.groups.find(g => g.label.value === title);

test('unanimous embedded album and album artist correct a source label; acceptance and undo are exact', async () => {
    const f = fixture([['Wrong Folder Name', '', [both('Real Album', 'Real Artist'), both('Real Album', 'Real Artist')]]]);
    const before = structuredClone(f.org.doc.state);
    const bytes = f.files.map(x => fs.readFileSync(x.path));
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    assert.equal(plan.proposals.length, 1);
    assert.equal(plan.proposals[0].status, 'changed');
    assert.deepEqual(f.org.doc.state, before, 'preview does not mutate');
    f.run.apply({ id: plan.id, picks: [{ id: plan.proposals[0].id }] });
    const g = f.org.doc.state.groups.find(x => x.label.value === 'Real Album');
    assert.equal(g.label.origin, 'manual');
    assert.deepEqual(g.metadata, { origin: 'manual', value: { ...before.groups[0].metadata.value, artist: 'Real Artist' } });
    assert.equal(g.enrichment.origin, 'ai');
    assert.equal(g.enrichment.value.fields.title.supporting, 2);
    assert.equal(g.enrichment.value.fields.artist.value, 'Real Artist');
    assert.match(g.enrichment.value.memberHash, /^[0-9a-f]{64}$/);
    assert.deepEqual(f.files.map(x => fs.readFileSync(x.path)), bytes, 'media untouched');
    const reopened = new LibraryOrganization({ file: f.org.store.file });
    assert.deepEqual(reopened.current().state.groups.find(x => x.id === g.id), g);
    f.org.doc = f.org.store.undo(f.org.doc.revision);
    assert.deepEqual(f.org.doc.state, before);
});

test('already-correct, missing, conflicting and track-artist-only tags stay unresolved with no AI call', async () => {
    const f = fixture([
        ['Same', 'Artist', [both('Same', 'Artist'), both('Same', 'Artist')]],
        ['Missing', '', [both('Missing X', 'A'), { artist: 'Only Track' }]],
        ['Conflict', '', [both('One', 'A'), both('Two', 'B')]],
        ['Track', '', [{ album: 'Track', artist: 'T' }, { album: 'Track', artist: 'T' }]],
    ]);
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    assert.equal(plan.proposals.length, 0);
    assert.equal(f.prompts.length, 0);
    assert.equal(plan.outcomes.unchanged, 2); // Same, and Track (title agrees; track artists never set an album artist)
    assert.equal(plan.outcomes.uncertain, 2); // Missing, Conflict
});

test('manual metadata decision and manual label are protected, even a blank artist', async () => {
    const f = fixture([['Mine', '', [both('Theirs', 'Someone'), both('Theirs', 'Someone')]]]);
    const g = f.org.doc.state.groups[0];
    f.org.change(s => { s.groups[0].label = { value: 'Mine', origin: 'manual' }; s.groups[0].metadata = { value: { ...g.metadata.value, artist: '' }, origin: 'manual' }; });
    const snapshot = structuredClone(f.org.doc.state);
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    assert.equal(plan.proposals.length, 0);
    assert.deepEqual(f.org.doc.state, snapshot);
});

test('AI may pick only host-listed tokens; invented or duplicate tokens fail the review', async () => {
    const bad = fixture([['A', '', [both('Real', 'R'), both('Real', 'R')]]], { choose: () => ['c999'] });
    await assert.rejects(bad.run.preview({ mode: 'enrich', scope: 'music' }), /unknown|invalid/i);
    const dup = fixture([['A', '', [both('Real', 'R'), both('Real', 'R')]]], { choose: c => [c[0].token, c[0].token] });
    await assert.rejects(dup.run.preview({ mode: 'enrich', scope: 'music' }), /unknown|invalid|duplicate/i);
    const none = fixture([['A', '', [both('Real', 'R'), both('Real', 'R')]]], { choose: () => [] });
    assert.equal((await none.run.preview({ mode: 'enrich', scope: 'music' })).proposals.length, 0);
});

test('albums over the member limit are skipped whole, never sampled', async () => {
    const f = fixture([['Big', '', Array.from({ length: 201 }, () => both('Real', 'R'))]]);
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    assert.equal(plan.proposals.length, 0);
    assert.equal(plan.outcomes.skipped, 1);
    assert.equal(f.prompts.length, 0);
});

test('same-path file drift after review invalidates acceptance', async () => {
    const f = fixture([['A', '', [both('Real', 'R'), both('Real', 'R')]]]);
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    fs.writeFileSync(f.files[0].path, 'replaced with different bytes');
    assert.throws(() => f.run.apply({ id: plan.id, picks: [{ id: plan.proposals[0].id }] }), /changed/i);
    assert.equal(groupOf(f.org, 'A') !== undefined, true);
});

test('a stale organization revision invalidates acceptance', async () => {
    const f = fixture([['A', '', [both('Real', 'R'), both('Real', 'R')]]]);
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    f.org.change(s => { s.groups[0].aliases = { value: ['x'], origin: 'manual' }; });
    assert.throws(() => f.run.apply({ id: plan.id, picks: [{ id: plan.proposals[0].id }] }), /stale|revision/i);
});

test('partial acceptance applies only the selected albums', async () => {
    const f = fixture([['A', '', [both('Real A', 'R'), both('Real A', 'R')]], ['B', '', [both('Real B', 'R'), both('Real B', 'R')]]]);
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    const first = plan.proposals.find(p => p.name === 'A');
    f.run.apply({ id: plan.id, picks: [{ id: first.id }] });
    assert.ok(groupOf(f.org, 'Real A'));
    assert.ok(groupOf(f.org, 'B'));
});

test('reset and rebuild keep accepted enrichment and its owning group', async () => {
    const f = fixture([['A', '', [both('Real', 'R'), both('Real', 'R')]]]);
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    f.run.apply({ id: plan.id, picks: [{ id: plan.proposals[0].id }] });
    const input = f.org.proposalInput('music', null, 'rebuild');
    for (const mode of ['rebuild', 'remove']) {
        const next = clearScope(f.org.doc.state, input, { mode, includeProtected: true });
        const g = next.groups.find(x => x.label.value === 'Real');
        assert.ok(g?.enrichment, mode);
        assert.equal(g.metadata.value.artist, 'R', mode);
    }
});

test('malformed persisted provenance fails validation and leaves the store untouched', async () => {
    const f = fixture([['A', '', [both('Real', 'R'), both('Real', 'R')]]]);
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    f.run.apply({ id: plan.id, picks: [{ id: plan.proposals[0].id }] });
    const doc = JSON.parse(fs.readFileSync(f.org.store.file, 'utf8'));
    doc.state.groups[0].enrichment.value.fields.title.source = 'web';
    const bytes = JSON.stringify(doc);
    fs.writeFileSync(f.org.store.file, bytes);
    assert.throws(() => new LibraryOrganization({ file: f.org.store.file }).current(), /Invalid organization/);
    assert.equal(fs.readFileSync(f.org.store.file, 'utf8'), bytes);
});
