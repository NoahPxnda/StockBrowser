const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, tempSettings } = require('./helpers');
const { TvInfo } = require('../plugin/core/tvinfo');
const { FilmInfo } = require('../plugin/core/filminfo');
const { createTvDetailsAdapter, createFilmDetailsAdapter, createDetailsAdapter } = require('../plugin/core/librarydetails');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const folders = require('../plugin/core/sources/folders');
const { digest } = require('../plugin/core/organizationjobs');

const hit = (id, title, date) => ({ id, title, original_title: title, release_date: date, poster_path: `/p${id}.jpg`, overview: `About ${title}` });
function fixture({ names = ['Heat (1995).mkv', 'Example S01E01.mkv', 'Dune (2020).mkv', 'Alien (1979).mkv'], key = 'a'.repeat(32), status = 200 } = {}) {
    const dir = tempDir(), settings = tempSettings();
    const files = names.map(name => { const full = path.join(dir, name); fs.writeFileSync(full, 'fixture'); return { path: full, name, top: dir, root: dir, rel: name, kind: 'video' }; });
    const org = new LibraryOrganization({ file: path.join(dir, 'org.json') });
    const refresh = () => org.refresh(files, settings, [], f => folders.asset(f, 'video'));
    refresh();
    const tvCalls = [], filmCalls = [], opts = { status, key };
    const tv = new TvInfo({ cacheDir: () => dir, fetchFn: async url => {
        tvCalls.push(url);
        const data = url.includes('/search/shows') ? [{ show: { id: 1, name: decodeURIComponent(url.split('q=')[1]) } }] : url.includes('/seasons') ? [{ id: 20, number: 1, name: 'S1', image: null }]
            : url.includes('/episodes') ? [{ id: 10, season: 1, number: 1, name: 'Pilot', summary: 'Sum', image: null }] : { id: 1, name: 'Example', image: null };
        return { ok: true, status: 200, json: async () => data };
    } });
    const films = new FilmInfo({ cacheDir: () => dir, key: () => opts.key, fetchFn: async url => {
        filmCalls.push(url); const u = new URL(url), y = u.searchParams.get('primary_release_year');
        const all = [hit(1, 'Heat', '1995-12-15'), hit(2, 'Dune', '2021-10-22'), hit(3, 'Alien', '1979-05-25')].filter(r => r.title === u.searchParams.get('query') && r.release_date.startsWith(y));
        return { ok: opts.status < 400, status: opts.status, json: async () => opts.status === 200 ? { results: all } : {} };
    } });
    const staged = [], manual = new Set();
    const alien = org.current().state.assets.find(a => a.path.endsWith('Alien (1979).mkv'));
    if (alien) { manual.add(alien.key); manual.add(org.current().state.placements.find(p => p.assetKey === alien.key)?.groupId.value); }
    const covers = { manual: id => manual.has(id) ? 'x' : undefined, stage: async ({ url }) => { staged.push(url); return { blob: `${'b'.repeat(64)}.jpg` }; }, verify: () => true, file: blob => path.join(dir, blob) };
    const options = { file: path.join(dir, 'film-details.json'), organization: org, films, covers };
    const ctx = { runId: 'r1', divisions: ['video'], inventory: org.current().state.assets.map(a => ({ key: a.key, fingerprint: digest(a) })), signal: new AbortController().signal, authorized: () => true, checkpointTo() {}, progressTo() {} };
    const cards = () => files.map(x => ({ key: folders.asset(x, 'video').key, localFile: x.path }));
    return { dir, files, org, refresh, tv, tvCalls, filmCalls, opts, staged, covers, options, ctx, cards, films };
}
const tvOptions = f => ({ ...f.options, file: path.join(f.dir, 'tv.json'), tv: f.tv });
const idle = { run: async () => ({ state: 'completed', total: 0, processed: 0, exceptions: 0 }), info: () => ({ sent: '', policy: '' }), outcomes: () => ({}) };

test('film details match one exact title-year, keep TV separate, hold remakes for review and keep manual artwork', async () => {
    const f = fixture(), before = f.files.map(x => [fs.readFileSync(x.path), fs.statSync(x.path).mtimeMs]);
    const all = createDetailsAdapter({ music: idle, video: createTvDetailsAdapter(tvOptions(f)), film: createFilmDetailsAdapter(f.options) });
    assert.equal((await all.run(f.ctx)).state, 'completed-with-exceptions');
    const cards = f.cards(); createFilmDetailsAdapter(f.options).project(cards); createTvDetailsAdapter(tvOptions(f)).project(cards);
    assert.equal(cards[0].film, 'Heat'); assert.equal(cards[0].attribution.label, 'TMDB'); assert.ok(cards[0].localThumb && cards[0].thumbIsArt);
    assert.equal(cards[1].epTitle, 'Pilot'); assert.equal(cards[1].attribution.label, 'TVmaze'); assert.equal(cards[1].film, undefined);
    assert.ok(f.tvCalls.every(u => !/Heat|Dune/.test(u)), 'TVmaze is never asked about films');
    assert.equal(cards[2].film, undefined); assert.equal(cards[2].localThumb, undefined);
    assert.equal(cards[3].film, 'Alien'); assert.equal(cards[3].localThumb, undefined);
    assert.ok(f.filmCalls.every(u => u.includes('primary_release_year')));
    assert.deepEqual(f.staged, ['https://image.tmdb.org/t/p/w500/p1.jpg']);
    assert.deepEqual(f.files.map(x => [fs.readFileSync(x.path), fs.statSync(x.path).mtimeMs]), before);
    const out = createFilmDetailsAdapter(f.options).outcomes('r1');
    assert.equal(out.changed, 2); assert.equal(out.review, 1); assert.equal(out.films, 2);
});

test('no key, rejected key and outages are reported truthfully, and recovery needs no repeat work', async () => {
    const f = fixture({ names: ['Heat (1995).mkv'], key: '' }), adapter = createFilmDetailsAdapter(f.options);
    const first = await adapter.run(f.ctx);
    assert.deepEqual([first.state, first.exceptions], ['completed', 0]); assert.equal(f.filmCalls.length, 0);
    assert.equal(adapter.outcomes('r1').nokey, 1); assert.equal(adapter.outcomes('r1').unmatched, 0);
    f.opts.key = 'a'.repeat(32); f.opts.status = 401;
    let r = await adapter.run(f.ctx); assert.deepEqual([r.state, r.reason], ['blocked', 'authorization']);
    f.opts.status = 429;
    r = await adapter.run(f.ctx); assert.deepEqual([r.state, r.reason], ['blocked', 'unavailable']);
    assert.equal(adapter.outcomes('r1').failed, 1);
    f.opts.status = 200;
    assert.equal((await adapter.run(f.ctx)).state, 'completed');
    const calls = f.filmCalls.length, staged = f.staged.length;
    assert.equal((await createFilmDetailsAdapter(f.options).run(f.ctx)).state, 'completed');
    assert.equal(f.filmCalls.length, calls); assert.equal(f.staged.length, staged);
});

test('old evidence expires, and a corrupt journal blocks without being overwritten', async () => {
    const f = fixture({ names: ['Heat (1995).mkv', 'Alien (1979).mkv'] });
    await createFilmDetailsAdapter(f.options).run(f.ctx);
    const journal = JSON.parse(fs.readFileSync(f.options.file, 'utf8'));
    journal.records.forEach(r => { r.fetchedAt = Date.now() - 181 * 24 * 3600 * 1000; });
    fs.writeFileSync(f.options.file, JSON.stringify(journal));
    const cards = f.cards(); createFilmDetailsAdapter(f.options).project(cards);
    assert.equal(cards[0].film, undefined, 'expired evidence is not shown');
    fs.writeFileSync(f.options.file, '{broken');
    const result = await createFilmDetailsAdapter(f.options).run(f.ctx);
    assert.deepEqual([result.state, result.reason], ['blocked', 'store']);
    assert.equal(fs.readFileSync(f.options.file, 'utf8'), '{broken');
});

test('a changed file is refetched alone, and assets outside a later selection keep their details', async () => {
    const f = fixture({ names: ['Heat (1995).mkv', 'Alien (1979).mkv'] });
    await createFilmDetailsAdapter(f.options).run(f.ctx);
    const alienKey = folders.asset(f.files[1], 'video').key;
    await createFilmDetailsAdapter(f.options).run({ ...f.ctx, runId: 'r2', inventory: f.ctx.inventory.filter(i => i.key === alienKey) });
    let cards = f.cards(); createFilmDetailsAdapter(f.options).project(cards);
    assert.equal(cards[0].film, 'Heat'); assert.equal(cards[1].film, 'Alien');
    fs.appendFileSync(f.files[0].path, 'more');
    cards = f.cards(); createFilmDetailsAdapter(f.options).project(cards);
    assert.equal(cards[0].film, undefined, 'changed file drops its evidence'); assert.equal(cards[1].film, 'Alien');
});

test('a strong catalog match raises a source group to high evidence and leaves hand-made groups alone', async () => {
    const f = fixture({ names: ['Heat (1995).mkv', 'Dune (2020).mkv', 'Alien (1979).mkv'] });
    const names = { heat: 'Heat (1995).mkv', dune: 'Dune (2020).mkv', alien: 'Alien (1979).mkv' };
    // Each file sits in its own source group at medium confidence; the hand-made one is a manual placement.
    f.org.change(s => {
        for (const [id, name] of Object.entries(names)) {
            s.groups.push({ id, role: 'set', division: 'video', label: { value: id, origin: 'source' }, metadata: { value: { evidence: { level: 'medium', reasons: ['loose-files'] } }, origin: 'source' } });
            const a = s.assets.find(x => x.path.endsWith(name));
            s.placements.find(p => p.assetKey === a.key).groupId = { value: id, origin: id === 'alien' ? 'manual' : 'source' };
        }
    }, undefined, 'manual');
    const heat = 'heat', dune = 'dune', alien = 'alien';
    const lastManual = f.org.store.load().lastManualRevision;
    assert.equal((await createFilmDetailsAdapter(f.options).run(f.ctx)).state, 'completed-with-exceptions');
    const level = id => f.org.current().state.groups.find(g => g.id === id).metadata.value.evidence;
    assert.deepEqual(level(heat), { level: 'high', reasons: ['catalog'] });
    assert.equal(level(dune).level, 'medium', 'an unmatched title keeps its confidence');
    assert.equal(level(alien).level, 'medium', 'a group with a manual decision is untouched');
    assert.equal(f.org.store.load().lastManualRevision, lastManual, 'the write is not a manual commit, so Undo organize still works');
});

test('an exact show match raises its source group to high evidence', async () => {
    const f = fixture({ names: ['Example S01E01.mkv'] });
    f.org.change(s => {
        s.groups.push({ id: 'show', role: 'set', division: 'video', label: { value: 'Example', origin: 'source' }, metadata: { value: { evidence: { level: 'medium', reasons: ['show-from-names'] } }, origin: 'source' } });
        s.placements[0].groupId = { value: 'show', origin: 'source' };
    }, undefined, 'manual');
    await createTvDetailsAdapter(tvOptions(f)).run(f.ctx);
    assert.deepEqual(f.org.current().state.groups.find(g => g.id === 'show').metadata.value.evidence, { level: 'high', reasons: ['catalog'] });
});
