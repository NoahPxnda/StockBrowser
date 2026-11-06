const test = require('node:test');
const assert = require('node:assert/strict');
const { createOrganizeRun } = require('../plugin/core/organizerun');

const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const empty = { series: [], clips: [], tracks: [], sounds: [], albums: [] };
function fixture({ input = async () => empty, ask = async () => '{}' } = {}) {
    const writes = [];
    const values = { aiProvider: 'fake', groupOverrides: {} };
    const run = createOrganizeRun({
        settings: { get: k => values[k], update: patch => { Object.assign(values, patch); writes.push(patch); } },
        folderSource: { organizeInput: input, soundKeyOf: p => p },
        ai: { connection: () => ({}), AiClient: class { ask(...args) { return ask(...args); } } },
        musicInfo: { albumCached: () => true }, albumExists: async () => true,
        tags: { add() {} }, tv: { forget() {} }, searcher: { cache: { clear() {} } }, progressTo() {},
    });
    return { run, writes };
}

test('run excludes another start while folder scanning is pending', async () => {
    const scan = deferred();
    const { run } = fixture({ input: () => scan.promise });
    const first = run.map();
    await assert.rejects(run.map(), /already running/);
    await assert.rejects(run.fixAlbums(), /already running/);
    run.cancel();
    scan.resolve(empty);
    await assert.rejects(first, /cancel/i);
    const next = await run.map();
    assert.ok(next.id);
    assert.throws(() => run.apply({ id: next.id }), /out of date/);
    await run.sort({ id: next.id, list: next.list });
    run.apply({ id: next.id });
});

test('refinement excludes Apply and other AI steps until completion', async () => {
    const answer = deferred();
    const { run, writes } = fixture({ ask: () => answer.promise });
    const review = await run.fixAlbums();
    const pending = run.refine({ id: review.id, text: 'Keep these groups' });
    assert.throws(() => run.apply({ id: review.id }), /already running/);
    await assert.rejects(run.map(), /already running/);
    await assert.rejects(run.sort({ id: review.id }), /already running/);
    await assert.rejects(run.refine({ id: review.id, text: 'Again' }), /already running/);
    assert.equal(writes.length, 0);
    answer.resolve('{}');
    await pending;
    run.apply({ id: review.id });
    assert.equal(writes.length, 1);
    assert.throws(() => run.apply({ id: review.id }), /out of date/);
});

test('Cancel invalidates a pending refinement and rejects its late answer', async () => {
    const answer = deferred();
    const { run, writes } = fixture({ ask: () => answer.promise });
    const review = await run.fixAlbums();
    const pending = run.refine({ id: review.id, text: 'Rename' });
    run.cancel();
    answer.resolve('{}');
    await assert.rejects(pending, /cancel/i);
    assert.throws(() => run.apply({ id: review.id }), /out of date/);
    assert.equal(writes.length, 0);
});

test('failed refinement leaves Review usable', async () => {
    const { run, writes } = fixture({ ask: async () => { throw new Error('AI unavailable'); } });
    const review = await run.fixAlbums();
    await assert.rejects(run.refine({ id: review.id, text: 'Rename' }), /AI unavailable/);
    run.apply({ id: review.id });
    assert.equal(writes.length, 1);
});

test('Cancel at the Franchise list stops independent follow-up questions', async () => {
    const answer = deferred();
    const asked = deferred();
    let musicCalls = 0;
    const { run, writes } = fixture({
        input: async () => ({ ...empty, tracks: [1, 2].map(i => ({ path: `/m/${i}.mp3`, name: `Song ${i}`, title: `Song ${i}`, folder: '/m' })) }),
        ask: async text => {
            if (/a track may already carry/.test(text)) { musicCalls++; asked.resolve(); return answer.promise; }
            return '{}';
        },
    });
    const list = await run.map();
    await asked.promise;
    run.cancel();
    answer.resolve('{"1":"mixed"}');
    // Let the independent worker settle; Cancel must prevent a per-track follow-up.
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(musicCalls, 1);
    await assert.rejects(run.sort({ id: list.id, list: [] }), /out of date/);
    assert.equal(writes.length, 0);
});
