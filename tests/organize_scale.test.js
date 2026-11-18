const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const { proposeOrganization } = require('../plugin/core/organize');
const { fixture, fake } = require('../reports/bench-organizer-parallel.cjs');

// Instant stub provider that yields to the event loop like a real network call, so stalls are measurable.
const stub = () => ({ conn: { id: 'deepseek' }, ask: async (text, image, tokens, opts = {}) => {
    await new Promise(setImmediate);
    const r = fake(text); opts.onResponse?.(r.facts); return r.text;
} });
// Group, section and proposal ids are random UUIDs: number them by first appearance.
const normalize = value => {
    const ids = new Map();
    return JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, id => {
        if (!ids.has(id)) ids.set(id, `id${ids.size}`);
        return ids.get(id);
    }));
};
const snapshot = path.join(__dirname, 'fixtures', 'organize_scale_snapshot.json');

test('proposals for a ~850 item library match the recorded snapshot', async () => {
    const f = fixture(2);
    const proposals = normalize(await proposeOrganization(stub(), f.input, {}));
    if (process.env.UPDATE_SNAPSHOT) fs.writeFileSync(snapshot, JSON.stringify(proposals));
    assert.deepEqual(proposals, JSON.parse(fs.readFileSync(snapshot, 'utf8')));
});

test('grouping a ~1,300 item library never blocks the main loop for 2 s', { timeout: 600000 }, async () => {
    const f = fixture(3), histogram = monitorEventLoopDelay({ resolution: 1 });
    histogram.enable();
    await proposeOrganization(stub(), f.input, {});
    histogram.disable();
    assert.ok(histogram.max / 1e6 < 2000, `worst stall ${Math.round(histogram.max / 1e6)} ms`);
});

// Chunk 204: the leftovers run on a 10,000-file library whose folders already decided 95%.
const { proposalInput, leftoverInput } = require('../plugin/core/organizationproposals');
const { proposeLeftovers, LEFTOVERS } = require('../plugin/core/organize');
function structuredLibrary() {
    const d = (value, origin = 'source') => ({ value, origin });
    const state = { groups: [], sections: [], assets: [], placements: [], exclusions: [], pending: [] };
    const inventory = new Map();
    const add = (division, folder, name, groupId) => {
        const key = `f${state.assets.length}`;
        state.assets.push({ key, source: 'local', kind: ['music', 'sfx'].includes(division) ? 'audio' : division, division, path: `D:/Media/${division}/${folder}/${name}` });
        state.placements.push({ assetKey: key, groupId: d(groupId) });
        inventory.set(key, { title: name });
    };
    const set = (division, label, level, n, parent) => {
        const id = `g${state.groups.length}`;
        state.groups.push({ id, division, role: 'set', label: d(label), metadata: d({ evidence: { level, reasons: ['folder-name'] } }), ...(parent ? { parent: d(parent) } : {}) });
        for (let i = 0; i < n; i++) add(division, label, `${String(i + 1).padStart(2, '0')} ${label} track.${division === 'video' ? 'mkv' : 'mp3'}`, id);
    };
    // 9,500 structured files: high albums, series seasons and packs, plus a few medium albums.
    for (let a = 0; a < 190; a++) set('music', `Composer ${a % 40} Album ${a}`, a % 10 === 0 ? 'medium' : 'high', 20);
    for (let s = 0; s < 20; s++) {
        const id = `u${s}`;
        state.groups.push({ id, division: 'video', role: 'umbrella', label: d(`Show ${s}`), metadata: d({ evidence: { level: 'high', reasons: ['show-folder'] } }) });
        for (let n = 1; n <= 5; n++) set('video', `Show ${s} Season ${n}`, 'high', 30, id);
    }
    for (let p = 0; p < 135; p++) set('sfx', `Pack ${p} ${['Rain', 'Metal', 'Footsteps'][p % 3]}`, 'high', 20);
    // 500 loose files in 50 folders.
    for (let c = 0; c < 50; c++) {
        const division = ['music', 'video', 'sfx'][c % 3];
        for (let i = 0; i < 10; i++) add(division, `Loose ${c}`, `clip ${c}-${i}.${division === 'video' ? 'mp4' : 'wav'}`, null);
    }
    return { doc: { revision: 1, state }, inventory };
}
const counting = () => {
    const c = { conn: { id: 'deepseek' }, calls: 0, bytes: 0, max: 0, ask: async (text, image, tokens, opts = {}) => {
        await new Promise(setImmediate);
        const n = Buffer.byteLength(text, 'utf8');
        c.calls++; c.bytes += n; if (!text.startsWith('You are reviewing')) c.max = Math.max(c.max, n);
        opts.onResponse?.({ finish: 'complete' });
        return text.startsWith('You are reviewing') ? '{"relations":[]}' : '{"proposals":[]}';
    } };
    return c;
};

test('10,000 files, 95% structured: leftovers send one request per division within the bound, far fewer than the old path', { timeout: 600000 }, async t => {
    const lib = structuredLibrary();
    assert.equal(lib.doc.state.assets.length, 10000);
    const input = leftoverInput(proposalInput(lib.doc, lib.inventory, 'all'));
    const leftovers = counting();
    await proposeLeftovers(leftovers, input, {});
    assert.ok(leftovers.calls <= 3, `leftovers sent ${leftovers.calls} requests`);
    assert.ok(leftovers.max <= LEFTOVERS.MAX_PROMPT_BYTES);
    const old = counting();
    await proposeOrganization(old, proposalInput(lib.doc, lib.inventory, 'all'), {});
    t.diagnostic(`old path: ${old.calls} requests, ${old.bytes} prompt bytes; leftovers: ${leftovers.calls} requests, ${leftovers.bytes} prompt bytes`);
    assert.ok(leftovers.calls * 10 < old.calls && leftovers.bytes * 10 < old.bytes);
});

test('a division too big for one request splits into windows that each stay within the bound', async () => {
    const lib = structuredLibrary();
    const input = leftoverInput(proposalInput(lib.doc, lib.inventory, 'all'));
    const client = counting();
    const result = await proposeLeftovers(client, input, { maxPromptBytes: 4096 });
    assert.ok(client.calls > 3, 'windows were needed');
    assert.ok(client.max <= 4096, 'every window prompt fits the bound');
    assert.ok(result.coverage.windows > 3);
});
