// The whole Explorer drop (dropimport.importDrop, as main.js runs it) against real folders and organization.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const dropImport = require('../plugin/core/dropimport');
const { safeFolderPatch } = require('../plugin/core/folderpatch');
const { tempSettings, tempDir, groupByFolder } = require('./helpers');

function make(root, rels) { for (const rel of rels) { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, 'x'); } }
async function env(t, roots, rels = {}) {
    const base = tempDir(); const localFolders = [], folderTypes = {};
    for (const [n, type] of Object.entries(roots)) { const d = path.join(base, n); fs.mkdirSync(d, { recursive: true }); make(d, rels[n] || []); localFolders.push(d); if (type) folderTypes[d] = type; }
    const settings = tempSettings({ legacyFolderGrouping: true, localFolders, folderTypes });
    const org = new LibraryOrganization({ file: path.join(settings.get('libraryDir'), 'organization.json') });
    folders.setOrganization(org); t.after(() => folders.setOrganization(null));
    folders.rescan(); for (const kind of ['audio', 'video', 'image']) await folders.search({ query: '', kind, page: 1, perPage: 100, groups: true }, { settings });
    const inbox = path.join(base, 'inbox'); fs.mkdirSync(inbox);
    const drop = n => { const f = path.join(inbox, n); fs.writeFileSync(f, 'dropped-' + n); return f; };
    const importDropped = async drop => {
        const r = await dropImport.importDrop(drop, { settings, organization: org, folderSource: folders });
        return r;
    };
    const visibleKeys = async () => new Set((await folders.allFiles(settings)).map(f => folders.fileKey(f)));
    const listLib = () => fs.existsSync(settings.get('libraryDir')) ? fs.readdirSync(settings.get('libraryDir'), { recursive: true }).filter(f => /\.(mp4|mp3|wav|png|jpg)$/i.test(f)) : [];
    return { base, inbox, settings, org, drop, importDropped, visibleKeys, localFolders, listLib };
}

test('A: video into a music group is refused cleanly', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3', 'Alb/02.mp3'] });
    groupByFolder(e.org, e.localFolders[0]);
    const g = e.org.doc.state.groups[0];
    const r = await e.importDropped({ paths: [e.drop('v.mp4')], targetGroupId: g.id, expectedRevision: e.org.doc.revision });
    assert.equal(r.added, 0); assert.equal(r.refused.length, 1);
});

test('B: track dropped on a music group is linked in place, indexed and filed', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3', 'Alb/02.mp3'] });
    groupByFolder(e.org, e.localFolders[0]);
    const g = e.org.doc.state.groups[0];
    const r = await e.importDropped({ paths: [e.drop('new.mp3')], targetGroupId: g.id, expectedRevision: e.org.doc.revision });
    assert.equal(r.added, 1); assert.equal(r.notFiled, '');
    assert.equal(e.org.keys(e.org.doc.state, g.id).length, 3);
    assert.equal(e.settings.get('folderTypes')[path.join(e.inbox, 'new.mp3')], undefined);
    assert.equal(e.org.doc.state.assets.find(a => a.key === r.keys[0]).division, 'music');
    assert.ok(!fs.existsSync(path.join(e.localFolders[0], 'new.mp3')));
});

test('C: audio of unknown length dropped with the Video tab active is linked as music', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3'] });
    const f = e.drop('boom.wav');
    const r = await e.importDropped({ paths: [f], active: 'video' });
    assert.equal(r.added, 1); assert.equal(e.settings.get('folderTypes')[f], undefined);
    assert.equal(e.org.doc.state.assets.find(a => a.key === r.keys[0]).division, 'music');
    assert.ok((await e.visibleKeys()).has(r.keys[0]));
});

test('D: image dropped on a Texture group', async t => {
    const e = await env(t, { Tex: 'texture', Img: 'image' }, { Tex: ['Wood/a.jpg', 'Wood/b.jpg'] });
    groupByFolder(e.org, e.localFolders[0]);
    const g = e.org.doc.state.groups.find(x => x.division === 'texture');
    await e.importDropped({ paths: [e.drop('c.jpg')], targetGroupId: g.id });
    assert.equal(e.org.keys(e.org.doc.state, g.id).length, 3);
});

test('F: same file twice in one drop makes one link', async t => {
    const e = await env(t, { Vid: 'video' });
    const f = e.drop('clip.mp4');
    const r = await e.importDropped({ paths: [f, f.toUpperCase()] });
    assert.equal(r.added, 1);
});

test('G: a video clip dropped on a GIF group is filed; an image goes to Ungrouped', async t => {
    const e = await env(t, { Gif: 'gif' }, { Gif: ['Loops/a.mp4', 'Loops/b.mp4'] });
    groupByFolder(e.org, e.localFolders[0]);
    const g = e.org.doc.state.groups.find(x => x.division === 'gif');
    assert.ok(g, JSON.stringify(e.org.doc.state.groups.map(x => x.division)));
    const r = await e.importDropped({ paths: [e.drop('c.mp4'), e.drop('still.png')], targetGroupId: g.id });
    assert.match(r.text, /went to Ungrouped: they are not gif\./);
    const still = r.keys.find(k => e.org.doc.state.assets.find(a => a.key === k).kind === 'image');
    assert.equal(e.org.doc.state.placements.find(p => p.assetKey === still).groupId.value, null);
    assert.equal(e.org.keys(e.org.doc.state, g.id).length, 3);
});

test('H: a personal album group refuses the drop before anything is linked', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3', 'Alb/02.mp3'] });
    groupByFolder(e.org, e.localFolders[0]);
    const g = e.org.doc.state.groups[0], keys = e.org.keys(e.org.doc.state, g.id);
    const hash = require('crypto').createHash('sha256').update([...keys].sort().join('\n')).digest('hex');
    e.org.change(s => { s.groups.find(x => x.id === g.id).albumIdentity = { value: { version: 1, source: 'musicbrainz', releaseGroupId: '11111111-2222-3333-4444-555555555555', title: 'X', memberKeys: [...keys].sort(), memberHash: hash }, origin: 'manual' }; }, e.org.doc.revision);
    const r = await e.importDropped({ paths: [e.drop('n.mp3')], targetGroupId: g.id });
    assert.equal(r.text, 'Add to personal albums from Edit library.');
    assert.equal(r.added, 0); assert.deepEqual(e.settings.get('linkedPaths'), []);
    assert.equal(e.org.keys(e.org.doc.state, g.id).length, 2);
});

test('I: re-dropping a file already in the target group is harmless', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3', 'Alb/02.mp3'] });
    groupByFolder(e.org, e.localFolders[0]);
    const [a] = e.org.doc.state.groups;
    const r = await e.importDropped({ paths: [path.join(e.localFolders[0], 'Alb', '01.mp3')], targetGroupId: a.id });
    assert.equal(r.added, 0); assert.equal(r.notFiled, '');
    assert.equal(e.org.keys(e.org.doc.state, a.id).length, 2);
});

test('J: uppercase extension and dotted names link; hidden and extensionless are refused', async t => {
    const e = await env(t, { Vid: 'video' });
    const r = await e.importDropped({ paths: [e.drop('My.Clip.v2.MP4'), e.drop('.mp4'), e.drop('noext')] });
    assert.equal(r.added, 1); assert.equal(r.refused.length, 2);
    assert.equal(r.keys.length, 1, 'the link is indexed');
});

test('K: no folders at all: the file is still linked and listed', async t => {
    const e = await env(t, {});
    const r = await e.importDropped({ paths: [e.drop('c.mp4')] });
    assert.equal(r.added, 1);
    assert.ok((await e.visibleKeys()).has(r.keys[0]));
});

test('M: drop on a deleted group is refused before linking', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3', 'Alb/02.mp3'] });
    const r = await e.importDropped({ paths: [e.drop('x.mp3')], targetGroupId: 'gone' });
    assert.equal(r.text, 'That group has changed. Refresh and select it again.');
    assert.deepEqual(e.settings.get('linkedPaths'), []);
});

test('N: a vanished source is refused and the rest is linked', async t => {
    const e = await env(t, {});
    const r = await e.importDropped({ paths: [path.join(e.inbox, 'gone.mp4'), e.drop('here.mp4')] });
    assert.equal(r.added, 1);
    assert.deepEqual(r.refused, [{ name: 'gone.mp4', reason: 'File not found.' }]);
});

const external = (e, rels) => { const d = path.join(e.base, 'ext'); make(d, rels); return d; };

test('O: a drop is listed from its own location and writes nothing to the Library folder', async t => {
    const e = await env(t, { Vid: 'video' });
    const f = e.drop('o.mp4'), before = e.listLib();
    const r = await e.importDropped({ paths: [f] });
    assert.deepEqual(e.settings.get('linkedPaths'), [f]);
    assert.ok((await e.visibleKeys()).has(folders.fileKey({ path: f, kind: 'video' })));
    assert.equal(r.linked, 1);
    assert.deepEqual(e.listLib(), before);
    assert.deepEqual(fs.readdirSync(e.localFolders[0]), []);
});

test('P: a folder link dropped again links nothing new', async t => {
    const e = await env(t, {});
    const d = external(e, ['a.mp4', 'sub/b.mp4']);
    assert.equal((await e.importDropped({ paths: [d] })).linked, 2);
    const r = await e.importDropped({ paths: [d] });
    assert.equal(r.linked, 0); assert.equal(r.filed, 2);
    assert.deepEqual(e.settings.get('linkedPaths'), [d]);
});

test('Q: removing a link removes its files', async t => {
    const e = await env(t, {});
    const d = external(e, ['a.mp4']), loose = e.drop('l.mp4');
    const r = await e.importDropped({ paths: [d, loose] });
    assert.equal(r.keys.length, 2);
    e.settings.update(safeFolderPatch({ linkedPaths: [] }, e.settings.all())); folders.rescan('links');
    const left = await e.visibleKeys();
    assert.ok(r.keys.every(k => !left.has(k)));
    const found = await folders.search({ query: '', kind: 'video', page: 1, perPage: 100, groups: true }, { settings: e.settings });
    // The folder's group stays, empty, to relink later (project() keeps missing placements); no file shows.
    assert.ok(found.items.every(i => !i.files?.length && !r.keys.includes(i.key)), JSON.stringify(found.items));
    assert.ok(fs.existsSync(loose));
});

test('R: linking does not rescan Your folders', async t => {
    const e = await env(t, { Vid: 'video' }, { Vid: ['v.mp4'] });
    await e.visibleKeys();
    const events = []; folders.setTrace((event, data) => events.push([event, data?.index])); t.after(() => folders.setTrace(null));
    await e.importDropped({ paths: [e.drop('r.mp4')] });
    await e.visibleKeys();
    await e.importDropped({ paths: [external(e, ['a.mp4'])] });
    assert.ok(events.some(([, i]) => i === 'links'));
    assert.deepEqual(events.filter(([n, i]) => i === 'own' && (n === 'index.scan' || n === 'index.revalidate')), []);
});

test('S: a duplicate inside a linked folder stays hidden until the link is removed', async t => {
    const e = await env(t, { Vid: 'video' }, { Vid: ['same.mp4'] });
    const d = external(e, ['new.mp4']);
    const twin = path.join(d, 'same.mp4'); fs.writeFileSync(twin, 'x');
    const r = await e.importDropped({ paths: [d] });
    assert.equal(r.duplicate, 1); assert.equal(r.linked, 1);
    assert.ok(!(await e.visibleKeys()).has(folders.fileKey({ path: twin, kind: 'video' })));
    assert.deepEqual(e.settings.get('linkSkip'), [twin.toLowerCase()]);
    e.settings.update(safeFolderPatch({ linkedPaths: [] }, e.settings.all()));
    assert.deepEqual(e.settings.get('linkSkip'), []);
});

test('T: a drive root is refused; a trailing separator does not link twice', async t => {
    const e = await env(t, {});
    const d = external(e, ['a.mp4']);
    const r = await e.importDropped({ paths: [path.parse(d).root, d + path.sep] });
    await e.importDropped({ paths: [d] });
    assert.equal(r.refused.length, 1);
    assert.deepEqual(e.settings.get('linkedPaths'), [d]);
});
