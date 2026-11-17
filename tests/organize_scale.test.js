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
