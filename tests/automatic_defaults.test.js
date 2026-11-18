const test = require('node:test');
const assert = require('node:assert/strict');
const { Tags } = require('../plugin/core/tags');
const { tempSettings } = require('./helpers');
const { candidate, proposalInput } = require('../plugin/core/organizationproposals');
const { poolOptions } = require('../plugin/core/settings');
const { automaticProposals } = require('../plugin/core/autofile');
const { createLibrarySetup } = require('../plugin/core/librarysetup');
const { digest } = require('../plugin/core/organizationjobs');
const { tempDir } = require('./helpers');
const path = require('node:path');

test('automatic minimum applies to every pool while existing manual singletons survive', () => {
    for (const division of ['video', 'music', 'sfx', 'image', 'texture', 'gif']) {
        const state = { assets: ['a', 'b', 'manual-asset'].map(key => ({ key, kind: ['music', 'sfx'].includes(division) ? 'audio' : division === 'texture' ? 'image' : division, division, source: 'local' })),
            groups: [{ id: 'manual', division, role: 'set', label: { value: 'Mine', origin: 'manual' } }], sections: [], pending: [], exclusions: [],
            placements: ['a', 'b', 'manual-asset'].map(assetKey => ({ assetKey, groupId: { value: assetKey === 'manual-asset' ? 'manual' : null, origin: assetKey === 'manual-asset' ? 'manual' : 'source' } })) };
        const input = proposalInput({ revision: 0, state }, new Map(), division);
        const proposal = { id: 'p', affected: ['a'], evidence: ['a'], create: [{ id: 'new', kind: 'group', role: 'set', division, label: 'Pair' }],
            changes: [{ kind: 'placement', id: 'a', field: 'groupId', before: null, after: 'new' }] };
        assert.throws(() => candidate(input, [proposal], [{ id: 'p' }]), /single-(track album|file group)/);
        proposal.evidence.push('b'); proposal.changes.push({ ...proposal.changes[0], id: 'b' });
        const result = candidate(input, [proposal], [{ id: 'p' }]);
        assert.ok(result.state.groups.some(g => g.id === 'manual'));
        assert.equal(result.state.placements.find(p => p.assetKey === 'manual-asset').groupId.value, 'manual');
        assert.equal(result.state.placements.filter(p => p.groupId.value === 'new').length, 2);
    }
});

test('automatic tag visibility counts distinct usable files per pool and revives on arrivals', () => {
    const tags = new Tags(tempSettings());
    let assets = new Map([['a', { kind: 'image' }], ['b', { kind: 'texture' }]]);
    tags.setAi('a', ['Forest']); tags.setAi('b', ['Forest']); tags.setAi('missing', ['Forest']);
    const forest = { name: 'Forest', ai: true };
    assert.equal(tags.eligible('a', forest, assets, 2), false);
    tags.add('a', 'Personal');
    assert.equal(tags.eligible('a', { name: 'Personal', ai: false }, assets, 10), true);
    tags.setAi('c', ['Forest']); assets = new Map([...assets, ['c', { kind: 'image' }]]);
    assert.equal(tags.eligible('a', forest, assets, 2), true);
    assert.equal(tags.eligible('a', forest, assets, 3), false);
    tags.remove('c', 'Forest');
    assert.equal(tags.eligible('a', forest, assets, 2), false);
    assert.deepEqual(tags.entry('a').ai, ['Forest']);
});

test('light defaults preserve explicit richer pool choices and global settings', () => {
    const settings = tempSettings({ aiTagDetail: 'lots', aiTagMinFiles: '5' });
    for (const division of ['image', 'texture', 'gif']) {
        const options = poolOptions(settings, division);
        assert.equal(options.organisation.depth, 'light'); assert.equal(options.tagging.detail, 'few');
        assert.equal(options.tagging.minFiles, '5');
        assert.equal(poolOptions(settings, division, { tagging: { detail: 'lots' }, organisation: { depth: 'detailed' } }).tagging.detail, 'lots');
    }
    assert.equal(poolOptions(settings, 'music').tagging.detail, 'lots');
    assert.equal(settings.get('aiTagDetail'), 'lots');
});

test('light automatic pools keep supported pairs and leave unsupported labels ungrouped', () => {
    for (const division of ['image', 'texture', 'gif']) {
        const files = ['a', 'b'].map(id => ({ id, name: 'Forest', kind: division === 'texture' ? 'image' : division, division, folder: '/Pictures', excluded: [] }));
        const input = { files, keys: new Set(['a', 'b']), state: { groups: [] } };
        const pair = { id: 'pair', evidence: ['a', 'b'], create: [{ id: 'set', token: 'new0', kind: 'group', role: 'set', division, label: 'Forest' }],
            changes: files.map(f => ({ kind: 'placement', id: f.id, field: 'groupId', after: 'set' })) };
        assert.deepEqual(automaticProposals([pair], input, null), [pair]);
        assert.deepEqual(automaticProposals([{ ...pair, create: [{ ...pair.create[0], label: 'Unknown identity' }] }], input), []);
        assert.deepEqual(automaticProposals([{ ...pair, changes: pair.changes.slice(0, 1) }], input), []);
        const section = { token: 'new1', id: 'section', kind: 'section', groupId: 'new0', label: 'Forest' };
        const nested = { ...pair, create: [...pair.create, section] };
        assert.deepEqual(automaticProposals([nested], input), []);
        assert.deepEqual(automaticProposals([nested], input, { depth: 'detailed' }), [nested]);
    }
});

test('explicit acceptance promotes an AI suggestion to a manual singleton tag', () => {
    const tags = new Tags(tempSettings()); tags.setAi('a', ['Forest']); tags.add('a', 'Forest');
    assert.deepEqual(tags.shown('a'), [{ name: 'Forest', ai: false }]);
});

test('tag worker replies and bulk reads use the same visibility boundary as cards', () => {
    const tags = new Tags(tempSettings());
    const assets = new Map([['a', { kind: 'image' }], ['b', { kind: 'image' }]]);
    tags.include = (key, tag) => tags.eligible(key, tag, assets, 2);
    assert.deepEqual(tags.setAi('a', ['Forest']), []);
    assert.deepEqual(tags.forKeys(['a']), {});
    assert.deepEqual(tags.counts(), []);
    tags.setAi('b', ['Forest']);
    assert.equal(tags.shown('a')[0].name, 'Forest');
    tags.add('a', 'Personal');
    assert.ok(tags.shown('a').some(t => t.name === 'Personal' && !t.ai));
});

test('initial setup, scoped reruns and future arrivals receive identical pool options', async () => {
    const settings = tempSettings({ aiTagDetail: 'lots', aiTagMinFiles: '5' });
    const calls = [], keys = ['a', 'b'];
    const setup = createLibrarySetup({ file: path.join(tempDir(), 'setup.json'), settings,
        inventory: async () => keys.map(key => ({ key, fingerprint: digest(key) })),
        adapters: Object.fromEntries(['organise', 'tags'].map(id => [id, { run: async ctx => {
            calls.push([id, ctx.options]);
            return { state: 'completed', total: ctx.inventory.length, processed: ctx.inventory.length, exceptions: 0 };
        } }])) });
    const selected = { pools: { image: { roots: ['fixture'], jobs: ['organise', 'tags'], future: true } } };
    const start = () => setup.start({ ...selected, authorization: setup.info(selected).authorization });
    await start(); await setup.whenIdle();
    keys.push('later'); await setup.discover(['later']); await setup.whenIdle();
    await start(); await setup.whenIdle();
    // The simple (automatic) future drain skips the old AI grouping (chunk 207): organise ran for the two explicit starts only.
    assert.equal(calls.length, 5);
    assert.equal(calls.filter(([id]) => id === 'organise').length, 2);
    assert.ok(calls.every(([, options]) => options.organisation.depth === 'light' && options.tagging.detail === 'few' && options.tagging.minFiles === '5'));
});
