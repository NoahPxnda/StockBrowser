const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Tags } = require('../plugin/core/tags');
const { Library } = require('../plugin/core/library');
const { Assistant, SYSTEM } = require('../plugin/core/assistant');
const { AiClient, PROVIDERS } = require('../plugin/core/ai');
const { tempSettings } = require('./helpers');

function setup() {
    const settings = tempSettings({ aiKeys: { anthropic: 'sk-SECRET' } });
    const root = settings.get('libraryDir');
    const items = {};
    [['freesound:audio:1', 'Big Explosion Boom'], ['freesound:audio:2', 'Rain on roof'], ['pexels:video:3', 'Explosion in desert']].forEach(([key, title], n) => {
        const file = path.join(root, 'files', `f${n}.bin`);
        fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'x');
        const [source, kind, id] = key.split(':');
        items[key] = { asset: { key, source, kind, id, title, tags: '' }, files: { original: { file: path.relative(root, file), downloadedAt: '2026-01-0' + (n + 1) } }, lastUsedAt: '2026-01-0' + (n + 1) };
    });
    fs.writeFileSync(path.join(root, 'library.json'), JSON.stringify({ version: 1, items }));
    const library = new Library(settings);
    const tags = new Tags(settings);
    const sources = () => [{ name: 'pixabay', label: 'Pixabay', kinds: ['video'], keyUrl: 'https://pixabay.com/api/docs/', needsKey: true, keySetting: 'pixabayKey' }];
    return { settings, library, tags, a: new Assistant({ library, tags, settings, sources }) };
}

// A scripted AI: each call returns the next reply.
const script = replies => ({ calls: [], async chat(system, history) { this.calls.push(history.length); return replies.shift(); } });

test('explosion collection: searched, proposed, nothing changes until confirmed', async () => {
    const { a, library } = setup();
    const client = script([
        { text: '', calls: [{ id: 'c1', name: 'search_library', args: { query: 'explosion' } }] },
        { text: '', calls: [{ id: 'c2', name: 'create_collection', args: { name: 'Explosions', keys: ['freesound:audio:1', 'pexels:video:3', 'bogus'] } }] },
        { text: 'Proposed.', calls: [] },
    ]);
    const r = await a.ask(client, 'make a collection of all my explosion sounds');
    assert.equal(r.text, 'Proposed.');
    assert.equal(r.proposals.length, 1);
    assert.match(r.proposals[0].summary, /“Explosions” with 2 items/);
    assert.equal(library.collections().length, 0);
    const done = a.apply(r.proposals[0].id);
    assert.ok(done.ok);
    assert.deepEqual(library.collections().map(c => [c.name, c.keys.length]), [['Explosions', 2]]);
    assert.throws(() => a.apply(r.proposals[0].id), /no longer available/);
});

test('a key page proposal and a site switch; unknown sites are errors the AI sees', async () => {
    const { a, settings } = setup();
    const client = script([
        { text: '', calls: [{ id: 'c1', name: 'open_key_page', args: { site: 'Pixabay' } }, { id: 'c2', name: 'toggle_site', args: { site: 'nope', enabled: true } }, { id: 'c3', name: 'toggle_site', args: { site: 'pixabay', enabled: false } }] },
        { text: 'ok', calls: [] },
    ]);
    const r = await a.ask(client, 'help me with pixabay');
    assert.deepEqual(r.proposals.map(p => p.type), ['open_key_page', 'toggle_site']);
    assert.equal(a.apply(r.proposals[0].id).ui.open, 'https://pixabay.com/api/docs/');
    a.apply(r.proposals[1].id);
    assert.deepEqual(settings.get('disabledSources'), ['pixabay']);
});

test('keys never reach the AI and the tools cannot delete', async () => {
    const { a } = setup();
    const seen = [];
    const client = { async chat(system, history, tools) { seen.push(JSON.stringify([system, history, tools])); return history.length < 2 ? { text: '', calls: [{ id: 'c', name: 'list_sites', args: {} }] } : { text: 'x', calls: [] }; } };
    await a.ask(client, 'sites?');
    assert.ok(!seen.join().includes('sk-SECRET'));
    assert.ok(seen.join().includes('"hasKey":false'));
    const { TOOLS } = require('../plugin/core/assistant');
    assert.ok(!TOOLS.some(t => /delete|remove/.test(t.name)));
    assert.ok(SYSTEM.length > 0);
});

test('AiClient.chat maps tools and replies for Claude and for OpenAI-style servers', async () => {
    const tools = [{ name: 't', description: 'd', schema: { type: 'object', properties: {} } }];
    const history = [{ role: 'user', text: 'hi' }, { role: 'assistant', text: '', calls: [{ id: 'a', name: 't', args: { x: 1 } }] }, { role: 'tool', id: 'a', name: 't', result: { ok: 1 } }];
    let sent;
    class Anthropic { constructor() { this.messages = { create: async body => { sent = body; return { content: [{ type: 'tool_use', id: 'z', name: 't', input: { y: 2 } }] }; } }; } }
    const ca = new AiClient({ id: 'anthropic', ...PROVIDERS.anthropic, apiKey: 'k', model: 'm' }, { Anthropic, OpenAI: class {} });
    const ra = await ca.chat('sys', history, tools);
    assert.deepEqual(ra.calls, [{ id: 'z', name: 't', args: { y: 2 } }]);
    assert.equal(sent.messages[2].content[0].type, 'tool_result');
    assert.equal(sent.tools[0].input_schema.type, 'object');
    class OpenAI { constructor() { this.chat = { completions: { create: async body => { sent = body; return { choices: [{ message: { content: 'hey', tool_calls: [{ id: 'q', function: { name: 't', arguments: '{bad' } }] } }] }; } } }; } }
    const co = new AiClient({ id: 'openai', ...PROVIDERS.openai, apiKey: 'k', model: 'm' }, { Anthropic: class {}, OpenAI });
    const ro = await co.chat('sys', history, tools);
    assert.deepEqual(ro, { text: 'hey', calls: [{ id: 'q', name: 't', args: {} }] });
    assert.equal(sent.messages[3].role, 'tool');
    assert.equal(sent.messages[2].tool_calls[0].function.name, 't');
});

test('chunk 49: group edits are listed, proposed, and change nothing until confirmed', async () => {
    const { settings, library, tags } = setup();
    const FIXTURE = [
        { id: 'g1', type: 'series', name: 'Bebop', artist: '', count: 5, examples: ['a'] },
        { id: 'g2', type: 'series', name: 'Trigun', artist: '', count: 3, examples: ['b'] },
        { id: 'g3', type: 'season', name: 'Season 1', show: 'Trigun', section: 'Episodes', count: 3, examples: ['c'] },
        { id: 'g4', type: 'album', name: 'Album X', artist: '', count: 12, examples: ['d'] },
        { id: 'g5', type: 'pack', name: 'Pack', artist: '', count: 4, examples: ['e'] },
        { id: 'g6', type: 'franchise', name: 'JoJo', artist: '', count: 3, examples: ['f'] },
    ].map(g => ({ ...g, division: ['album', 'franchise'].includes(g.type) ? 'music' : 'video', revision: 7 }));
    const a = new Assistant({ library, tags, settings, groups: async () => FIXTURE, sources: () => [] });
    const call = (id, args) => ({ id, name: 'edit_group', args });
    const client = script([
        { text: '', calls: [{ id: 'l', name: 'list_groups', args: { type: 'series' } }] },
        { text: '', calls: [
            call('c1', { action: 'rename', group: 'g1', name: 'Cowboy Bebop' }),
            call('c2', { action: 'rename', group: 'g2', name: 'Bebop' }),
            call('c3', { action: 'ungroup', group: 'g3' }),
            call('c4', { action: 'join', group: 'g3', targetId: 'g1' }),
            call('c5', { action: 'join', group: 'g4', targetId: 'g6' }),
            call('c6', { action: 'join', group: 'g5', name: 'X' }),
            call('c7', { action: 'merge', group: 'g2', name: 'Bebop' }),
            call('c8', { action: 'merge', group: 'g2', targetId: 'g1' }),
            call('c9', { action: 'merge', group: 'g2', targetId: 'g6' }),
            call('c10', { action: 'join', group: 'g4', targetId: 'g4' }),
            call('c11', { action: 'join', group: 'g4', name: 'JoJo' }),
            call('c12', { action: 'merge', group: 'g1', targetId: 'g5' }),
        ] },
        { text: 'Proposed.', calls: [] },
    ]);
    const r = await a.ask(client, 'tidy my groups');
    assert.equal(a.history.find(h => h.name === 'list_groups').result.total, 2);
    assert.deepEqual(r.proposals.map(p => p.summary), [
        'Rename show “Bebop” to “Cowboy Bebop”',
        'Rename show “Trigun” to “Bebop”',
        'Put “Trigun · Season 1” (3 videos) under “Bebop”',
        'Add album “Album X” to the franchise “JoJo”',
        'Merge show “Trigun” into “Bebop”',
    ]);
    assert.equal(a.history.filter(h => h.role === 'tool' && h.result && h.result.error).length, 7);
    assert.deepEqual(settings.get('groupOverrides') || {}, {});
    const done = a.apply(r.proposals[0].id);
    assert.deepEqual(done.ui.regroup, { action: 'rename', id: 'g1', name: 'Cowboy Bebop', type: 'series', title: 'Bebop', artist: '', division: 'video', expectedRevision: 7, targetId: null });
    FIXTURE[1].revision = 8;
    assert.deepEqual(a.apply(r.proposals[4].id).ui.regroup, { action: 'merge', id: 'g2', name: '', type: 'series', title: 'Trigun', artist: '', division: 'video', expectedRevision: 7, targetId: 'g1' });
    assert.deepEqual(settings.get('groupOverrides') || {}, {});
    assert.throws(() => a.apply(r.proposals[0].id), /no longer available/);
});

test('tag_items and add_to_collection write each store once', () => {
    const { a, library, tags } = setup();
    const keys = ['freesound:audio:1', 'freesound:audio:2', 'pexels:video:3'];
    const cid = library.createCollection('Mix');
    const count = (store, name) => { const o = store[name].bind(store); store.n = 0; store[name] = (...x) => { store.n++; return o(...x); }; };
    count(tags, 'mutate'); count(library, 'mutate');
    a.pending.set('t', { type: 'tag_items', keys, tags: ['x', 'y'] });
    a.pending.set('c', { type: 'add_to_collection', id: cid, keys });
    a.apply('t'); a.apply('c');
    assert.equal(tags.n, 1);
    assert.equal(library.n, 1);
    assert.equal(library.collections().find(c => c.id === cid).keys.length, 3);
});
