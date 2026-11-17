const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { Tags } = require('../plugin/core/tags');
const { OrganizationAssistant } = require('../plugin/core/organizationassistant');
const { tempDir, tempSettings } = require('./helpers');

function setup(extra = {}) {
    const settings = tempSettings({});
    const tags = new Tags(settings);
    const files = ['a', 'b', 'c'].map(n => ({ key: `folders:image:${n}`, source: 'folders', kind: 'image', division: 'image', path: path.join('fx', `Pic ${n}.png`) }));
    const song = { key: 'folders:audio:s', source: 'folders', kind: 'audio', category: 'music', division: 'music', path: path.join('fx', 'Song.mp3') };
    const org = new LibraryOrganization({ file: path.join(tempDir(), 'organization.json'), tags });
    org.store.reconcile({ inventory: [...files, song], groups: [], groupOverrides: {}, coverOverrides: {} });
    org.inventory = new Map();
    const rev = () => org.current().revision;
    org.edit({ action: 'create', division: 'image', role: 'set', label: 'Beach', expectedRevision: rev() });
    const beach = org.current().state.groups.at(-1).id;
    org.edit({ action: 'move', keys: [files[0].key, files[1].key], targetId: beach, expectedRevision: rev() });
    org.edit({ action: 'create', division: 'music', role: 'set', label: 'Other', expectedRevision: rev() });
    const other = org.current().state.groups.at(-1).id;
    const prompts = [];
    const script = replies => ({ async chat(system, history) { prompts.push(JSON.stringify(history)); return replies.shift(); } });
    const a = new OrganizationAssistant({ organization: org, tags, library: () => settings.get('libraryDir'), commit: fn => fn(), ...extra });
    return { a, org, files, song, beach, other, script, prompts, tags };
}
const call = (name, args) => ({ text: '', calls: [{ id: 'c' + Math.random(), name, args }] });

test('wrong-pool or unselected IDs reject the whole proposal with no change', async () => {
    const { a, org, files, song, beach, script } = setup();
    const before = org.current().revision;
    const r = await a.ask(script([{ text: 'ok', calls: [
        { id: '1', name: 'rename_group', args: { id: beach, name: 'Sand' } },
        { id: '2', name: 'ungroup', args: { id: song.key } }] }]),
    { division: 'image', selection: [beach, files[0].key], text: 'tidy' });
    assert.deepEqual(r.proposals, []);
    assert.match(r.rejected, /selected|pool/i);
    assert.equal(org.current().revision, before);
});

test('a valid proposal previews first, changes nothing until Apply, then Undo reverts it once', async () => {
    const { a, org, files, beach, script, prompts } = setup();
    const start = org.current().revision;
    const r = await a.ask(script([call('rename_group', { id: beach, name: 'Sand' })]), { division: 'image', selection: [beach], text: 'rename' });
    assert.equal(r.proposals.length, 1);
    assert.equal(r.proposals[0].before, 'Beach'); assert.equal(r.proposals[0].after, 'Sand');
    assert.equal(org.current().revision, start);
    assert.ok(!/sk-|"path"/.test(prompts[0]));
    await a.apply(r.proposals[0].id, { division: 'image' });
    assert.equal(org.current().state.groups.find(g => g.id === beach).label.value, 'Sand');
    await assert.rejects(a.apply(r.proposals[0].id, { division: 'image' }), /no longer/);
    org.undo(org.current().revision);
    assert.equal(org.current().state.groups.find(g => g.id === beach).label.value, 'Beach');
});

test('tags, display names and ungroup validate; stale and cross-pool applies fail without writes', async () => {
    const { a, org, files, beach, script } = setup();
    const sel = [beach, files[0].key, files[1].key];
    const r = await a.ask(script([{ text: '', calls: [
        { id: '1', name: 'tag_files', args: { ids: [files[0].key], add: ['sunny'], remove: [] } },
        { id: '2', name: 'rename_files', args: { names: { [files[1].key]: 'Second' } } }] }]), { division: 'image', selection: sel, text: 'x' });
    assert.equal(r.proposals.length, 2);
    await assert.rejects(a.apply(r.proposals[0].id, { division: 'music' }), /pool/i);
    await a.apply(r.proposals[0].id, { division: 'image' });
    await assert.rejects(a.apply(r.proposals[1].id, { division: 'image' }), /changed|stale/i);
    const bad = await a.ask(script([call('tag_files', { ids: [files[0].key], add: [], remove: [] })]), { division: 'image', selection: sel, text: 'x' });
    assert.deepEqual(bad.proposals, []);
    const un = await a.ask(script([call('ungroup', { id: beach })]), { division: 'image', selection: sel, text: 'x' });
    await a.apply(un.proposals[0].id, { division: 'image' });
    assert.ok(!org.current().state.groups.some(g => g.id === beach));
});

test('limits, per-pool sessions and library switch', async () => {
    const { a, files, beach, script, prompts } = setup();
    await assert.rejects(a.ask(script([]), { division: 'image', selection: Array.from({ length: 51 }, (_, i) => 'k' + i), text: 'x' }), /narrow/i);
    await assert.rejects(a.ask(script([]), { division: 'image', selection: [beach], text: 'x'.repeat(8001) }), /8,000/);
    await a.ask(script([{ text: 'hi', calls: [] }]), { division: 'image', selection: [beach], text: 'first' });
    await a.ask(script([{ text: 'hi', calls: [] }]), { division: 'music', selection: [], text: 'music q' });
    assert.ok(!prompts.at(-1).includes('first'));
    assert.deepEqual(a.transcript('image').map(m => m.role), ['user', 'assistant']);
    a.d.library = () => 'other-library';
    assert.deepEqual(a.transcript('image'), []);
});

test('IPC: status explains a missing model, requests are validated, apply is routed to the host', async () => {
    const { a } = setup();
    const handlers = {};
    const settings = { get: k => ({ aiProvider: 'ollama', aiModels: {} })[k] };
    const ai = { connection: () => ({ id: 'ollama', label: 'Ollama', key: false, model: '' }), AiClient: class {} };
    require('../plugin/core/ipc/ai').register({ handle: (n, fn) => { handlers[n] = fn; } }, { settings, orgAssistant: a, ai, wrap: fn => fn, tagger: {}, tags: {}, descriptive: {}, assistant: {} });
    const st = await handlers['stock:orgAssistantStatus']({ division: 'image' });
    assert.equal(st.available, false); assert.match(st.reason, /model/i);
    assert.throws(() => handlers['stock:orgAssistantStatus']({ division: 'nope' }), /Invalid media pool/);
    assert.throws(() => handlers['stock:orgAssistantAsk']({ division: 'image', text: 'x', extra: 1 }), /Invalid Ask AI/);
});

test('review UI: Ask AI panel shows intro, unavailable state, then a proposal with Apply', async () => {
    class El { constructor(tag, attrs, kids) { this.tag = tag; Object.assign(this, attrs); this.attrs = attrs || {}; this.kids = kids.flat().filter(k => k != null); }
        replaceChildren(...k) { this.kids = k; } }
    const h = (tag, attrs, ...kids) => new El(tag, attrs, kids.map(k => typeof k === 'string' ? { text: k } : k));
    const all = n => n && n.kids ? [n, ...n.kids.flatMap(all)] : [n];
    const calls = [];
    const api = { organizationReview: async () => ({ revision: 1, groups: [], ungrouped: 0, tags: [] }), organizationUngrouped: async () => ({ items: [], hasMore: false, matching: 0 }),
        orgAssistantStatus: async () => ({ available: true, reason: '', transcript: [] }),
        orgAssistantAsk: async v => { calls.push(v); return { text: 'ok', proposals: [{ id: 'op1', summary: 'Rename group', before: 'A', after: 'B' }] }; },
        orgAssistantApply: async (id, v) => { calls.push(['apply', id, v]); return { ok: true }; }, orgAssistantDiscard: async () => {} };
    const ui = require('../plugin/js/libraryreview.js')({ h, api, confirm: async () => true, prompt: async () => null });
    ui.open({ divisions: ['image'] }); await new Promise(r => setTimeout(r, 20));
    const find = (pred) => all(ui.element).find(pred);
    await find(n => n.title === 'Ask AI').onclick({ stopPropagation() {} });
    assert.ok(find(n => /nothing changes until you press Apply/.test(n.text || '')));
    const box = find(n => n.tag === 'textarea'); box.oninput({ target: { value: 'tidy' } });
    await find(n => n.text === 'Send').onclick();
    assert.deepEqual(calls[0], { division: 'image', selection: [], text: 'tidy' });
    await find(n => n.text === 'Apply').onclick();
    assert.deepEqual(calls[1], ['apply', 'op1', { division: 'image' }]);
});
