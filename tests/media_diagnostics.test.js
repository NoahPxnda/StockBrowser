const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Searcher, SOURCES } = require('../plugin/core/search');
const { Library } = require('../plugin/core/library');
const { DevLog } = require('../plugin/core/devlog');
const { tempSettings, fakeFetch, tempDir } = require('./helpers');

function recorder() {
    const events = [];
    return { events, begin(area, event, detail) {
        let finished = false;
        return (error = null, extra = {}) => {
            if (finished) return;
            finished = true;
            events.push({ area, event, ...detail, ...extra, error });
        };
    } };
}

test('search diagnostics preserve provider results, cache, retries, failures and cancellation', async t => {
    const original = SOURCES.nasa;
    t.after(() => { SOURCES.nasa = original; });
    const log = recorder();
    let failure;
    let calls = 0;
    const result = { items: [{ key: 'private-title' }], hasMore: false, retries: 2 };
    SOURCES.nasa = { ...original, search: async () => { calls++; if (failure) throw failure; return result; } };
    const searcher = new Searcher(tempSettings(), undefined, log);
    const params = { query: 'private-query', kind: 'video' };
    assert.equal(await searcher.searchOne('nasa', params), result);
    assert.equal(await searcher.searchOne('nasa', params), result);
    assert.equal(calls, 1);
    assert.deepEqual(log.events.map(e => [e.cacheHit, e.resultCount, e.retries]), [[false, 1, 2], [true, 1, 2]]);
    failure = Object.assign(new Error('provider failed'), { code: 'HTTP_429', retries: 1 });
    await assert.rejects(searcher.searchOne('nasa', { ...params, page: 2 }), e => e === failure);
    assert.equal(log.events.at(-1).error, failure);
    assert.equal(log.events.at(-1).retries, 1);
    failure = Object.assign(new Error('cancelled'), { name: 'AbortError' });
    await assert.rejects(searcher.searchOne('nasa', { ...params, page: 3 }), e => e === failure);
    assert.equal(log.events.at(-1).error, failure);
    assert.ok(!JSON.stringify(log.events).includes('private-'));
});

test('media stages link IPC operations, persist failure codes and omit private content', async t => {
    const original = SOURCES.nasa;
    t.after(() => { SOURCES.nasa = original; });
    const dir = tempDir();
    const log = new DevLog(dir);
    t.after(() => log.close());
    const failure = Object.assign(new Error('private-query /private/file.mov https://private.example/'), { code: 'EACCES' });
    SOURCES.nasa = { ...original, search: async () => { throw failure; } };
    const settings = tempSettings();
    const searcher = new Searcher(settings, undefined, log);
    const lib = new Library(settings, undefined, log);
    await log.time('ipc', 'media.test', async () => {
        await assert.rejects(searcher.searchOne('nasa', { query: 'private-query', kind: 'video' }), e => e === failure);
        assert.throws(() => lib.mutate(() => { throw failure; }), e => e === failure);
        assert.deepEqual(lib.list({ query: 'private-query' }), []);
    });
    const cancelled = Object.assign(new Error('private-query cancelled'), { name: 'AbortError' });
    SOURCES.nasa = { ...original, search: async () => { throw cancelled; } };
    await assert.rejects(searcher.searchOne('nasa', { query: 'private-query', kind: 'video' }), e => e === cancelled);
    log.flush(true);
    const text = fs.readFileSync(path.join(dir, 'dev.log'), 'utf8');
    const rows = text.trim().split('\n').map(JSON.parse);
    const outer = rows.find(row => row.event === 'media.test');
    assert.equal(rows.find(row => row.event === 'provider' && row.outcome === 'cancelled').lvl, 'info');
    for (const event of ['provider', 'write', 'list']) {
        const row = rows.find(row => row.event === event);
        assert.ok(row, event);
        assert.equal(row.operationId, outer.operationId);
        assert.equal(typeof row.ms, 'number');
        if (event !== 'list') assert.equal(row.code, 'EACCES');
    }
    assert.doesNotMatch(text, /private-query|private.example|file.mov|private-id/);
});

test('library diagnostics preserve sync lists, saves, reuse, derivation and filesystem failures', async () => {
    const settings = tempSettings();
    const log = recorder();
    const asset = { key: 'nasa:video:private-id', source: 'nasa', kind: 'video', id: 'private-id', title: 'private-title',
        variants: [{ quality: '1080p', ext: 'mp4', url: 'https://private.example/file' }] };
    const lib = new Library(settings, fakeFetch({ 'https://private.example/file': Buffer.from('media') }), log);
    const saved = await lib.ensure(asset);
    assert.equal(saved.reused, false);
    assert.equal((await lib.ensure(asset)).reused, true);
    const listed = lib.list();
    assert.ok(Array.isArray(listed));
    assert.equal(listed.length, 1);
    const list = log.events.find(e => e.event === 'list');
    assert.equal(list.entryCount, 1);
    assert.equal(list.resultCount, 1);
    assert.deepEqual(log.events.filter(e => e.event === 'ensure').map(e => e.cacheHit), [false, true]);
    let made = 0;
    const make = async (input, target) => { made++; fs.copyFileSync(input, target); };
    assert.equal((await lib.ensureDerived(asset.key, saved, 'peak', make)).reused, false);
    assert.equal((await lib.ensureDerived(asset.key, saved, 'peak', make)).reused, true);
    assert.equal(made, 1);
    assert.deepEqual(log.events.filter(e => e.event === 'derived').map(e => e.cacheHit), [false, true]);
    const failure = Object.assign(new Error('write failed'), { code: 'EACCES' });
    assert.throws(() => lib.mutate(() => { throw failure; }), e => e === failure);
    assert.equal(log.events.at(-1).error, failure);
    const cancelled = Object.assign(new Error('cancelled'), { name: 'AbortError', code: 'CANCELLED' });
    await assert.rejects(lib.ensure({ ...asset, key: 'another', variants: [{ downloader: 'fake', quality: '1080p' }] }, {
        externalDownload: async () => { throw cancelled; },
    }), e => e === cancelled);
    assert.equal(log.events.at(-1).error, cancelled);
    const badRoot = path.join(settings.get('libraryDir'), 'blocked');
    fs.writeFileSync(badRoot, 'file');
    settings.update({ libraryDir: badRoot });
    assert.throws(() => lib.mutate(() => {}));
    assert.ok(log.events.at(-1).error.code);
    assert.equal(log.events.at(-1).phase, 'write');
    const details = log.events.map(({ error, ...detail }) => detail);
    assert.ok(!JSON.stringify(details).includes('private'));
    assert.ok(!JSON.stringify(details).includes(settings.get('libraryDir')));
});
