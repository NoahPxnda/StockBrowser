const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ai = require('../plugin/core/ai');
const { titleTags, mergeTags } = require('../plugin/core/titletags');
const { labelsFor } = require('../plugin/core/aivocab');
const { TOOLS } = require('../plugin/core/assistant');
const { tempSettings } = require('./helpers');

const core = f => path.join(__dirname, '..', 'plugin', 'core', f);
const read = f => fs.readFileSync(core(f), 'utf8');

// AI organization can propose Library state, but must never write or move media files.

// Everything that sends to or reads from an AI, or turns its answer into tags. (aimodels.js only
// downloads the panel's OWN model files into its model folder; it never sees user files.)
const AI_CODE = ['organize.js', 'organizationproposals.js', 'organizerun.js', 'ai.js', 'aiengine.js', 'aiscore.js', 'aivocab.js', 'tagger.js', 'titletags.js', 'assistant.js'];
const FS_WRITES = /\bfs\.(rename|unlink|rm|rmdir|copyFile|cp|write|append|mkdir|truncate|symlink|link|chmod|utimes|createWriteStream)\w*/;
const LIBRARY_MOVES = /\.(moveFile|setCategory|relocate|moveTo|rename(File|Folder)?|trash|remove(File|Item)|deleteFile|ensureDerived|ensure)\s*\(/;

test('no AI code path writes, moves, renames or deletes files', () => {
    for (const f of AI_CODE) {
        const src = read(f).replace(/\/\/.*$/gm, '');
        assert.ok(!FS_WRITES.test(src), `${f} must not write to the file system`);
        assert.ok(!LIBRARY_MOVES.test(src), `${f} must not call library move / rename / download functions`);
    }
});

test('the assistant\'s tools can only search, propose, tag, collect and open pages: never a file action', () => {
    const names = TOOLS.map(t => t.name).sort();
    // Chunk 49: edit_group / list_groups change names in groupOverrides only (applied by main.js through groupedit.js), never a file.
    assert.deepEqual(names, ['add_to_collection', 'create_collection', 'edit_group', 'find_episode', 'list_collections', 'list_groups', 'list_sites', 'open_key_page', 'rename_collection', 'search_library', 'set_search', 'tag_items', 'toggle_site']);
    assert.ok(!names.some(n => /move|rename_file|delete|remove|reorgan|folder|organi[sz]e/i.test(n)));
});

test('edit_group has only the four grouping actions and assistant.js never imports groupedit', () => {
    const e = TOOLS.find(t => t.name === 'edit_group');
    assert.deepEqual([...e.schema.properties.action.enum].sort(), ['join', 'merge', 'rename', 'ungroup']);
    assert.ok(!/require\(['"]\.\/groupedit/.test(read('assistant.js')));
});

// ---- Tags from the words in the title first ----

test('a title with "Greenscreen" (or "green screen") is always tagged Greenscreen', () => {
    const labels = labelsFor('visual');
    for (const title of ['Greenscreen explosion pack', 'Fire GREEN SCREEN overlay', 'chroma key smoke', 'greenscreen_01.mp4']) {
        assert.ok(titleTags({ title }, labels).includes('Greenscreen'), title);
    }
    assert.ok(!titleTags({ title: 'Green hills' }, labels).includes('Greenscreen'));
});

test('title words win, the model adds, no doubles', () => {
    assert.deepEqual(mergeTags(['Greenscreen'], ['Fire', 'greenscreen', 'Smoke']), ['Greenscreen', 'Fire', 'Smoke']);
    assert.deepEqual(titleTags({ title: 'Heavy rain on the roof' }, labelsFor('sound')), ['Rain']);
});

test('songs get genre and vibe tags from their metadata genre', () => {
    const labels = labelsFor('music');
    assert.deepEqual(titleTags({ title: 'Track 03', genre: 'Synthwave' }, labels), ['Synthwave']);
    assert.ok(titleTags({ title: 'Dark Epic Trailer', tags: 'cinematic' }, labels).includes('Epic'));
    assert.ok(titleTags({ title: 'x', genre: 'Hip-Hop' }, labels).includes('Hip hop'));
});

// ---- DeepSeek ----

test('DeepSeek reuses the OpenAI client with its own address and never sends pictures', async () => {
    const sent = [];
    const sdk = {
        Anthropic: class {},
        OpenAI: class {
            constructor(o) { sent.push(['init', o.baseURL, o.apiKey]); this.chat = { completions: { create: async q => { sent.push(['ask', q]); return { choices: [{ message: { content: '["Fire"]' } }] }; } } }; }
        },
    };
    const s = tempSettings({ aiProvider: 'deepseek', aiKeys: { deepseek: 'sk-x' }, aiModels: { deepseek: 'deepseek-chat' } });
    const c = new ai.AiClient(ai.connection(s), sdk);
    assert.deepEqual(sent[0], ['init', 'https://api.deepseek.com/v1', 'sk-x']);
    assert.deepEqual(await c.tagImage(Buffer.from('jpeg'), labelsFor('visual'), { title: 'Fire' }), ['Fire']);
    const content = sent.find(x => x[0] === 'ask')[1].messages[0].content;
    assert.ok(content.every(p => p.type === 'text'), 'no image_url part');
    assert.throws(() => new ai.AiClient(ai.connection(tempSettings({ aiProvider: 'deepseek' })), sdk), /Paste your DeepSeek key/);
});

test('the folder grouping and group edits are pure: they can only read names, never touch files', () => {
    for (const f of ['foldergroups.js', 'aipick.js', 'groupedit.js']) {
        const src = read(f).replace(/\/\/.*$/gm, '');
        assert.ok(!/require\(['"]fs['"]\)/.test(src) && !FS_WRITES.test(src), `${f} must not use the file system`);
    }
});

test('organization cancellation reaches both official SDK request options', async () => {
    for (const provider of ['openai', 'anthropic']) {
        let observed;
        const sdk = { Anthropic: class { constructor() { this.messages = { create: async (body, options) => { observed = options; return { content: [{ type: 'text', text: 'ok' }] }; } }; } },
            OpenAI: class { constructor() { this.chat = { completions: { create: async (body, options) => { observed = options; return { choices: [{ message: { content: 'ok' } }] }; } } }; } } };
        const settings = tempSettings({ aiProvider: provider, aiKeys: { [provider]: 'test' }, aiModels: { [provider]: 'test-model' } });
        const controller = new AbortController();
        await new ai.AiClient(ai.connection(settings), sdk).ask('test', null, 10, { signal: controller.signal });
        assert.equal(observed?.signal, controller.signal);
    }
});

test('setup backups cannot export or import organization consent or spend settlements', () => {
    const { buildSetup, readSetup } = require('../plugin/core/setupfile');
    const consent = { version: 1, provider: 'fake', policy: 'metadata-only-v1', endpoint: 'a'.repeat(64) };
    const all = { organizationAuthorization: consent, organizationSpendSettlements: ['id'] };
    assert.equal('organizationAuthorization' in buildSetup(all).settings, false);
    const restored = readSetup(JSON.stringify({ app: 'StockBrowser', settings: all }));
    assert.equal('organizationAuthorization' in restored, false);
    assert.equal('organizationSpendSettlements' in restored, false);
});
