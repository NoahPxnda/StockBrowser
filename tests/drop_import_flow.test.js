// The whole Explorer drop (dropimport.importDrop, as main.js runs it) against real folders and organization.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');
const dropImport = require('../plugin/core/dropimport');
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
        return { ...r, copied: r.keys.map(k => ({ dest: org.doc.state.assets.find(a => a.key === k)?.path })) };
    };
    const visibleKeys = async () => new Set((await folders.allFiles(settings)).map(f => folders.fileKey(f)));
    return { base, settings, org, drop, importDropped, visibleKeys, localFolders };
}

test('A: video into a music group is refused cleanly', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3', 'Alb/02.mp3'] });
    groupByFolder(e.org, e.localFolders[0]);
    const g = e.org.doc.state.groups[0];
    const r = await e.importDropped({ paths: [e.drop('v.mp4')], targetGroupId: g.id, expectedRevision: e.org.doc.revision });
    assert.equal(r.added, 0); assert.equal(r.refused.length, 1);
});

test('B: track dropped on a music group is copied, indexed and filed', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3', 'Alb/02.mp3'] });
    groupByFolder(e.org, e.localFolders[0]);
    const g = e.org.doc.state.groups[0];
    const r = await e.importDropped({ paths: [e.drop('new.mp3')], targetGroupId: g.id, expectedRevision: e.org.doc.revision });
    assert.equal(r.added, 1);
    assert.equal(e.org.keys(e.org.doc.state, g.id).length, 3);
});

test('C: no Sound root: audio dropped with Video tab active is refused, nothing copied', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3'] });
    const r = await e.importDropped({ paths: [e.drop('boom.wav')], active: 'video' });
    assert.equal(r.added, 0); assert.match(r.refused[0].reason, /sound/);
    assert.ok(!fs.existsSync(path.join(e.settings.get('libraryDir'), 'Imported')));
});

test('D: image dropped on a Texture group', async t => {
    const e = await env(t, { Tex: 'texture', Img: 'image' }, { Tex: ['Wood/a.jpg', 'Wood/b.jpg'] });
    groupByFolder(e.org, e.localFolders[0]);
    const g = e.org.doc.state.groups.find(x => x.division === 'texture');
    await e.importDropped({ paths: [e.drop('c.jpg')], targetGroupId: g.id });
    assert.equal(e.org.keys(e.org.doc.state, g.id).length, 3);
});

test('E: image dropped on a Texture group, Image root listed first', async t => {
    const e = await env(t, { Img: 'image', Tex: 'texture' }, { Tex: ['Wood/a.jpg', 'Wood/b.jpg'] });
    groupByFolder(e.org, e.localFolders[1]);
    const g = e.org.doc.state.groups.find(x => x.division === 'texture');
    await e.importDropped({ paths: [e.drop('c.jpg')], targetGroupId: g.id });
    assert.equal(e.org.keys(e.org.doc.state, g.id).length, 3);
});

test('F: same file twice in one drop makes one copy', async t => {
    const e = await env(t, { Vid: 'video' });
    const f = e.drop('clip.mp4');
    const r = await e.importDropped({ paths: [f, f.toUpperCase()] });
    assert.equal(r.added, 1);
});

test('G: a video clip dropped on a GIF group is filed; an image is refused', async t => {
    const e = await env(t, { Gif: 'gif' }, { Gif: ['Loops/a.mp4', 'Loops/b.mp4'] });
    groupByFolder(e.org, e.localFolders[0]);
    const g = e.org.doc.state.groups.find(x => x.division === 'gif');
    assert.ok(g, JSON.stringify(e.org.doc.state.groups.map(x => x.division)));
    const r = await e.importDropped({ paths: [e.drop('c.mp4'), e.drop('still.png')], targetGroupId: g.id });
    assert.equal(r.notFiled, '');
    assert.deepEqual(r.refused.map(x => x.name), ['still.png']);
    assert.equal(e.org.keys(e.org.doc.state, g.id).length, 3);
});

test('H: drop onto a personal album group: copied, not filed, asks to confirm', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3', 'Alb/02.mp3'] });
    groupByFolder(e.org, e.localFolders[0]);
    const g = e.org.doc.state.groups[0], keys = e.org.keys(e.org.doc.state, g.id);
    const hash = require('crypto').createHash('sha256').update([...keys].sort().join('\n')).digest('hex');
    e.org.change(s => { s.groups.find(x => x.id === g.id).albumIdentity = { value: { version: 1, source: 'musicbrainz', releaseGroupId: '11111111-2222-3333-4444-555555555555', title: 'X', memberKeys: [...keys].sort(), memberHash: hash }, origin: 'manual' }; }, e.org.doc.revision);
    const r = await e.importDropped({ paths: [e.drop('n.mp3')], targetGroupId: g.id });
    assert.equal(r.added, 1); assert.equal(r.filed, 0); assert.match(r.notFiled, /Preview and confirm/);
    const req = { action: 'move', keys: r.keys, targetId: g.id, expectedRevision: e.org.current().revision };
    e.org.edit({ ...req, confirmation: e.org.previewEdit(req).confirmation });
    assert.equal(e.org.keys(e.org.doc.state, g.id).length, 3);
});

test('I: re-dropping a file already in the target group is harmless', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3', 'Alb/02.mp3'] });
    groupByFolder(e.org, e.localFolders[0]);
    const [a] = e.org.doc.state.groups;
    const r = await e.importDropped({ paths: [path.join(e.localFolders[0], 'Alb', '01.mp3')], targetGroupId: a.id });
    assert.equal(r.added, 0); assert.equal(r.notFiled, '');
    assert.equal(e.org.keys(e.org.doc.state, a.id).length, 2);
});

test('J: uppercase extension and dotted names copy; hidden and extensionless are refused', async t => {
    const e = await env(t, { Vid: 'video' });
    const r = await e.importDropped({ paths: [e.drop('My.Clip.v2.MP4'), e.drop('.mp4'), e.drop('noext')] });
    assert.equal(r.added, 1); assert.equal(r.refused.length, 2);
    assert.ok(r.copied[0].dest, 'the copy is indexed');
});

test('K: no folders at all: refused, nothing copied', async t => {
    const e = await env(t, {});
    const r = await e.importDropped({ paths: [e.drop('c.mp4')] });
    assert.equal(r.added, 0); assert.equal(r.refused.length, 1);
});

test('L: explicit Auto root takes the copy', async t => {
    const e = await env(t, { Any: 'auto' });
    const r = await e.importDropped({ paths: [e.drop('c.mp4')] });
    assert.equal(r.added, 1);
    assert.equal(path.dirname(r.copied[0].dest), e.localFolders[0]);
});

test('M: drop on a deleted group fails before copying', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3', 'Alb/02.mp3'] });
    const p = e.drop('x.mp3');
    await assert.rejects(e.importDropped({ paths: [p], targetGroupId: 'gone' }), /changed/);
    assert.ok(!fs.existsSync(path.join(e.localFolders[0], 'x.mp3')));
});

test('N: a vanished source mid-drop is reported, the rest still copy', async t => {
    const e = await env(t, { Vid: 'video' });
    const a = e.drop('a.mp4'), b = e.drop('b.mp4');
    const plan = await dropImport.planDrop([a, b], { settings: { localFolders: e.localFolders, folderTypes: {} } });
    fs.unlinkSync(a);
    const out = await dropImport.runDrop(plan);
    assert.equal(out.copied.length, 1); assert.equal(out.failed.length, 1);
});
