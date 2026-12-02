// A planned Explorer drop against a real organization: one revision, exact undo, links removed with it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const { importDrop, undoDrop, replanDrop } = require('../plugin/core/dropimport');
const { register } = require('../plugin/core/ipc/organization');
const { tempSettings, tempDir } = require('./helpers');

const numbered = (n, name) => Array.from({ length: n }, (_, i) => name(String(i + 1).padStart(2, '0')));
function make(root, rels) {
    for (const rel of rels) { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, rel); }
    return root;
}
const durations = { known: f => ({ '.mkv': 1420, '.mp4': 90, '.flac': 200 })[path.extname(f)] || null, probe: () => null };
const LIBRARY = {
    video: ['JoJo/pb.mkv', ...numbered(26, n => `Sessions/Session ${n}.mkv`), 'popular sunset.mp4'],
    music: ['Tank/tank.flac', 'P3/p3.flac', 'Old/a.wav', 'Old/b.wav'],
    sound: ['Impacts/hit.wav'],
    image: ['Discovery/d.jpg'],
};

async function env(t) {
    const base = tempDir(), roots = {};
    for (const [type, rels] of Object.entries(LIBRARY)) roots[type] = make(path.join(base, type), rels);
    const settings = tempSettings({ localFolders: Object.values(roots), folderTypes: Object.fromEntries(Object.entries(roots).map(([type, dir]) => [dir, type])) });
    const org = new LibraryOrganization({ file: path.join(settings.get('libraryDir'), 'organization.json') });
    folders.setOrganization(org); t.after(() => folders.setOrganization(null));
    folders.rescan(); for (const kind of ['audio', 'video', 'image']) await folders.search({ query: '', kind, page: 1, perPage: 100, groups: true }, { settings });

    const group = (label, dir) => {
        const keys = org.current().state.assets.filter(a => a.path && path.dirname(a.path) === dir).map(a => a.key);
        assert.ok(keys.length, label);
        org.edit({ action: 'create', keys, label, expectedRevision: org.current().revision });
        return org.current().state.groups.find(g => g.label.value === label);
    };
    const sets = {
        pb: group('Phantom Blood', path.join(roots.video, 'JoJo')), sessions: group('Sessions', path.join(roots.video, 'Sessions')),
        tank: group('Tank! The Best', path.join(roots.music, 'Tank')), p3: group('Persona 3 OST', path.join(roots.music, 'P3')),
        old: group('Old', path.join(roots.music, 'Old')),
    };
    group('Impacts', path.join(roots.sound, 'Impacts')); group('Discovery', path.join(roots.image, 'Discovery'));
    org.change(s => {
        const decided = value => ({ value, origin: 'manual' });
        const umbrella = (id, division, label, ...children) => {
            s.groups.push({ id, division, role: 'umbrella', label: decided(label), parent: decided(null), color: decided(3), metadata: decided({ legacyType: division === 'video' ? 'series' : 'franchise' }) });
            for (const child of children) s.groups.find(g => g.id === child.id).parent = decided(id);
        };
        umbrella('jojo', 'video', 'JoJo\'s Bizarre Adventure', sets.pb);
        s.sections.push({ id: 'episodes', groupId: 'jojo', label: decided('Episodes'), order: decided(0) },
            { id: 'ova', groupId: 'jojo', label: decided('OVA & Movies'), order: decided(1) });
        s.groups.find(g => g.id === sets.pb.id).section = decided('episodes');
        umbrella('bebop', 'video', 'Cowboy Bebop', sets.sessions);
        umbrella('bebop-music', 'music', 'Cowboy Bebop', sets.tank);
        umbrella('persona', 'music', 'Persona', sets.p3);
        umbrella('zed', 'music', 'Zed', sets.old);
    }, org.current().revision);

    // The state each drop edit started from.
    let before = null;
    const edit = org.edit.bind(org);
    org.edit = change => { if (change.action === 'drop') before = structuredClone(org.current()); return edit(change); };
    const deps = { settings, organization: org, folderSource: folders };
    const drop = (paths, extra = {}) => importDrop({ paths, ...extra }, { ...deps, durations });
    const linkState = () => structuredClone({ linkedPaths: settings.get('linkedPaths') || [], folderTypes: settings.get('folderTypes'), linkSkip: settings.get('linkSkip') || [] });
    const keys = async () => new Set((await folders.allFiles(settings)).map(f => folders.fileKey(f)));
    const handlers = {};
    register({ handle: (name, fn) => { handlers[name] = fn; } }, {
        organization: org, folderSource: folders, organizationEdit: fn => fn(), undoDrop: revision => undoDrop(revision, deps), replanDrop: (dropId, overrides) => replanDrop(dropId, overrides, deps),
        wrap: fn => async (event, ...args) => fn(...args),
    });
    return { base, roots, settings, org, deps, drop, linkState, keys, sets, handlers, before: () => before };
}

const goldenWind = e => make(path.join(e.base, 'dropped', 'JoJo Golden Wind'), [
    ...numbered(39, n => `Golden Wind ${n}.mkv`), ...numbered(39, n => `Golden Wind ${n}.ass`), 'poster.jpg', 'release.nfo',
    ...numbered(4, n => `Openings & Endings/op ${n}.mp4`), ...numbered(12, n => `OST/track ${n}.flac`), 'OST/cover.jpg',
]);
const named = (e, label) => e.org.current().state.groups.filter(g => g.label.value === label);
const members = (e, g) => e.org.keys(e.org.current().state, g.id);

test('a drop makes its groups in one revision, and organization undo restores the state exactly', async t => {
    const e = await env(t);
    const top = goldenWind(e);
    const r = await e.drop([top]);
    const state = e.org.current().state;
    const [season] = named(e, 'Golden Wind'), [songs] = named(e, 'Openings & Endings'), [album] = named(e, 'Golden Wind OST');
    assert.deepEqual([season.role, season.parent.value, season.section?.value ?? null, members(e, season).length], ['set', 'jojo', null, 39], r.text);
    assert.deepEqual([songs.parent.value, members(e, songs).length], ['jojo', 4]);
    assert.equal(state.sections.find(s => s.id === songs.section.value).label.value, 'Openings & endings');
    const owner = state.groups.find(g => g.id === album.parent.value);
    assert.deepEqual([owner.role, owner.division, owner.label.value, owner.color.value, members(e, album).length], ['umbrella', 'music', 'JoJo\'s Bizarre Adventure', 3, 12]);
    assert.ok(members(e, album).every(k => state.assets.find(a => a.key === k).division === 'music'));
    assert.deepEqual(e.settings.get('linkedPaths'), [top]);
    assert.equal(e.settings.get('folderTypes')[top], undefined);
    assert.equal(r.revision, e.before().revision + 1); // registering the files may move it before the edit
    e.org.undo(r.revision);
    assert.deepEqual(e.org.current().state, e.before().state);
});

test('reapplyDrop replaces the drop, keeps one undo, and stops after any other edit', async t => {
    const e = await env(t);
    const r = await e.drop([goldenWind(e)]);
    const ops = structuredClone(r.ops);
    ops.sets.find(s => s.label === 'Golden Wind OST').label = 'Vento Aureo';
    const doc = e.org.reapplyDrop(r.dropId, ops);
    assert.equal(named(e, 'Vento Aureo').length, 1);
    assert.equal(named(e, 'Golden Wind OST').length, 0);
    assert.equal(named(e, 'Golden Wind').length, 1);
    assert.deepEqual(doc.undo, e.before().state);
    e.org.change(s => { s.groups.find(g => g.label.value === 'Vento Aureo').label.value = 'Renamed'; }, doc.revision);
    assert.throws(() => e.org.reapplyDrop(r.dropId, ops), /can no longer be changed/);
});

test('emptied sets and franchises go away, and undo brings them back', async t => {
    const e = await env(t);
    await e.drop([path.join(e.roots.music, 'Old')]);
    const state = e.org.current().state;
    assert.ok(!state.groups.some(g => g.id === e.sets.old.id || g.id === 'zed'));
    assert.equal(named(e, 'Old').length, 1);
    e.org.undo(e.org.current().revision);
    assert.deepEqual(e.org.current().state, e.before().state);
});

test('a failing op writes nothing', async t => {
    const e = await env(t);
    const before = structuredClone(e.org.current());
    const ops = { assets: [], umbrellas: [], sections: [], sets: [{ ref: 'new:1', division: 'video', label: 'X', parent: null, section: null, keys: ['nope'] }] };
    assert.throws(() => e.org.edit({ action: 'drop', ops, drop: { id: 'd', links: [], skips: [] }, expectedRevision: before.revision }), /dropped file changed/);
    assert.deepEqual(e.org.current().state, before.state);
    assert.equal(e.org.current().revision, before.revision);
});

test('undoDrop restores the organization and the links, with no redo', async t => {
    const e = await env(t);
    const links = e.linkState(), known = await e.keys();
    const r = await e.drop([goldenWind(e)]);
    undoDrop(r.revision, e.deps);
    assert.deepEqual(e.org.current().state, e.before().state);
    assert.deepEqual(e.linkState(), links);
    const left = await e.keys();
    assert.deepEqual(left, known);
    assert.equal(e.org.current().redo, undefined);
});

test('duplicates inside a dropped folder stay hidden', async t => {
    const e = await env(t);
    const top = path.join(e.base, 'dropped', 'Cowboy Bebop');
    for (const n of numbered(26, x => `Session ${x}.mkv`)) { // same names and sizes as the Library's
        const f = path.join(top, 'Season 1', n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `Sessions/${n}`);
    }
    make(top, ['Season 2/Session 27.mkv']);
    const r = await e.drop([top]);
    assert.equal(r.duplicate, 26, r.text);
    const all = await folders.allFiles(e.settings);
    assert.ok(all.some(f => f.asset.localFile.endsWith('Session 27.mkv')));
    const shown = all.filter(f => f.asset.localFile?.startsWith(path.join(top, 'Season 1')));
    assert.deepEqual(shown, []);
});

test('the renderer cannot send a drop edit, and a personal album refuses a drop', async t => {
    const e = await env(t);
    const ops = { assets: [], umbrellas: [], sections: [], sets: [] };
    await assert.rejects(e.handlers['stock:editGroups'](null, { action: 'drop', ops, drop: { id: 'd', links: [], skips: [] }, expectedRevision: e.org.current().revision }), /That change is not valid/);
    const keys = members(e, e.sets.tank);
    const memberHash = require('node:crypto').createHash('sha256').update([...keys].sort().join('\n')).digest('hex');
    e.org.change(s => { s.groups.find(g => g.id === e.sets.tank.id).albumIdentity = { value: { version: 1, source: 'musicbrainz', releaseGroupId: '11111111-2222-3333-4444-555555555555', title: 'X', memberKeys: [...keys].sort(), memberHash }, origin: 'manual' }; }, e.org.current().revision);
    const before = structuredClone(e.org.current());
    const r = await e.drop([make(path.join(e.base, 'dropped'), ['n.flac']) + path.sep + 'n.flac'], { targetGroupId: e.sets.tank.id });
    assert.equal(r.text, 'Add to personal albums from Edit library.');
    assert.deepEqual(e.org.current(), before);
});

test('Edit library undo after a drop also removes the links', async t => {
    const e = await env(t);
    const links = e.linkState();
    const r = await e.drop([goldenWind(e)]);
    await e.handlers['stock:undoOrganization'](null, r.revision);
    assert.deepEqual(e.org.current().state, e.before().state);
    assert.deepEqual(e.linkState(), links);
});

test('loose sound on the grid is one revision; undo removes the link and keeps the edit before it', async t => {
    const e = await env(t);
    e.org.change(s => { s.groups.find(g => g.id === e.sets.p3.id).label.value = 'Kept name'; }, e.org.current().revision);
    const links = e.linkState();
    const hit = path.join(make(path.join(e.base, 'dropped'), ['boom.wav']), 'boom.wav');
    const r = await e.drop([hit]);
    assert.deepEqual(r.ops.sets, []);
    assert.equal(r.revision, e.before().revision + 1);
    assert.equal(e.org.current().lastDrop.id, r.dropId);
    undoDrop(r.revision, e.deps);
    assert.deepEqual(e.linkState(), links);
    assert.equal(named(e, 'Kept name').length, 1);
});

const row = (view, name) => view.rows.find(r => r.name === name);
const visible = async e => (await folders.libraryFiles(e.settings)).map(f => path.basename(f.path));

test('re-applying a drop with row overrides keeps one undo that restores state and links', async t => {
    const e = await env(t);
    const links = e.linkState();
    const r = await e.drop([goldenWind(e)]);
    assert.deepEqual(r.view.rows.map(x => [x.name, x.role, x.franchise, x.count]), [
        ['Golden Wind', 'season', 'JoJo\'s Bizarre Adventure', 39], ['Openings & Endings', 'season', 'JoJo\'s Bizarre Adventure', 4],
        ['Golden Wind OST', 'album', 'JoJo\'s Bizarre Adventure', 12],
    ]);
    const [season, op, album] = r.view.rows, [first, second] = album.tracks;
    assert.deepEqual(r.view.rows.map(x => e.org.current().state.groups.find(g => g.id === x.groupId)?.label.value), r.view.rows.map(x => x.name));
    assert.deepEqual(r.view.loose, { video: 0, music: 0, sfx: 0, image: 0 });
    const send = overrides => e.handlers['stock:reapplyDrop'](null, { dropId: r.dropId, overrides });
    const done = await send({
        [season.id]: { franchise: null, name: 'Part 5' },
        [op.id]: { role: 'skip' },
        [album.id]: { name: 'Vento Aureo', artist: 'Yugo Kanno', franchise: 'Golden Wind', section: 'Games', titles: { [first.key]: 'Opening' }, off: [second.key] },
    });
    const state = e.org.current().state;
    const [five] = named(e, 'Part 5'), [vento] = named(e, 'Vento Aureo'), [owner] = named(e, 'Golden Wind');
    assert.deepEqual([five.parent.value, members(e, five).length], [null, 39]);
    assert.deepEqual([vento.parent.value, owner.role, vento.metadata.value.artist, members(e, vento).length], [owner.id, 'umbrella', 'Yugo Kanno', 11]);
    assert.equal(state.sections.find(s => s.id === vento.section.value).label.value, 'Games');
    assert.equal(state.assets.find(a => a.key === first.key).display.value.title, 'Opening');
    assert.equal(named(e, 'Openings & Endings').length, 0);
    const shown = await visible(e);
    assert.ok(!shown.includes('op 01.mp4') && !shown.includes('track 02.flac') && shown.includes('track 01.flac'));
    assert.deepEqual([e.org.current().lastDrop.id, done.revision], [r.dropId, e.org.current().revision]);
    assert.deepEqual(e.org.current().undo, e.before().state);
    assert.deepEqual([row(done.view, 'Openings & Endings').role, row(done.view, 'Vento Aureo').tracks[1].kept, row(done.view, 'Vento Aureo').newFranchise], ['skip', false, true]);

    const back = await send({}); // taking a change back lists the files again
    assert.equal(named(e, 'Openings & Endings').length, 1);
    assert.ok((await visible(e)).includes('op 01.mp4'));
    undoDrop(back.revision, e.deps);
    assert.deepEqual(e.org.current().state, e.before().state);
    assert.deepEqual(e.linkState(), links);
});

test('a role change files audio as sound, and bad or late overrides change nothing', async t => {
    const e = await env(t);
    const links = e.linkState();
    const r = await e.drop([make(path.join(e.base, 'dropped', 'Booms'), ['a.flac', 'b.flac'])]);
    const [card] = r.view.rows;
    const send = (overrides, dropId = r.dropId) => e.handlers['stock:reapplyDrop'](null, { dropId, overrides });
    const done = await send({ [card.id]: { role: 'sounds' } });
    const [pack] = named(e, 'Booms');
    assert.deepEqual([pack.division, members(e, pack).length, done.view.rows[0].role], ['sfx', 2, 'sounds']);
    const before = structuredClone(e.org.current());
    for (const bad of [null, [], { [card.id]: { role: 'nope' } }, { [card.id]: { name: 5 } }, { [card.id]: { off: 'a' } }]) await assert.rejects(async () => send(bad), /That drop is not valid/);
    await assert.rejects(async () => send({}, 'other'), /can no longer be changed/);
    assert.deepEqual(e.org.current(), before);
    undoDrop(done.revision, e.deps);
    await assert.rejects(async () => send({}), /can no longer be changed/);
    assert.deepEqual(e.linkState(), links);
});

test('leaving a card drop out hides the single file it linked', async t => {
    const e = await env(t);
    const file = path.join(make(path.join(e.base, 'dropped'), ['n.flac']), 'n.flac');
    const r = await e.drop([file], { targetGroupId: e.sets.p3.id });
    assert.deepEqual([r.view.rows[0].role, r.view.rows[0].name], ['into', 'Persona 3 OST']);
    await e.handlers['stock:reapplyDrop'](null, { dropId: r.dropId, overrides: { '@card': { role: 'skip' } } });
    assert.equal(members(e, e.sets.p3).length, 1);
    assert.ok(!(await visible(e)).includes('n.flac'));
});
