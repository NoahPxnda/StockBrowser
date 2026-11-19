const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, tempSettings } = require('./helpers');
const { TvInfo, cleanShowName } = require('../plugin/core/tvinfo');
const { createTvDetailsAdapter, createDetailsAdapter } = require('../plugin/core/librarydetails');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const folders = require('../plugin/core/sources/folders');
const { digest } = require('../plugin/core/organizationjobs');

function fixture({ missingImages = false } = {}) {
    const dir = tempDir(), settings = tempSettings();
    const files = ['Example S01E01.mkv', 'Example S02E01.mkv', 'Example S00E01.mkv', 'Example E01.mkv', 'Example S01E99.mkv'].map(name => {
        const full = path.join(dir, name); fs.writeFileSync(full, 'fixture');
        return { path: full, name, top: dir, root: dir, rel: name, kind: 'video' };
    });
    const org = new LibraryOrganization({ file: path.join(dir, 'org.json') });
    org.refresh(files, settings, [], f => folders.asset(f, 'video'));
    const calls = [];
    const episodes = [0, 1, 2].map(season => ({ id: 10 + season, season, number: 1, name: `Episode ${season}`, summary: 'Summary', url: `https://www.tvmaze.com/episodes/${10 + season}`, image: season === 2 ? null : { medium: `https://static.tvmaze.com/ep${season}.jpg` } }));
    const tv = new TvInfo({ cacheDir: () => dir, fetchFn: async (url, opts) => {
        calls.push(url); assert.ok(opts.signal);
        const data = url.includes('/search/shows') ? [{ show: { id: 1, name: 'Example' } }]
            : url.includes('/seasons') ? [0, 1, 2].map(number => ({ id: 20 + number, number, name: number === 2 ? null : `Season ${number}`, image: { medium: `https://static.tvmaze.com/season${number}.jpg` } }))
            : url.includes('/episodes') ? episodes : { id: 1, name: 'Example', url: 'https://www.tvmaze.com/shows/1', image: { medium: 'https://static.tvmaze.com/show.jpg' } };
        if (missingImages) for (const item of Array.isArray(data) ? data : [data]) item.image = null;
        return { ok: true, status: 200, json: async () => data };
    } });
    let stages = 0;
    const covers = { manual: () => undefined, stage: async () => { stages++; return { blob: `${'a'.repeat(64)}.jpg` }; }, verify: () => true, file: blob => path.join(dir, blob) };
    const options = { file: path.join(dir, 'tv-details.json'), organization: org, tv, covers };
    const ctx = { runId: 'test', divisions: ['video'], inventory: org.current().state.assets.map(a => ({ key: a.key, fingerprint: digest(a) })), signal: new AbortController().signal, authorized: () => true, checkpointTo() {}, progressTo() {} };
    return { dir, files, org, tv, calls, covers, options, ctx, stages: () => stages };
}

test('TV details persist exact seasons, specials and fallback art without grouping or replay', async () => {
    const f = fixture(), before = structuredClone(f.org.current().state);
    const adapter = createTvDetailsAdapter(f.options);
    assert.equal((await adapter.run(f.ctx)).state, 'completed-with-exceptions');
    assert.deepEqual(f.org.current().state, before);
    const cards = f.files.map(x => ({ key: folders.asset(x, 'video').key, localFile: x.path }));
    const reopened = createTvDetailsAdapter(f.options);
    reopened.project(cards);
    assert.equal(cards[0].epTitle, 'Episode 1'); assert.equal(cards[1].epTitle, 'Episode 2');
    assert.equal(cards[2].season, 0); assert.equal(cards[1].artworkFallback, 'season');
    assert.equal(cards[3].epTitle, undefined); assert.equal(cards[4].epTitle, undefined);
    const calls = f.calls.length, stages = f.stages();
    await reopened.run(f.ctx);
    assert.equal(f.calls.length, calls); assert.equal(f.stages(), stages);
    assert.equal(reopened.outcomes('test').shows, 1);
    assert.equal(reopened.outcomes('test').episodes, 3);
    fs.appendFileSync(f.files[0].path, 'changed');
    const stale = [{ ...cards[0], epTitle: undefined }]; reopened.project(stale);
    assert.equal(stale[0].epTitle, undefined);
});

test('TV lookup rejects ambiguous identity and operational failures remain retryable', async () => {
    const f = fixture(); let mode = 'ambiguous';
    const tv = new TvInfo({ cacheDir: () => tempDir(), fetchFn: async () => mode === 'offline'
        ? { ok: false, status: 429 } : { ok: true, json: async () => [{ show: { id: 1, name: 'Example' } }, { show: { id: 2, name: 'Example' } }] } });
    assert.equal((await tv.lookup('Example')).outcome, 'ambiguous');
    mode = 'offline'; assert.equal((await tv.lookup('Example')).outcome, 'unavailable');
    const adapter = createTvDetailsAdapter({ ...f.options, tv });
    assert.equal((await adapter.run(f.ctx)).state, 'blocked');
    assert.equal(f.stages(), 0);
});

test('manual covers and manual clear survive projection; failed art retains text and retries', async () => {
    const f = fixture(); let fail = true;
    f.covers.manual = () => null;
    let adapter = createTvDetailsAdapter(f.options);
    await adapter.run(f.ctx); assert.equal(f.stages(), 0);
    const card = { key: f.org.current().state.assets[0].key, localFile: f.files[0].path, localThumb: 'manual' };
    adapter.project([card]); assert.equal(card.localThumb, 'manual'); assert.equal(card.epTitle, 'Episode 1');
    f.covers.manual = () => undefined;
    // A new run retries artwork, but uses the durable TVmaze response.
    const stage = f.covers.stage;
    f.covers.stage = async (...args) => fail ? { reason: 'offline' } : stage(...args);
    const ctx = { ...f.ctx, runId: 'art-retry' };
    adapter = createTvDetailsAdapter(f.options);
    assert.equal((await adapter.run(ctx)).state, 'blocked');
    const details = { key: card.key }; adapter.project([details]); assert.equal(details.epTitle, 'Episode 1');
    fail = false; assert.equal((await adapter.run(ctx)).state, 'completed-with-exceptions');
    adapter.project([details]); assert.equal(details.thumbIsArt, true);
});

test('pause and restart reuse completed show calls and images', async () => {
    const f = fixture(), controller = new AbortController();
    const ctx = { ...f.ctx, signal: controller.signal, progressTo: counts => { if (counts.processed) controller.abort(); } };
    assert.equal((await createTvDetailsAdapter(f.options).run(ctx)).state, 'paused');
    const calls = f.calls.length, stages = f.stages();
    assert.equal((await createTvDetailsAdapter(f.options).run(f.ctx)).state, 'completed-with-exceptions');
    assert.equal(f.calls.length, calls); assert.equal(f.stages(), stages);
    const aborted = new AbortController(); aborted.abort();
    assert.equal((await createTvDetailsAdapter(f.options).run({ ...f.ctx, signal: aborted.signal })).state, 'paused');
});

test('changed membership invalidates projections and only its show checkpoint', async () => {
    const f = fixture(), adapter = createTvDetailsAdapter(f.options);
    await adapter.run(f.ctx);
    const key = f.org.current().state.assets[0].key;
    f.org.change(s => { s.placements.find(p => p.assetKey === key).order = { value: 7, origin: 'manual' }; });
    const card = { key }; adapter.project([card]); assert.equal(card.epTitle, undefined);
    const calls = f.calls.length;
    await adapter.run(f.ctx); adapter.project([card]); assert.equal(card.epTitle, 'Episode 1');
    assert.equal(f.calls.length, calls, 'membership change reuses provider cache');
});

test('music and TV share one stage and aggregate progress without bypassing blocked music', async () => {
    const f = fixture(), video = createTvDetailsAdapter(f.options);
    let blocked = true;
    const music = { info: () => ({ sent: 'music', policy: 'test' }), outcomes: () => ({ changed: 2 }),
        run: async () => ({ state: blocked ? 'blocked' : 'completed', reason: 'unavailable', total: 2, processed: 2, exceptions: 0 }) };
    const combined = createDetailsAdapter({ music, video });
    const legacy = { ...f.ctx, divisions: ['music', 'video'] };
    assert.equal((await combined.run(legacy)).state, 'blocked'); assert.equal(f.calls.length, 0);
    blocked = false;
    const result = await combined.run(legacy);
    assert.equal(result.total, 3); assert.equal(result.processed, 3);
    assert.equal(result.state, 'completed-with-exceptions'); assert.equal(combined.outcomes('test').changed, 3);
});

for (const mode of ['offline', '429', '404', 'malformed']) test(`TVmaze ${mode} has a truthful outcome`, async () => {
    let calls = 0;
    const tv = new TvInfo({ cacheDir: () => dir, fetchFn: async () => {
        calls++;
        if (mode === 'offline') throw new Error('offline');
        if (mode === 'malformed') return { ok: true, json: async () => ({ invalid: true }) };
        return { ok: false, status: Number(mode) };
    } });
    const dir = tempDir();
    assert.equal((await tv.lookup('Unknown')).outcome, mode === '404' ? 'no-match' : 'unavailable');
    await tv.lookup('Unknown'); assert.equal(calls, mode === '404' ? 1 : 2);
});

test('TV lookup upgrades legacy cache, accepts nullable season names and forwards cancellation', async () => {
    const f = fixture(); await f.tv.lookup('Example');
    assert.equal(TvInfo.episode({ episodes: [{ season: 1, number: 1 }] }, null, 1), null);
    const dir = tempDir(); let aborted = false;
    const tv = new TvInfo({ cacheDir: () => dir, fetchFn: async (url, { signal }) => {
        await new Promise((resolve, reject) => signal.addEventListener('abort', () => { aborted = true; reject(signal.reason); }, { once: true }));
    } });
    tv.write('Example', { id: 1, name: 'Example', episodes: [] });
    const controller = new AbortController(), pending = tv.lookup('Example', { signal: controller.signal });
    controller.abort(); await assert.rejects(pending); assert.equal(aborted, true);
});

test('show and season groups share persisted art, preserve manual names and keep Music separate', async () => {
    const f = fixture(), ids = [1, 2, 3, 4].map(() => require('node:crypto').randomUUID());
    f.org.change(s => {
        s.groups.push({ id: ids[0], role: 'umbrella', division: 'video', label: { value: 'My show', origin: 'manual' } });
        for (let i = 0; i < 3; i++) {
            s.groups.push({ id: ids[i + 1], role: 'set', division: 'video', label: { value: `Season ${[1, 2, 0][i]}`, origin: 'manual' }, parent: { value: ids[0], origin: 'manual' } });
            s.placements[i].groupId = { value: ids[i + 1], origin: 'manual' };
        }
    });
    const before = structuredClone(f.org.current().state);
    await createTvDetailsAdapter(f.options).run(f.ctx);
    const adapter = createTvDetailsAdapter(f.options);
    const group = { id: ids[1], type: 'season' }, card = { key: ids[1], group, title: 'Season 1' };
    assert.ok(adapter.cover(group)); assert.ok(adapter.cover({ id: ids[0], type: 'series' }));
    assert.equal(adapter.cover({ id: 'music-group', type: 'album' }), null);
    adapter.project([card]); assert.equal(card.show, 'Example'); assert.equal(card.season, 1); assert.equal(card.title, 'Season 1');
    assert.deepEqual(f.org.current().state, before);
    f.covers.manual = id => id === ids[1] ? null : undefined;
    assert.equal(adapter.cover(group), null);
});

test('corrupt TV journals block without overwriting evidence or making calls', async () => {
    const f = fixture(), bytes = '{"version":1,"runId":"test","records":[{}]}';
    fs.writeFileSync(f.options.file, bytes);
    const result = await createTvDetailsAdapter(f.options).run(f.ctx);
    assert.equal(result.state, 'blocked'); assert.equal(result.reason, 'store');
    assert.equal(f.calls.length, 0); assert.equal(fs.readFileSync(f.options.file, 'utf8'), bytes);
});

test('a later selection retains details for assets outside its scope', async () => {
    const f = fixture(); await createTvDetailsAdapter(f.options).run(f.ctx);
    const second = { ...f.ctx, runId: 'second', inventory: f.ctx.inventory.slice(0, 1) };
    await createTvDetailsAdapter(f.options).run(second);
    const adapter = createTvDetailsAdapter(f.options), card = { key: f.ctx.inventory[1].key };
    adapter.project([card]); assert.equal(card.epTitle, 'Episode 2');
});

test('missing pictures preserve exact text details without invented artwork', async () => {
    const f = fixture({ missingImages: true }), adapter = createTvDetailsAdapter(f.options);
    await adapter.run(f.ctx);
    const card = { key: f.ctx.inventory[0].key }; adapter.project([card]);
    assert.equal(card.epTitle, 'Episode 1'); assert.equal(card.artworkFallback, 'none'); assert.equal(card.localThumb, undefined);
    assert.equal(f.stages(), 0);
});

test('duplicate episode versions in two roots remain distinct assets with one provider identity', async () => {
    const f = fixture(), root = path.join(f.dir, 'second-root'); fs.mkdirSync(root);
    const full = path.join(root, 'Example S01E01.mkv'); fs.writeFileSync(full, 'alternate');
    const files = [...f.files, { path: full, name: path.basename(full), top: root, root, rel: path.basename(full), kind: 'video' }];
    f.org.refresh(files, tempSettings(), [], x => folders.asset(x, 'video'));
    const ctx = { ...f.ctx, inventory: f.org.current().state.assets.map(a => ({ key: a.key, fingerprint: digest(a) })) };
    const adapter = createTvDetailsAdapter(f.options); await adapter.run(ctx);
    const out = adapter.outcomes('test'); assert.equal(out.shows, 1); assert.equal(out.episodes, 3); assert.equal(out.assets, 4);
    assert.equal(f.calls.filter(x => x.includes('/search/shows')).length, 1);
    const cards = [ctx.inventory[0], ctx.inventory.at(-1)].map(x => ({ key: x.key })); adapter.project(cards);
    assert.ok(cards.every(c => c.epTitle === 'Episode 1'));
});

test('stock clips without an episode or season marker are never targeted, looked up or counted as exceptions', async () => {
    const f = fixture();
    const clips = ['Drone beach sunrise 0042.mp4', 'City traffic timelapse.mov', 'clip_0123.mp4'].map(name => {
        const full = path.join(f.dir, name); fs.writeFileSync(full, 'fixture');
        return { path: full, name, top: f.dir, root: f.dir, rel: name, kind: 'video' };
    });
    f.org.refresh([...f.files, ...clips], tempSettings(), [], x => folders.asset(x, 'video'));
    const ctx = { ...f.ctx, inventory: f.org.current().state.assets.map(a => ({ key: a.key, fingerprint: digest(a) })) };
    const result = await createTvDetailsAdapter(f.options).run(ctx);
    assert.equal(result.total, 1, 'only the Example show is a target');
    assert.ok(!f.calls.some(u => /drone|city|clip/i.test(decodeURIComponent(u))), 'clip names are never sent to TVmaze');
});

test('YouTube ids and "E3 2014" are not episodes; show names lose a dangling bracket', async () => {
    const f = fixture();
    const extra = ['clip [E3qiyGyEBz0].mp4', 'E3 2014 keynote.mp4'].map(name => {
        const full = path.join(f.dir, name); fs.writeFileSync(full, 'fixture');
        return { path: full, name, top: f.dir, root: f.dir, rel: name, kind: 'video' };
    });
    f.org.refresh([...f.files, ...extra], tempSettings(), [], x => folders.asset(x, 'video'));
    const ctx = { ...f.ctx, inventory: f.org.current().state.assets.map(a => ({ key: a.key, fingerprint: digest(a) })) };
    assert.equal((await createTvDetailsAdapter(f.options).run(ctx)).total, 1);
    assert.equal(cleanShowName('Show (2005) '), 'Show'); assert.equal(cleanShowName('Show ('), 'Show'); assert.equal(cleanShowName('Show ['), 'Show');
});
