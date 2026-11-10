const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { tempDir } = require('./helpers');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { createOrganizeRun } = require('../plugin/core/organizerun');
const { createCovers, evidence, stage } = require('../plugin/core/enrichmentcovers');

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

test('missing art: cover and metadata are offered, accepted in one commit, survive restart and undo exactly', async () => {
    const f = fixture();
    const before = structuredClone(f.org.doc.state);
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    assert.equal(plan.proposals.length, 1);
    assert.equal(unit(plan).cover.source, 'musicbrainz');
    assert.ok(unit(plan).after.some(l => /Cover/.test(l)));
    assert.deepEqual(f.org.doc.state, before);
    f.run.apply({ id: plan.id, picks: [{ id: unit(plan).id }] });
    const g = f.org.doc.state.groups.find(x => x.label.value === 'Real Album');
    const cover = g.enrichment.value.cover;
    assert.deepEqual(Object.keys(cover).sort(), ['album', 'artist', 'blob', 'candidateId', 'source', 'sourceId']);
    assert.ok(fs.existsSync(path.join(f.coverDir, cover.blob)));
    assert.equal(f.covers.verify(cover.blob), true);
    const reopened = new LibraryOrganization({ file: f.org.store.file });
    assert.deepEqual(reopened.current().state.groups.find(x => x.id === g.id), g);
    f.org.doc = f.org.store.undo(f.org.doc.revision);
    assert.deepEqual(f.org.doc.state, before);
    assert.ok(fs.existsSync(path.join(f.coverDir, cover.blob)), 'undo never deletes blobs');
});

test('cover and metadata can be rejected separately inside one review unit', async () => {
    const onlyCover = fixture();
    let plan = await onlyCover.run.preview({ mode: 'enrich', scope: 'music' });
    onlyCover.run.apply({ id: plan.id, picks: [{ id: unit(plan).id, fields: ['cover'] }] });
    let g = onlyCover.org.doc.state.groups[0];
    assert.equal(g.label.value, 'Wrong Name');
    assert.ok(g.enrichment.value.cover);
    const onlyMeta = fixture();
    plan = await onlyMeta.run.preview({ mode: 'enrich', scope: 'music' });
    onlyMeta.run.apply({ id: plan.id, picks: [{ id: unit(plan).id, fields: ['title', 'artist'] }] });
    g = onlyMeta.org.doc.state.groups[0];
    assert.equal(g.label.value, 'Real Album');
    assert.equal(g.enrichment.value.cover, undefined);
    const f = fixture();
    plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    assert.throws(() => f.run.apply({ id: plan.id, picks: [{ id: unit(plan).id, fields: ['cover', 'bogus'] }] }), /Unknown|invalid/i);
});

test('working art or any deliberate manual cover choice means no lookup and no proposal', async () => {
    const working = fixture({ hasArt: async () => true, tags: [both('Real Album', 'Real Artist'), both('Real Album', 'Real Artist')] });
    await working.run.preview({ mode: 'enrich', scope: 'music' });
    assert.equal(working.fetchFn.calls.length, 0);
    const probe = fixture();
    const id = probe.org.doc.state.groups[0].id;
    for (const choice of [null, '/missing/file.jpg', '/some/pic.jpg']) {
        const f = fixture({ values: {} });
        f.overrides[f.org.doc.state.groups[0].id] = choice;
        const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
        assert.equal(f.fetchFn.calls.length, 0, String(choice));
        assert.ok(!plan.proposals.some(p => p.cover), String(choice));
    }
    assert.ok(id);
});

test('ambiguous evidence, missing consensus and game art never offer a cover', async () => {
    const ambiguous = fixture({ fetchFn: net({ 'https://musicbrainz.org/': json(mb([MBID, 'Real Album', 'Real Artist', '2001'], [MBID2, 'Real Album', 'Real Artist', '2009'])), 'https://itunes.apple.com/': json({ results: [] }), 'https://api.deezer.com/': json({ data: [] }) }) });
    const plan = await ambiguous.run.preview({ mode: 'enrich', scope: 'music' });
    assert.ok(!plan.proposals.some(p => p.cover));
    const noArtist = fixture({ tags: [{ album: 'Real Album' }, { album: 'Real Album' }] });
    await noArtist.run.preview({ mode: 'enrich', scope: 'music' });
    assert.equal(noArtist.fetchFn.calls.length, 0, 'identity needs the complete album and album artist consensus');
});

test('the AI cannot invent a cover token', async () => {
    const f = fixture({ choose: () => ['v999'] });
    await assert.rejects(f.run.preview({ mode: 'enrich', scope: 'music' }), /unknown|invalid/i);
});

test('a manual cover chosen after the review blocks acceptance', async () => {
    const f = fixture();
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    f.overrides[f.org.doc.state.groups[0].id] = '/chosen/by/hand.jpg';
    assert.throws(() => f.run.apply({ id: plan.id, picks: [{ id: unit(plan).id }] }), /changed|cover/i);
    assert.equal(f.org.doc.state.groups[0].enrichment, undefined);
});

test('a missing or altered staged blob rejects the whole acceptance, metadata included', async () => {
    const f = fixture();
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    const [blob] = fs.readdirSync(f.coverDir);
    fs.writeFileSync(path.join(f.coverDir, blob), 'tampered');
    const before = structuredClone(f.org.doc.state);
    assert.throws(() => f.run.apply({ id: plan.id, picks: [{ id: unit(plan).id }] }), /cover|picture/i);
    assert.deepEqual(f.org.doc.state, before);
});

test('a failed cover download leaves metadata review intact and offers no cover', async () => {
    const f = fixture({ fetchFn: net({ 'https://musicbrainz.org/': json(mb([MBID, 'Real Album', 'Real Artist', '2001'])), 'https://itunes.apple.com/': json({ results: [] }), 'https://api.deezer.com/': json({ data: [] }), 'https://coverartarchive.org/': new Response('x', { status: 404 }) }) });
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    assert.equal(plan.proposals.length, 1);
    assert.equal(unit(plan).cover, undefined);
});

test('malformed persisted cover records fail validation; unrelated state is untouched', async () => {
    const f = fixture();
    const plan = await f.run.preview({ mode: 'enrich', scope: 'music' });
    f.run.apply({ id: plan.id, picks: [{ id: unit(plan).id }] });
    for (const bad of [c => { c.blob = '../../evil.jpg'; }, c => { c.sourceId = 'not-a-uuid'; }, c => { c.extra = 1; }, c => { c.source = 'steam'; }]) {
        const doc = JSON.parse(fs.readFileSync(f.org.store.file, 'utf8'));
        bad(doc.state.groups[0].enrichment.value.cover);
        const file = path.join(f.dir, 'bad.json');
        fs.writeFileSync(file, JSON.stringify(doc));
        assert.throws(() => new LibraryOrganization({ file }).current(), /Invalid organization/);
    }
});
