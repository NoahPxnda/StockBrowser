const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tempDir } = require('./helpers');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { createOrganizeRun } = require('../plugin/core/organizerun');
const { createCovers, evidence, stage, releaseEvidence } = require('../plugin/core/enrichmentcovers');

const HOSTS = /^https:\/\/(coverartarchive\.org|archive\.org|[\w.-]+\.archive\.org|[\w-]+\.mzstatic\.com|[\w-]+\.dzcdn\.net)\//;
const MBID = '11111111-2222-3333-4444-555555555555', MBID2 = '66666666-2222-3333-4444-555555555555';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('jpeg body')]);
const decode = buf => (buf.length > 4 && buf[0] === 0xff ? { width: 500, height: 500 } : null);
const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const image = (buf = JPEG, type = 'image/jpeg') => new Response(buf, { headers: { 'content-type': type } });
const mb = (...releases) => ({ releases: releases.map(([id, title, artist, date]) => ({ id, title, date, score: 100, 'artist-credit': [{ name: artist }] })) });

// A fake network: routes by URL prefix, counts every request.
function net(routes) {
    const calls = [];
    const fn = async (url, opts = {}) => {
        calls.push(url);
        for (const [prefix, reply] of Object.entries(routes)) if (url.startsWith(prefix)) return typeof reply === 'function' ? reply(url, opts) : reply.clone();
        return new Response('nope', { status: 404 });
    };
    fn.calls = calls;
    return fn;
}
const standard = () => net({
    'https://musicbrainz.org/': json(mb([MBID, 'Real Album', 'Real Artist', '2001-05-01'])),
    'https://itunes.apple.com/': json({ results: [] }),
    'https://api.deezer.com/': json({ data: [] }),
    'https://coverartarchive.org/': image(),
});
const now = f => f();

test('release evidence retains competing editions, scoped work credits and unconfirmed image metadata', async () => {
    const recording = '77777777-2222-3333-4444-555555555555', composer = '88888888-2222-3333-4444-555555555555';
    const work = '99999999-2222-3333-4444-555555555555';
    const release = id => ({ id, title: 'Album', 'artist-credit': [{ name: 'Performer', artist: { id: MBID, name: 'Performer' } }],
        media: [{ position: 1, tracks: [{ position: 1, title: 'Theme', length: 120000, recording: { id: recording,
            'artist-credit': [], relations: [{ type: 'performance', work: { id: work, relations: [{ type: 'composer', artist: { id: composer, name: 'Composer' } }] } }] } }] }] });
    const fetchFn = net({
        'https://musicbrainz.org/ws/2/release/?': json({ releases: [{ id: MBID }, { id: MBID2 }, { id: 'https://evil.example' }] }),
        [`https://musicbrainz.org/ws/2/release/${MBID}?`]: json(release(MBID)),
        [`https://musicbrainz.org/ws/2/release/${MBID2}?`]: json(release(MBID2)),
        'https://coverartarchive.org/': json({ images: [{ id: 42, front: true, approved: true, types: ['Front'], comment: 'Blu-ray package', image: 'https://evil.example/picture.jpg' }] }),
    });
    const result = await releaseEvidence({ queries: ['release:"Album"'] }, { fetchFn, politely: now });
    assert.equal(result.searchState, 'completed');
    assert.equal(result.releases.length, 2);
    assert.deepEqual(result.releases[0].tracks[0].composers, [{ id: composer, name: 'Composer' }]);
    assert.deepEqual(result.releases[0].tracks[0].artists, []);
    assert.deepEqual(result.releases[0].tracks[0].workIds, [work]);
    assert.equal(result.releases[0].tracks[0].duration, 120);
    assert.equal(result.releases[0].artwork[0].comment, 'Blu-ray package');
    assert.equal(result.releases[0].artwork[0].image, undefined);
    assert.equal(fetchFn.calls.length, 5);
    assert.ok(fetchFn.calls.every(url => /^https:\/\/(musicbrainz|coverartarchive)\.org\//.test(url)));
});

test('release search failure, empty success and exhausted request budget remain distinct', async () => {
    const empty = await releaseEvidence({ queries: ['release:"Album"'] }, { fetchFn: async () => json({ releases: [] }), politely: now });
    assert.equal(empty.searchState, 'completed');
    assert.deepEqual(empty.releases, []);
    const failed = await releaseEvidence({ queries: ['release:"Album"'] }, { fetchFn: async () => new Response('busy', { status: 503 }), politely: now });
    assert.equal(failed.searchState, 'incomplete');
    let calls = 0;
    const exhausted = await releaseEvidence({ queries: ['release:"Album"'] }, { fetchFn: async () => { calls++; return json({ releases: [{ id: MBID }] }); }, politely: now, budget: { remaining: 1, cache: new Map() } });
    assert.equal(calls, 1);
    assert.equal(exhausted.searchState, 'incomplete');
    assert.deepEqual(exhausted.releases, []);
});

test('release lookups reject malformed identities and oversized or escaping metadata responses', async () => {
    for (const reply of [
        () => json({ releases: [{ id: { toString: 'not callable' } }] }),
        () => json({ releases: 'not a list' }),
        () => new Response('{}', { headers: { 'content-length': String(5 * 1024 * 1024) } }),
        () => new Response(null, { status: 302, headers: { location: 'https://evil.example/metadata' } }),
    ]) {
        const calls = [];
        const result = await releaseEvidence({ queries: ['release:"Album"'] }, { fetchFn: async url => { calls.push(url); return reply(); }, politely: now });
        assert.deepEqual(result.releases, []);
        assert.ok(calls.every(url => url.startsWith('https://musicbrainz.org/')));
    }
});

test('successful release evidence is reused only through the explicitly shared preview budget', async () => {
    const fetchFn = net({
        'https://musicbrainz.org/ws/2/release/?': json({ releases: [{ id: MBID }] }),
        [`https://musicbrainz.org/ws/2/release/${MBID}?`]: json({ id: MBID, title: 'Album', media: [{ position: 1, tracks: [] }] }),
        'https://coverartarchive.org/': () => new Response('missing', { status: 404 }),
    });
    const budget = { remaining: 32, cache: new Map() };
    const a = await releaseEvidence({ queries: ['release:"Album"'] }, { fetchFn, politely: now, budget });
    const b = await releaseEvidence({ queries: ['release:"Album"'] }, { fetchFn, politely: now, budget });
    assert.deepEqual(b, a);
    assert.equal(fetchFn.calls.length, 3);
    assert.equal(budget.remaining, 29);
    assert.equal(a.releases[0].artworkState, 'completed');
    assert.deepEqual(a.releases[0].artwork, []);
});

test('release lookup cancellation propagates and invalid queries never reach a service', async () => {
    let calls = 0;
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(releaseEvidence({ queries: ['release:"Album"'] }, { signal: controller.signal, fetchFn: async () => { calls++; } }), error => error.cancelled === true);
    await assert.rejects(releaseEvidence({ queries: ['release:"C:/private/file"'] }, { fetchFn: async () => { calls++; } }), /Invalid album query/);
    assert.equal(calls, 0);
});

test('evidence keeps exact album and artist identity only, in at most three searches', async () => {
    const fetchFn = net({
        'https://musicbrainz.org/': json(mb([MBID, 'Real Album', 'Real Artist', '2001'], ['not-a-uuid', 'Real Album', 'Real Artist', '2001'], [MBID2, 'Real Album (Deluxe)', 'Real Artist', '2002'])),
        'https://itunes.apple.com/': json({ results: [{ collectionId: 9, collectionName: 'Real Album', artistName: 'Real Artist', artworkUrl100: 'https://is1.mzstatic.com/a/100x100bb.jpg' }, { collectionId: 10, collectionName: 'Real Album', artistName: 'Real Artist', artworkUrl100: 'https://evil.example/a/100x100bb.jpg' }] }),
        'https://api.deezer.com/': json({ data: [{ id: 5, title: 'Real Album', artist: { name: 'Someone Else' }, cover_xl: 'https://cdn.dzcdn.net/x.jpg' }] }),
        'https://store.steampowered.com/': json({ items: [] }),
    });
    const r = await evidence({ album: 'Real Album', artist: 'Real Artist' }, { fetchFn, politely: now });
    assert.deepEqual(r.options.map(o => `${o.source}:${o.sourceId}`), [`musicbrainz:${MBID}`, 'itunes:9']);
    assert.equal(r.ambiguous, false);
    assert.equal(fetchFn.calls.length, 3);
    assert.ok(!fetchFn.calls.some(u => /steam|theaudiodb/.test(u)));
});

test('two distinct releases with the same identity from one source abstain', async () => {
    const fetchFn = net({ 'https://musicbrainz.org/': json(mb([MBID, 'Real Album', 'Real Artist', '2001'], [MBID2, 'Real Album', 'Real Artist', '2009'])), 'https://itunes.apple.com/': json({ results: [] }), 'https://api.deezer.com/': json({ data: [] }) });
    const r = await evidence({ album: 'Real Album', artist: 'Real Artist' }, { fetchFn, politely: now });
    assert.deepEqual(r.options, []);
    assert.equal(r.ambiguous, true);
});

test('oversized and failing responses yield no evidence instead of unbounded parsing', async () => {
    const huge = () => new Response(JSON.stringify({ releases: [] }), { headers: { 'content-length': String(50 * 1024 * 1024) } });
    const fetchFn = net({ 'https://musicbrainz.org/': huge, 'https://itunes.apple.com/': () => { throw new Error('offline'); }, 'https://api.deezer.com/': new Response('x', { status: 500 }) });
    const r = await evidence({ album: 'A', artist: 'B' }, { fetchFn, politely: now });
    assert.deepEqual(r.options, []);
});

const option = { source: 'musicbrainz', sourceId: MBID, album: 'Real Album', artist: 'Real Artist', url: `https://coverartarchive.org/release/${MBID}/front-500` };
const stageWith = (fetchFn, extra = {}) => stage(option, { fetchFn, decode, hosts: HOSTS, dir: path.join(tempDir(), 'ai'), ...extra });

test('staging writes one immutable content-addressed blob', async () => {
    const dir = path.join(tempDir(), 'ai');
    const r = await stage(option, { fetchFn: standard(), decode, hosts: HOSTS, dir });
    const hash = crypto.createHash('sha256').update(JPEG).digest('hex');
    assert.equal(r.blob, `${hash}.jpg`);
    assert.deepEqual(fs.readFileSync(path.join(dir, r.blob)), JPEG);
    const again = await stage(option, { fetchFn: standard(), decode, hosts: HOSTS, dir });
    assert.equal(again.blob, r.blob);
    assert.deepEqual(fs.readdirSync(dir), [r.blob], 'no temp files left');
});

test('staging rejects redirect escapes, credentials, ports, bad images and oversize bodies', async () => {
    const redirect = to => () => new Response(null, { status: 302, headers: { location: to } });
    const cases = {
        'redirect to unapproved host': net({ 'https://coverartarchive.org/': redirect('https://evil.example/x.jpg') }),
        'redirect to http': net({ 'https://coverartarchive.org/': redirect('http://archive.org/x.jpg') }),
        'redirect with credentials': net({ 'https://coverartarchive.org/': redirect('https://u:p@archive.org/x.jpg') }),
        'redirect to a port': net({ 'https://coverartarchive.org/': redirect('https://archive.org:8443/x.jpg') }),
        'redirect loop': net({ 'https://coverartarchive.org/': redirect('https://archive.org/a'), 'https://archive.org/': redirect('https://archive.org/b') }),
        'wrong type': net({ 'https://coverartarchive.org/': image(JPEG, 'text/html') }),
        'bad signature': net({ 'https://coverartarchive.org/': image(Buffer.from('GIF89a....'), 'image/jpeg') }),
        'empty': net({ 'https://coverartarchive.org/': image(Buffer.alloc(0)) }),
        'oversize': net({ 'https://coverartarchive.org/': image(Buffer.concat([JPEG, Buffer.alloc(8 * 1024 * 1024)])) }),
        'undecodable': net({ 'https://coverartarchive.org/': image() }),
    };
    for (const [name, fetchFn] of Object.entries(cases)) {
        const r = await stageWith(fetchFn, name === 'undecodable' ? { decode: () => null } : {});
        assert.equal(r.blob, undefined, name);
        assert.ok(r.reason, name);
    }
    const huge = await stageWith(net({ 'https://coverartarchive.org/': image() }), { decode: () => ({ width: 20000, height: 20000 }) });
    assert.equal(huge.blob, undefined);
});

test('a full cache skips staging and keeps existing blobs', async () => {
    const dir = path.join(tempDir(), 'ai');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'old'), 'x');
    const r = await stage(option, { fetchFn: standard(), decode, hosts: HOSTS, dir, cacheLimit: 5 });
    assert.match(r.reason, /cache/i);
    assert.deepEqual(fs.readdirSync(dir), ['old']);
});

const both = (album, artist) => ({ album, album_artist: artist });
function fixture({ tags = [both('Real Album', 'Real Artist'), both('Real Album', 'Real Artist')], fetchFn = standard(), hasArt = async () => false, values = {}, choose = c => c.filter(x => x.kind === 'cover' || x.field).map(x => x.token) } = {}) {
    const dir = tempDir();
    const root = path.join(dir, 'music'), dirOf = path.join(root, 'folder');
    fs.mkdirSync(dirOf, { recursive: true });
    const meta = new Map();
    const mine = tags.map((tag, i) => { const full = path.join(dirOf, `t${i}.mp3`); fs.writeFileSync(full, `t${i}`); meta.set(full, tag); return { path: full, top: root, root, name: `t${i}.mp3`, rel: `folder/t${i}.mp3`, kind: 'audio' }; });
    const overrides = { ...(values.coverOverrides || {}) };
    const settings = { get: key => ({ aiProvider: 'fixture', localFolders: [root], folderTypes: { [root]: 'music' }, groupOverrides: {}, coverOverrides: overrides })[key], update: () => {} };
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json') });
    org.refresh(mine, settings, [{ type: 'album', title: 'Wrong Name', artist: '', kind: 'audio', dir: dirOf, top: root, files: mine }], f => folders.asset(f, 'music'));
    const coverDir = path.join(dir, 'covers', 'ai');
    const covers = createCovers({ dir: coverDir, fetchFn, decode, hosts: HOSTS, politely: now, hasArt,
        manual: id => (Object.prototype.hasOwnProperty.call(overrides, id) ? overrides[id] : undefined) });
    const prompts = [];
    const run = createOrganizeRun({ settings, organization: org, covers, readMetadata: async p => meta.get(p) || null,
        ai: { connection: () => ({}), AiClient: class { async ask(prompt) {
            prompts.push(prompt);
            const { candidates } = JSON.parse(prompt.slice(prompt.indexOf('{"candidates":')));
            return JSON.stringify({ picks: choose(candidates) });
        } } } });
    return { dir, coverDir, org, run, prompts, overrides, covers, mine, fetchFn };
}
const unit = plan => plan.proposals[0];

test('embedded AI review never looks up or automatically confirms catalog artwork', async () => {
    const f = fixture(), before = structuredClone(f.org.current().state);
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    assert.equal(plan.proposals.length, 1);
    assert.equal(unit(plan).cover, undefined);
    assert.equal(f.fetchFn.calls.length, 0);
    assert.ok(f.prompts.every(p => !p.includes('"kind":"cover"')));
    assert.deepEqual(f.org.current().state, before);
    f.run.apply({ id: plan.id, picks: [{ id: unit(plan).id, fields: ['title', 'artist'] }] });
    assert.equal(f.org.current().state.groups[0].enrichment.value.cover, undefined);
    assert.deepEqual(f.org.store.undo(f.org.current().revision).state, before);
});

test('a forged cover field cannot be accepted through the embedded-details payload', async () => {
    const f = fixture(), plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    const before = structuredClone(f.org.current());
    assert.throws(() => f.run.apply({ id: plan.id, picks: [{ id: unit(plan).id, fields: ['cover'] }] }), /Unknown|invalid/i);
    assert.deepEqual(f.org.current(), before);
});

test('working, manual and cleared covers never trigger the separate embedded-details lookup', async () => {
    for (const choice of [null, '/missing/file.jpg', '/some/pic.jpg']) {
        const f = fixture(); f.overrides[f.org.current().state.groups[0].id] = choice;
        const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
        assert.equal(f.fetchFn.calls.length, 0);
        assert.ok(plan.proposals.every(p => !p.cover));
        f.run.apply({ id: plan.id, picks: [{ id: unit(plan).id, fields: ['title'] }] });
        assert.equal(f.overrides[f.org.current().state.groups[0].id], choice);
    }
});

test('the AI cannot invent a cover token', async () => {
    const f = fixture({ choose: () => ['v999'] });
    await assert.rejects(f.run.preview({ mode: 'enrich', scope: 'music' }), /unknown|invalid/i);
});

test('legacy accepted cover records remain readable but malformed provenance fails closed', async () => {
    const f = fixture(), plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    f.run.apply({ id: plan.id, picks: [{ id: unit(plan).id }] });
    const original = JSON.parse(fs.readFileSync(f.org.store.file, 'utf8'));
    original.state.groups[0].enrichment.value.cover = { blob: 'a'.repeat(64) + '.jpg', source: 'musicbrainz', sourceId: MBID, album: 'Real Album', artist: 'Real Artist', candidateId: 'musicbrainz:' + MBID };
    const file = path.join(f.dir, 'legacy.json'); fs.writeFileSync(file, JSON.stringify(original));
    assert.ok(new LibraryOrganization({ file }).current().state.groups[0].enrichment.value.cover);
    for (const bad of [c => { c.blob = '../../evil.jpg'; }, c => { c.sourceId = 'not-a-uuid'; }, c => { c.extra = 1; }, c => { c.source = 'steam'; }]) {
        const doc = structuredClone(original); bad(doc.state.groups[0].enrichment.value.cover);
        const file = path.join(f.dir, 'bad.json'); fs.writeFileSync(file, JSON.stringify(doc));
        assert.throws(() => new LibraryOrganization({ file }).current(), /Invalid organization/);
    }
});

test('redirects to private, loopback, lookalike and non-web addresses are refused for pictures and metadata', async () => {
    const targets = ['https://127.0.0.1/x.jpg', 'https://[::1]/x.jpg', 'https://169.254.169.254/latest', 'https://10.0.0.1/x.jpg', 'https://coverartarchive.org.evil.example/x.jpg', 'file:///C:/secret.jpg', 'data:image/jpeg;base64,/9j/'];
    for (const to of targets) {
        const redirect = () => new Response(null, { status: 302, headers: { location: to } });
        const pictures = net({ 'https://coverartarchive.org/': redirect });
        const staged = await stageWith(pictures);
        assert.equal(staged.blob, undefined, to);
        assert.deepEqual(pictures.calls, [option.url], to);
        const meta = net({ 'https://musicbrainz.org/': redirect });
        const result = await releaseEvidence({ queries: ['release:"Album"'] }, { fetchFn: meta, politely: now });
        assert.deepEqual(result.releases, [], to);
        assert.ok(meta.calls.every(url => url.startsWith('https://musicbrainz.org/')), to);
    }
});
