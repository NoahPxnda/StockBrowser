const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./helpers');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { createOrganizeRun } = require('../plugin/core/organizerun');
const id = n => `11111111-2222-3333-4444-${String(n).padStart(12, '0')}`;
const d = (value, origin = 'source') => ({ value, origin });

function fixture({ count = 21, protectedKey, online = true, covers = null, searchState = 'completed', inspectAudio, lookup } = {}) {
    const dir = tempDir(), assets = Array.from({ length: count }, (_, i) => {
        const file = path.join(dir, `${String(i + 1).padStart(2, '0')} Local.mp3`);
        fs.writeFileSync(file, `track ${i}`);
        return { key: `a${i}`, source: 'local', kind: 'audio', division: 'music', path: file };
    });
    const state = { assets, groups: [
        { id: 'parent', division: 'music', role: 'umbrella', label: d('Franchise') },
        { id: 'g', division: 'music', role: 'set', parent: d('parent'), label: d('My collection', 'manual'), metadata: d({ tags: ['mine'], cover: 'personal' }, 'manual') }
    ], sections: [], placements: assets.map(a => ({ assetKey: a.key, groupId: d('g', a.key === protectedKey ? 'manual' : 'source') })), exclusions: [], pending: [] };
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    org.store.write({ schemaVersion: 1, revision: 0, state, undo: null, migration: { version: 1, original: {}, groupIds: {} } });
    org.inventory = new Map(assets.map(a => [a.key, { ...a, title: path.basename(a.path) }]));
    const release = n => ({ releaseId: id(n), releaseGroupId: id(9), title: 'Recognized album', tracks: Array.from({ length: 16 }, (_, i) => ({ disc: 1, track: i + 1, title: 'Other spelling', duration: 121 + i, recordingId: id(100 + i), artists: [], composers: [], workIds: [] })), artwork: [], artworkState: 'completed' });
    const releases = [release(1), release(2)];
    let lookups = 0;
    const run = createOrganizeRun({ organization: org, settings: { get: key => ({ albumOnlineMatching: online })[key] }, covers,
        readMetadata: async file => ({ disc: '1', track: String(Number(path.basename(file).slice(0, 2))) }),
        inspectAudio: inspectAudio || (async file => ({ state: 'measured', duration: 120 + Number(path.basename(file).slice(0, 2)) })),
        lookupReleases: async (...args) => { lookups++; return lookup ? lookup(...args) : { searchState, releases }; } });
    return { org, run, releases, assets, get lookups() { return lookups; } };
}

test('public review accepts an exact 16/21 split once, persists through rescan and undoes exactly', async () => {
    const f = fixture(), before = structuredClone(f.org.current().state);
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    assert.deepEqual(f.org.current().state, before);
    const unit = plan.proposals.find(p => p.type === 'album-review');
    assert.equal(unit.candidates.length, 2);
    assert.equal(unit.candidates[0].supported.length, 16);
    assert.equal(unit.candidates[0].unsupported.length, 5);
    await f.run.apply({ id: plan.id, picks: [{ id: unit.id, action: 'accept', candidateToken: unit.candidates[0].token, split: true, fields: ['identity'] }] });
    const after = f.org.current();
    assert.equal(after.revision, 1);
    const album = after.state.groups.find(g => g.albumIdentity);
    assert.equal(album.parent.value, 'parent');
    assert.equal(album.albumIdentity.value.memberKeys.length, 16);
    assert.equal(album.albumEdition, undefined);
    assert.equal(after.state.placements.filter(p => p.groupId.value === 'g').length, 5);
    assert.deepEqual(after.state.groups.find(g => g.id === 'g'), before.groups[1]);
    assert.deepEqual(new LibraryOrganization({ file: f.org.store.file }).current().state, after.state);
    f.org.store.reconcile({ inventory: f.assets, groups: [], groupOverrides: {}, coverOverrides: {} });
    assert.deepEqual(f.org.current().state, after.state);
    assert.deepEqual(f.org.store.undo(f.org.current().revision).state, before);
});

const preview = async f => {
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    return { plan, unit: plan.proposals.find(p => p.type === 'album-review') };
};
const accept = (f, plan, unit, extra = {}) => f.run.apply({ id: plan.id, picks: [{ id: unit.id, action: 'accept', candidateToken: unit.candidates[0].token, split: unit.files.length > unit.candidates[0].supported.length, fields: ['identity'], ...extra }] });

test('protected placement refuses the whole subset and preserves the undo snapshot', async () => {
    const f = fixture({ protectedKey: 'a7' }), before = structuredClone(f.org.current());
    const { plan, unit } = await preview(f);
    await assert.rejects(accept(f, plan, unit), /protected placement/);
    assert.deepEqual(f.org.current(), before);
});

test('forged, duplicate, contradictory and unsupported selections cannot write', async () => {
    const f = fixture(), { plan, unit } = await preview(f), before = structuredClone(f.org.current());
    for (const extra of [{ split: false }, { fields: ['identity', 'identity'] }, { candidateToken: 'forged' },
        { fields: ['identity'], memberKeys: ['a20'] }, { releaseGroupId: id(9) }, { fields: ['artwork'], confirmAlbumArt: true }, { fields: [] }]) {
        await assert.rejects(async () => accept(f, plan, unit, extra));
        assert.deepEqual(f.org.current(), before);
    }
    const pick = { id: unit.id, action: 'accept', candidateToken: unit.candidates[0].token, split: true, fields: ['identity'] };
    await assert.rejects(async () => f.run.apply({ id: plan.id, picks: [pick, pick] }), /duplicate/);
});

test('closing or cancelling has no durable effect and stale tokens fail after a save', async () => {
    const f = fixture(), before = structuredClone(f.org.current());
    const first = await preview(f); f.run.cancel();
    assert.deepEqual(f.org.current(), before);
    await assert.rejects(async () => accept(f, first.plan, first.unit), /out of date/);
    const { plan, unit } = await preview(f);
    await accept(f, plan, unit);
    await assert.rejects(async () => accept(f, plan, unit), /out of date/);
});

test('identity consensus leaves edition unresolved and independently chosen credits stay on recordings', async () => {
    const f = fixture({ count: 16 });
    f.releases[0].tracks[0].artists = [{ id: id(81), name: 'Track performer' }];
    const { plan, unit } = await preview(f);
    assert.ok(unit.consensusToken);
    await assert.rejects(async () => accept(f, plan, unit, { candidateToken: unit.consensusToken, fields: ['identity', 'edition'] }), /edition-specific/);
    await accept(f, plan, unit, { fields: ['identity', 'credits'] });
    const state = f.org.current().state, group = state.groups.find(g => g.id === 'g');
    assert.equal(group.albumEdition, undefined);
    assert.equal(group.metadata.value.artist, undefined);
    assert.equal(state.assets[0].recordingCredits.value.artists[0].name, 'Track performer');
    assert.equal(group.label.value, 'My collection');
});

function artFixture(options = {}) {
    let valid = true, choice, stages = 0, onStage = null;
    const blob = 'a'.repeat(64) + '.jpg';
    const covers = { manual: () => choice, verify: () => valid, preview: () => 'data:image/jpeg;base64,fixture',
        stage: async () => { stages++; if (onStage) await onStage(); return valid ? { blob } : { reason: 'retry' }; } };
    const f = fixture({ count: 16, ...options, covers });
    f.releases[0].artwork = [{ imageId: '42', front: true, approved: true, types: ['Front', 'Blu-ray'], comment: 'Packaging' }];
    return { ...f, covers, set valid(v) { valid = v; }, set manual(v) { choice = v; }, set onStage(v) { onStage = v; }, get stages() { return stages; } };
}

test('approved front packaging remains unconfirmed; explicit identity and artwork commit once and undo exactly', async () => {
    const f = artFixture(), before = structuredClone(f.org.current().state), { plan, unit } = await preview(f);
    const art = unit.candidates[0].artwork[0];
    assert.equal(art.suitability, 'unreviewed');
    assert.equal(art.front, true);
    await assert.rejects(accept(f, plan, unit, { fields: ['identity', 'artwork'], artworkToken: art.token }), /explicitly confirm/);
    assert.deepEqual(f.org.current().state, before);
    await accept(f, plan, unit, { fields: ['identity', 'artwork'], artworkToken: art.token, confirmAlbumArt: true });
    const doc = f.org.current(), g = doc.state.groups.find(g => g.id === 'g');
    assert.equal(doc.revision, 1);
    assert.equal(g.albumArtwork.value.suitability, 'album-art');
    assert.equal(g.albumArtwork.value.imageId, '42');
    assert.equal(g.albumEdition, undefined);
    assert.deepEqual(f.org.store.undo(doc.revision).state, before);
});

test('image rejection is durable and scoped; identity, all-art and edition remain independently available', async () => {
    const f = artFixture(), before = structuredClone(f.org.current().state), { plan, unit } = await preview(f);
    const token = unit.rejections.find(r => r.label.startsWith('Reject this image')).token;
    await f.run.apply({ id: plan.id, picks: [{ id: unit.id, action: 'reject', rejectionToken: token }] });
    const rejected = f.org.current().state.groups.find(g => g.id === 'g');
    assert.equal(rejected.albumRejections.value[0].kind, 'artwork-image');
    assert.equal(rejected.albumIdentity, undefined);
    const reopened = await preview(f);
    assert.notEqual(reopened.unit.candidates[0].token, unit.candidates[0].token);
    assert.equal(reopened.unit.candidates[0].artwork[0].rejected, true);
    assert.equal(reopened.unit.candidates[0].identityRejected, false);
    assert.equal(reopened.unit.candidates[0].editionRejected, false);
    assert.ok(reopened.unit.rejections.some(r => r.label.startsWith('Reject all album art')));
    assert.deepEqual(f.org.store.undo(f.org.current().revision).state, before);
});

test('rejection kinds remain independent across new review tokens', async () => {
    for (const [prefix, expected] of [['Reject album identity', 'release-group'], ['Reject edition', 'edition'], ['Reject recording', 'recording'],
        ['Reject placement', 'placement'], ['Reject label', 'label'], ['Reject all album art', 'album-art']]) {
        const f = artFixture(), { plan, unit } = await preview(f);
        await f.run.apply({ id: plan.id, picks: [{ id: unit.id, action: 'reject', rejectionToken: unit.rejections.find(r => r.label.startsWith(prefix)).token }] });
        const next = await preview(f), group = f.org.current().state.groups.find(g => g.id === 'g');
        assert.equal(group.albumRejections.value.length, 1);
        assert.equal(group.albumRejections.value[0].kind, expected);
        assert.equal(next.unit.candidates[0].identityRejected, expected === 'release-group');
        assert.equal(next.unit.candidates[0].editionRejected, expected === 'edition');
        assert.equal(next.unit.candidates[0].artwork[0].rejected, expected === 'album-art');
    }
});

test('manual, inherited and cleared covers win; missing/altered bytes and failed stage leave all fields untouched', async () => {
    for (const change of [f => { f.manual = null; }, f => { f.manual = 'manual.jpg'; }, f => { f.valid = false; },
        f => { f.onStage = () => { f.valid = false; }; }]) {
        const f = artFixture(), { plan, unit } = await preview(f), before = structuredClone(f.org.current());
        change(f);
        await assert.rejects(accept(f, plan, unit, { fields: ['identity', 'artwork'], artworkToken: unit.candidates[0].artwork[0].token, confirmAlbumArt: true }), /cover|picture|staging/i);
        assert.deepEqual(f.org.current(), before);
        await accept(f, plan, unit);
        assert.ok(f.org.current().state.groups.find(g => g.id === 'g').albumIdentity);
    }
});

test('staging keeps exclusive ownership, observes cancellation and preserves the store', async () => {
    const f = artFixture(), { plan, unit } = await preview(f), before = structuredClone(f.org.current());
    f.onStage = () => { f.run.cancel(); };
    await assert.rejects(accept(f, plan, unit, { fields: ['identity', 'artwork'], artworkToken: unit.candidates[0].artwork[0].token, confirmAlbumArt: true }), /cancel|out of date/i);
    assert.deepEqual(f.org.current(), before);
});

test('revision, inventory and media drift reject before committing', async () => {
    for (const change of [f => f.org.change(s => { s.groups[0].label = d('Updated', 'manual'); }),
        f => f.org.inventory.delete('a0'), f => fs.appendFileSync(f.assets[0].path, 'changed')]) {
        const f = fixture(), { plan, unit } = await preview(f); change(f);
        const before = structuredClone(f.org.current());
        await assert.rejects(accept(f, plan, unit), /revision|inventory|files changed/i);
        assert.deepEqual(f.org.current(), before);
    }
});

test('no default online lookup, no negative decision from incomplete searches, and no invented release group', async () => {
    const off = fixture({ online: false });
    await assert.rejects(preview(off), /Enable online|connect/i);
    assert.equal(off.lookups, 0);
    const incomplete = fixture({ searchState: 'incomplete' }), { unit } = await preview(incomplete);
    assert.equal(unit.searchState, 'incomplete');
    assert.deepEqual(unit.rejections, []);
    assert.equal(incomplete.org.current().undo, null);
    const unknown = fixture(); unknown.releases.forEach(r => { delete r.releaseGroupId; });
    const missing = await preview(unknown);
    await assert.rejects(accept(unknown, missing.plan, missing.unit), /identity evidence/);
});

test('personal decisions survive reset/rebuild, incompatible merge refuses and scoped reset is independently undoable', async () => {
    const { clearScope } = require('../plugin/core/organizationproposals');
    const f = fixture({ count: 16 }), { plan, unit } = await preview(f);
    await accept(f, plan, unit, { fields: ['identity', 'edition', 'credits'] });
    const before = structuredClone(f.org.current().state), input = f.org.proposalInput('music');
    for (const mode of ['rebuild', 'remove']) {
        const reset = clearScope(before, input, { mode, includeProtected: true });
        assert.deepEqual(reset.groups.find(g => g.id === 'g'), before.groups.find(g => g.id === 'g'));
        assert.deepEqual(reset.placements, before.placements);
        assert.deepEqual(reset.assets, before.assets);
    }
    f.org.change(s => { s.groups.push({ id: 'other', division: 'music', role: 'set', label: d('Other') }); });
    assert.throws(() => f.org.merge('g', 'other', f.org.current().revision), /confirm/);
    const next = await preview(f), snapshot = structuredClone(f.org.current().state);
    const resets = next.unit.resets.filter(r => ['albumIdentity', 'albumEdition'].includes(r.field)).map(r => r.token);
    await assert.rejects(async () => f.run.apply({ id: next.plan.id, picks: [{ id: next.unit.id, action: 'reset-decisions', resetTokens: resets, confirmReset: false }] }), /Confirm/);
    await f.run.apply({ id: next.plan.id, picks: [{ id: next.unit.id, action: 'reset-decisions', resetTokens: resets, confirmReset: true }] });
    assert.equal(f.org.current().state.groups.find(g => g.id === 'g').albumIdentity, undefined);
    assert.ok(f.org.current().state.assets[0].recordingCredits);
    assert.deepEqual(f.org.store.undo(f.org.current().revision).state, snapshot);
});

test('optional decision records validate strictly in current and undo state; legacy absence is unchanged', async () => {
    const f = artFixture(), { plan, unit } = await preview(f);
    const legacy = structuredClone(f.org.current());
    await accept(f, plan, unit, { fields: ['identity', 'edition', 'credits', 'artwork'], artworkToken: unit.candidates[0].artwork[0].token, confirmAlbumArt: true });
    const { validateState, enforceOrigin } = require('../plugin/core/organization');
    const doc = f.org.current(), original = doc.state;
    for (const mutate of [
        g => { g.albumIdentity.value.version = 2; }, g => { g.albumIdentity.value.releaseGroupId = 'forged'; },
        g => { g.albumIdentity.value.memberHash = 'a'.repeat(64); }, g => { g.albumIdentity.value.memberKeys.push('a0'); },
        g => { g.albumIdentity.value.memberKeys = ['not-in-library']; }, g => { g.albumIdentity.value.extra = true; },
        g => { g.albumEdition.value.releaseId = 'x'; }, g => { g.albumArtwork.value.imageId = '../42'; },
        g => { g.albumArtwork.value.blob = '../picture.jpg'; }, g => { g.albumArtwork.value.suitability = 'front'; },
        g => { g.albumArtwork.value.releaseId = id(89); }, g => { g.albumIdentity.origin = 'ai'; },
        g => { delete g.albumIdentity; }, g => { g.division = 'sfx'; },
    ]) {
        const state = structuredClone(original); mutate(state.groups.find(g => g.id === 'g'));
        assert.throws(() => validateState(state), /Invalid organization/);
    }
    for (const mutate of [c => { c.version = 2; }, c => { c.recordingId = 'x'; }, c => { c.workIds = ['x']; },
        c => { c.artists = [{ id: id(5), name: '' }]; }, c => { c.extra = true; }]) {
        const state = structuredClone(original); mutate(state.assets[0].recordingCredits.value);
        assert.throws(() => validateState(state), /Invalid organization/);
    }
    const modified = structuredClone(original); delete modified.groups.find(g => g.id === 'g').albumArtwork;
    assert.throws(() => enforceOrigin(original, modified, 'ai'), /protected groups.albumArtwork/);
    assert.deepEqual(validateState(legacy.state), legacy.state);
    const file = path.join(path.dirname(f.org.store.file), 'old-undo.json');
    fs.writeFileSync(file, JSON.stringify({ ...doc, undo: legacy.state }));
    const reopened = new LibraryOrganization({ file });
    assert.deepEqual(reopened.store.undo(reopened.current().revision).state, legacy.state);
});

test('malformed rejection targets and overflow refuse instead of discarding personal records', async () => {
    const { validateState } = require('../plugin/core/organization');
    const f = fixture({ count: 16 }), { plan, unit } = await preview(f);
    await f.run.apply({ id: plan.id, picks: [{ id: unit.id, action: 'reject', rejectionToken: unit.rejections.find(r => r.label.startsWith('Reject edition')).token }] });
    const original = f.org.current().state;
    for (const mutate of [r => { r.kind = 'unknown'; }, r => { r.version = 2; }, r => { r.target = { releaseId: 'x' }; },
        r => { r.target.extra = true; }, r => { r.memberHash = 'x'; }, r => { r.target = { assetKey: 'a0', groupId: 'parent' }; r.kind = 'placement'; }]) {
        const state = structuredClone(original); mutate(state.groups.find(g => g.id === 'g').albumRejections.value[0]);
        assert.throws(() => validateState(state), /album rejections/);
    }
    f.org.change(s => {
        const list = s.groups.find(g => g.id === 'g').albumRejections.value, first = list[0];
        for (let n = 1; n < 200; n++) list.push({ ...first, target: { releaseId: id(500 + n) } });
    });
    const next = await preview(f), before = structuredClone(f.org.current());
    await assert.rejects(f.run.apply({ id: next.plan.id, picks: [{ id: next.unit.id, action: 'reject', rejectionToken: next.unit.rejections[0].token }] }), /limit reached/);
    assert.deepEqual(f.org.current(), before);
});

test('recording credits can be selected without accepting album identity or edition', async () => {
    const f = fixture({ count: 16 }), { plan, unit } = await preview(f);
    await accept(f, plan, unit, { fields: ['credits'] });
    assert.ok(f.org.current().state.assets[0].recordingCredits);
    assert.equal(f.org.current().state.groups.find(g => g.id === 'g').albumIdentity, undefined);
});

test('failed store commit leaves review retryable and cannot partially save identity or artwork', async () => {
    const f = artFixture(), { plan, unit } = await preview(f), before = structuredClone(f.org.current());
    const write = f.org.store.write;
    f.org.store.write = () => { throw Error('disk full'); };
    await assert.rejects(accept(f, plan, unit, { fields: ['identity', 'artwork'], artworkToken: unit.candidates[0].artwork[0].token, confirmAlbumArt: true }), /disk full/);
    assert.deepEqual(f.org.current(), before);
    f.org.store.write = write;
    await accept(f, plan, unit);
    assert.equal(f.org.current().revision, 1);
});

test('rejection follows its exact member scope through a split and resetting that record preserves other decisions', async () => {
    const f = artFixture({ count: 21 }), first = await preview(f);
    await f.run.apply({ id: first.plan.id, picks: [{ id: first.unit.id, action: 'reject', rejectionToken: first.unit.rejections.find(r => r.label.startsWith('Reject this image')).token }] });
    const second = await preview(f);
    await accept(f, second.plan, second.unit);
    const album = f.org.current().state.groups.find(g => g.albumIdentity);
    const next = await preview(f), unit = next.plan.proposals.find(p => p.name === album.label.value);
    assert.equal(unit.candidates[0].artwork[0].rejected, true, 'scope survives owner/placement changes');
    const reset = unit.resets.find(r => r.kind === 'artwork-image');
    assert.ok(reset, 'the exact retained record can be reset from its current membership review');
    const before = structuredClone(f.org.current().state);
    await f.run.apply({ id: next.plan.id, picks: [{ id: unit.id, action: 'reset-decisions', resetTokens: [reset.token], confirmReset: true }] });
    assert.deepEqual(f.org.current().state.groups.find(g => g.id === album.id).albumIdentity, album.albumIdentity);
    assert.equal(f.org.current().state.groups.find(g => g.id === 'g').albumRejections, undefined);
    assert.deepEqual(f.org.store.undo(f.org.current().revision).state, before);
});

test('retained identity never silently extends to a changed membership and offline reset requires no media lookup', async () => {
    const f = fixture({ count: 16 }), { plan, unit } = await preview(f);
    await accept(f, plan, unit);
    f.org.change(s => {
        s.assets.push({ key: 'new', source: 'local', kind: 'audio', division: 'music', path: f.assets[0].path });
        s.placements.push({ assetKey: 'new', groupId: d('g') });
    });
    const identity = structuredClone(f.org.current().state.groups.find(g => g.id === 'g').albumIdentity);
    const offline = createOrganizeRun({ organization: f.org, settings: { get: () => undefined }, lookupReleases: () => { throw Error('must not query'); },
        readMetadata: () => { throw Error('must not read'); } });
    const local = await offline.preview({ mode: 'enrich', scope: 'music' }), u = local.proposals[0];
    assert.equal(u.decisions.find(d => d.field === 'albumIdentity').previousMembership, true);
    assert.deepEqual(f.org.current().state.groups.find(g => g.id === 'g').albumIdentity, identity);
    await offline.apply({ id: local.id, picks: [{ id: u.id, action: 'reset-decisions', resetTokens: u.resets.filter(r => r.field === 'albumIdentity').map(r => r.token), confirmReset: true }] });
    assert.equal(f.org.current().state.groups.find(g => g.id === 'g').albumIdentity, undefined);
    assert.equal(f.lookups, 1);
});

test('saved placement and label rejections block their exact proposal scope without rejecting other names', async () => {
    const { compile } = require('../plugin/core/organizationproposals');
    const f = fixture({ count: 16 }), first = await preview(f);
    await f.run.apply({ id: first.plan.id, picks: [{ id: first.unit.id, action: 'reject', rejectionToken: first.unit.rejections.find(r => r.label.startsWith('Reject label')).token }] });
    f.org.change(s => { s.groups.find(g => g.id === 'g').label = d('Source collection'); });
    const input = f.org.proposalInput('music'), evidence = f.assets.map(a => a.key);
    const proposal = name => ({ proposals: [{ name, create: [], changes: [{ kind: 'group', id: 'g', field: 'label', before: 'Source collection', after: name }], evidence }] });
    assert.throws(() => compile(input, proposal('Recognized album'), input.state), /saved scoped rejection/);
    assert.equal(compile(input, proposal('Useful descriptive label'), input.state).length, 1);
    const second = await preview(f);
    await f.run.apply({ id: second.plan.id, picks: [{ id: second.unit.id, action: 'reject', rejectionToken: second.unit.rejections.find(r => r.label.startsWith('Reject placement')).token }] });
    f.org.change(s => { s.placements[0].groupId = d(null); });
    const next = f.org.proposalInput('music');
    assert.throws(() => compile(next, { proposals: [{ name: 'Move back', create: [], evidence,
        changes: [{ kind: 'placement', id: 'a0', field: 'groupId', before: null, after: 'g' }] }] }, next.state), /saved scoped rejection/);
});

test('catalog identity and independent embedded title share one commit and exact undo', async () => {
    const f = fixture({ count: 16 });
    f.org.current();
    f.org.change(s => { s.groups.find(g => g.id === 'g').label = d('Folder name'); });
    const before = structuredClone(f.org.current()), run = createOrganizeRun({ organization: f.org,
        settings: { get: k => ({ albumOnlineMatching: true, aiProvider: 'fixture' })[k] },
        readMetadata: async file => ({ album: 'Embedded title', album_artist: 'Album artist', disc: '1', track: String(Number(path.basename(file).slice(0, 2))) }),
        inspectAudio: async file => ({ state: 'measured', duration: 120 + Number(path.basename(file).slice(0, 2)) }),
        lookupReleases: async () => ({ searchState: 'completed', releases: f.releases }),
        ai: { connection: () => ({}), AiClient: class { async ask(prompt) {
            return JSON.stringify({ picks: JSON.parse(prompt.slice(prompt.indexOf('{"candidates":'))).candidates.filter(c => c.field === 'title').map(c => c.token) });
        } } } });
    const p = await run.preview({ mode: 'enrich', scope: 'music' }), album = p.proposals.find(p => p.type === 'album-review'), embedded = p.proposals.find(p => p.type === 'proposal');
    await run.apply({ id: p.id, picks: [{ id: album.id, action: 'accept', candidateToken: album.candidates[0].token, split: false, fields: ['identity'] }, { id: embedded.id, fields: ['title'] }] });
    const after = f.org.current(), g = after.state.groups.find(g => g.id === 'g');
    assert.equal(after.revision, before.revision + 1);
    assert.equal(g.label.value, 'Embedded title');
    assert.equal(g.label.origin, 'manual');
    assert.equal(g.albumIdentity.value.title, 'Recognized album');
    assert.deepEqual(f.org.store.undo(after.revision).state, before.state);
});

test('partial target is refused before album metadata queries and a group target remains exact', async () => {
    const f = fixture();
    const partial = await f.run.preview({ mode: 'enrich', scope: 'music', target: { assetKeys: ['a0'] } });
    assert.deepEqual(partial.proposals, []);
    assert.equal(f.lookups, 0);
    assert.equal(partial.albumEvidence.skipped, 1);
    f.run.cancel();
    const group = await f.run.preview({ mode: 'enrich', scope: 'music', target: { groupId: 'g' } });
    assert.equal(group.proposals[0].files.length, 21);
    assert.equal(f.lookups, 1);
});

test('manual cross-moves preserve accepted album evidence on both owners and report previous membership', async () => {
    const f = artFixture(), first = await preview(f);
    await accept(f, first.plan, first.unit, { fields: ['identity', 'edition', 'credits', 'artwork'], artworkToken: first.unit.candidates[0].artwork[0].token, confirmAlbumArt: true });
    f.org.edit({ action: 'create', division: 'music', role: 'set', label: 'Target', expectedRevision: f.org.doc.revision });
    const target = f.org.doc.state.groups.at(-1).id;
    const move = keys => {
        const edit = { action: 'move', keys, targetId: target, expectedRevision: f.org.doc.revision };
        f.org.edit({ ...edit, confirmation: f.org.previewEdit(edit).confirmation });
    };
    move(['a0', 'a1']);
    const second = await preview(f);
    const targetUnit = second.plan.proposals.find(p => p.type === 'album-review' && p.name === 'Target');
    await f.run.apply({ id: second.plan.id, picks: [{ id: targetUnit.id, action: 'accept', candidateToken: targetUnit.candidates[0].token, split: false, fields: ['identity'] }] });
    const before = structuredClone(f.org.current().state);
    const bytes = f.assets.map(a => fs.readFileSync(a.path));
    move(['a2']);
    const after = f.org.current().state;
    assert.deepEqual(after.groups, before.groups);
    assert.deepEqual(after.assets, before.assets);
    const projected = f.org.project(f.assets.map(a => ({ ...a, name: path.basename(a.path), top: path.dirname(a.path) })));
    assert.equal(projected.byId.get(target).artist, '', 'source album credits are not copied to the target');
    const next = await preview(f);
    for (const name of ['My collection', 'Target']) {
        const unit = next.plan.proposals.find(p => p.type === 'album-review' && p.name === name);
        assert.equal(unit.decisions.find(d => d.field === 'albumIdentity').previousMembership, true);
    }
    assert.deepEqual(f.assets.map(a => fs.readFileSync(a.path)), bytes);
    const reopened = new LibraryOrganization({ file: f.org.store.file });
    assert.deepEqual(reopened.current().state, after);
    reopened.undo(reopened.doc.revision);
    assert.deepEqual(reopened.doc.state, before);
});
