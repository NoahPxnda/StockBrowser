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

function researchSetup() {
    const log = { research: [], propose: [], apply: [] };
    const research = {
        research: async (selected, args) => { log.research.push([[...selected], args]); return { researchId: 'r1', candidates: [] }; },
        propose: async args => { log.propose.push(args); return { type: 'album_correction', apply: { researchId: 'r1' }, summary: 'Album research: X', before: 'b', after: 'a',
            links: ['https://musicbrainz.org/release/x'], thumb: 'data:image/jpeg;base64,eA==', needsArtConfirm: true, note: 'n', sourceState: 'Source checked' }; },
        apply: async (p, o) => { log.apply.push([p, o]); return { ok: true, revision: 9, canUndo: true }; }, clear() {} };
    const s = setup({ research });
    const seen = [];
    const client = replies => ({ async chat(system, history, tools) { seen.push({ system, tools: tools.map(t => t.name), history: JSON.stringify(history) }); return replies.shift(); } });
    return { ...s, log, seen, client };
}

test('research tools exist only when the session switch is on, for music, with a research dependency', async () => {
    const s = researchSetup();
    await s.a.ask(s.client([{ text: 'hi', calls: [] }]), { division: 'music', selection: [s.other], text: 'x' });
    await s.a.ask(s.client([{ text: 'hi', calls: [] }]), { division: 'music', selection: [s.other], text: 'x', research: true });
    await s.a.ask(s.client([{ text: 'hi', calls: [] }]), { division: 'image', selection: [s.beach], text: 'x', research: true });
    assert.ok(!s.seen[0].tools.includes('research_album'));
    assert.deepEqual(s.seen[1].tools.slice(-2), ['research_album', 'propose_album_correction']);
    assert.ok(!s.seen[2].tools.includes('research_album'));
    const noDep = setup();
    const seen = [];
    await noDep.a.ask({ async chat(sys, h, tools) { seen.push(tools.map(t => t.name)); return { text: '', calls: [] }; } }, { division: 'music', selection: [noDep.other], text: 'x', research: true });
    assert.ok(!seen[0].includes('research_album'));
    const off = await s.a.ask(s.client([call('propose_album_correction', {})]), { division: 'music', selection: [s.other], text: 'x' });
    assert.deepEqual(off.proposals, []);
});

test('research results flow back to the model, then a proposal previews and Apply needs the picture confirmation', async () => {
    const s = researchSetup();
    const ask = s.client([call('research_album', { groupId: s.other, album: 'A' }), call('propose_album_correction', { researchId: 'r1', candidateToken: 't', fields: ['identity', 'artwork'], artworkToken: 'p' })]);
    const r = await s.a.ask(ask, { division: 'music', selection: [s.other], text: 'research it', research: true });
    assert.deepEqual(s.log.research, [[[s.other], { groupId: s.other, album: 'A' }]]);
    assert.match(s.seen[1].history, /"researchId":"r1"/);
    assert.match(s.seen[1].history, /Selected items/);
    assert.equal(r.proposals.length, 1);
    assert.equal(r.proposals[0].type, 'album_correction');
    assert.equal(r.proposals[0].needsArtConfirm, true);
    assert.deepEqual(r.proposals[0].links, ['https://musicbrainz.org/release/x']);
    assert.ok(!('apply' in r.proposals[0]) && !('album' in r.proposals[0]));
    await s.a.apply(r.proposals[0].id, { division: 'music', confirmAlbumArt: true });
    assert.deepEqual(s.log.apply[0], [{ researchId: 'r1' }, { confirmAlbumArt: true, commit: s.a.d.commit }]);
    await assert.rejects(s.a.apply(r.proposals[0].id, { division: 'music' }), /no longer/);
});

test('research is capped at two calls per message', async () => {
    const s = researchSetup();
    const three = { text: '', calls: [1, 2, 3].map(i => ({ id: 'c' + i, name: 'research_album', args: { groupId: s.other } })) };
    await s.a.ask(s.client([three, { text: 'done', calls: [] }]), { division: 'music', selection: [s.other], text: 'x', research: true });
    assert.equal(s.log.research.length, 2);
    assert.match(s.seen[1].history, /limit/i);
});

test('review UI: the research switch is music-only and off by default; the cover must be confirmed before Apply', async () => {
    class El { constructor(tag, attrs, kids) { this.tag = tag; Object.assign(this, attrs); this.kids = kids.flat().filter(k => k != null); }
        replaceChildren(...k) { this.kids = k; } }
    const h = (tag, attrs, ...kids) => new El(tag, attrs, kids.map(k => typeof k === 'string' ? { text: k } : k));
    const all = n => n && n.kids ? [n, ...n.kids.flatMap(all)] : [n];
    const calls = [];
    const api = { organizationReview: async () => ({ revision: 1, groups: [], ungrouped: 0, tags: [] }), organizationUngrouped: async () => ({ items: [], hasMore: false, matching: 0 }),
        orgAssistantStatus: async () => ({ available: true, reason: '', transcript: [] }),
        orgAssistantAsk: async v => { calls.push(v); return { text: 'found', proposals: [{ id: 'op1', type: 'album_correction', summary: 'Album research: X', before: 'a', after: 'b', links: ['https://musicbrainz.org/release/x'], thumb: 'data:image/jpeg;base64,eA==', needsArtConfirm: true, sourceState: 'Source checked', note: 'n' }] }; },
        orgAssistantApply: async (id, v) => { calls.push(['apply', id, v]); return { ok: true }; }, orgAssistantDiscard: async () => {}, openExternal: url => calls.push(['open', url]) };
    const ui = require('../plugin/js/libraryreview.js')({ h, api, confirm: async () => true, prompt: async () => null });
    const find = pred => all(ui.element).find(pred);
    ui.open({ divisions: ['image'] }); await new Promise(r => setTimeout(r, 20));
    await find(n => n.title === 'Ask AI').onclick({ stopPropagation() {} });
    assert.ok(!find(n => n.class === 'ask-research'));
    ui.open({ divisions: ['music'] }); await new Promise(r => setTimeout(r, 20));
    await find(n => n.title === 'Ask AI').onclick({ stopPropagation() {} });
    const sw = find(n => n.class === 'ask-research').kids[0];
    assert.equal(sw.checked, false);
    find(n => n.tag === 'textarea').oninput({ target: { value: 'who is this' } });
    await find(n => n.text === 'Send').onclick();
    assert.equal('research' in calls[0], false);
    sw.onchange({ target: { checked: true } });
    find(n => n.tag === 'textarea').oninput({ target: { value: 'again' } });
    await find(n => n.text === 'Send').onclick();
    assert.equal(calls[1].research, true);
    assert.equal(find(n => n.text === 'Apply').disabled, true);
    find(n => n.text === 'musicbrainz.org/release/x').onclick();
    assert.deepEqual(calls[2], ['open', 'https://musicbrainz.org/release/x']);
    find(n => n.class === 'ask-confirm').kids[0].onchange({ target: { checked: true } });
    assert.equal(find(n => n.text === 'Apply').disabled, false);
    await find(n => n.text === 'Apply').onclick();
    assert.deepEqual(calls[3], ['apply', 'op1', { division: 'music', confirmAlbumArt: true }]);
});

test('IPC: the research switch must be a boolean and the picture confirmation reaches Apply', async () => {
    const { a } = setup();
    const handlers = {}, applied = [];
    a.apply = async (id, o) => { applied.push([id, o]); };
    const settings = { get: () => null };
    const ai = { connection: () => ({}), AiClient: class {} };
    require('../plugin/core/ipc/ai').register({ handle: (n, fn) => { handlers[n] = fn; } }, { settings, orgAssistant: a, ai, wrap: fn => fn, tagger: {}, tags: {}, descriptive: {}, assistant: {} });
    assert.throws(() => handlers['stock:orgAssistantAsk']({ division: 'music', text: 'x', research: 'yes' }), /Invalid Ask AI/);
    await handlers['stock:orgAssistantApply']('op1', { division: 'music', confirmAlbumArt: true });
    await handlers['stock:orgAssistantApply']('op2', { division: 'music', confirmAlbumArt: 'true' });
    assert.deepEqual(applied, [['op1', { division: 'music', confirmAlbumArt: true }], ['op2', { division: 'music', confirmAlbumArt: false }]]);
});

test('an accepted Ask AI group correction clears Needs a look', async () => {
    const { a, org, beach, script } = setup();
    org.metadata(beach, 'evidence', { level: 'medium', reasons: ['folder'] }, org.current().revision);
    const needs = () => org.current().state.groups.find(g => g.id === beach).metadata.value;
    assert.equal(needs().reviewed, undefined);
    const r = await a.ask(script([call('rename_group', { id: beach, name: 'Sand' })]), { division: 'image', selection: [beach], text: 'rename' });
    await a.apply(r.proposals[0].id, { division: 'image' });
    assert.equal(needs().reviewed, true);
    assert.equal(needs().evidence.level, 'medium');
});
