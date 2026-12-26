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

test('undo after adding another media type to a linked folder restores the previous exclusions', async t => {
    const e = await env(t, {});
    make(e.inbox, ['clip.mp4', 'still.png', 'other.wav']);
    const deps = { settings: e.settings, organization: e.org, folderSource: folders, dev: false };
    const drop = choose => dropImport.importDrop({ paths: [e.inbox] }, { ...deps, choose: async () => [choose] });
    const shown = async () => (await folders.libraryFiles(e.settings)).map(f => f.name).sort();
    await drop('video');
    assert.deepEqual(await shown(), ['clip.mp4']);
    const { revision } = await drop('image');
    assert.deepEqual(await shown(), ['clip.mp4', 'still.png']);
    dropImport.undoDrop(revision, deps);
    assert.deepEqual(await shown(), ['clip.mp4']);
});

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

const bulk = (e, name, n) => { const d = path.join(e.base, name); make(d, Array.from({ length: n }, (_, i) => `${name} ${i}.mp4`)); return d; };

test('257: only a drop over 500 files reports progress, up to its total', async t => {
    const e = await env(t, {});
    const seen = [];
    const deps = { settings: e.settings, organization: e.org, folderSource: folders, onProgress: p => seen.push(p) };
    await dropImport.importDrop({ paths: [bulk(e, 'Small', 3)] }, deps);
    assert.equal(seen.length, 0);
    const big = bulk(e, 'Big', 501);
    const r = await dropImport.importDrop({ paths: [big] }, deps);
    assert.equal(r.added, 501);
    assert.deepEqual(seen[0], { done: 0, total: 501 });
    assert.deepEqual(seen.at(-1), { done: 501, total: 501 });
});

test('257: Stop adds nothing from that drop and keeps earlier links', async t => {
    const e = await env(t, {});
    await e.importDropped({ paths: [bulk(e, 'Earlier', 2)] });
    const links = e.settings.get('linkedPaths'), groups = e.org.doc.state.groups.length;
    const big = bulk(e, 'Big', 501);
    for (const at of [0, 250, 501]) {
        const abort = new AbortController();
        const r = await dropImport.importDrop({ paths: [big] }, { settings: e.settings, organization: e.org, folderSource: folders,
            signal: abort.signal, onProgress: p => { if (p.done >= at) abort.abort(); } });
        assert.equal(r.text, 'Stopped. Nothing from that drop was added.');
        assert.equal(r.revision, null);
        assert.deepEqual(e.settings.get('linkedPaths'), links);
        assert.equal(e.org.doc.state.groups.length, groups);
        assert.equal((await e.visibleKeys()).size, 2);
    }
    const early = new AbortController(); early.abort();
    const r = await dropImport.importDrop({ paths: [big] }, { settings: e.settings, organization: e.org, folderSource: folders, signal: early.signal });
    assert.equal(r.outcome.stopped, true);
    assert.deepEqual(e.settings.get('linkedPaths'), links);
});

test('257: the earlier drop can still be undone after a stopped one', async t => {
    const e = await env(t, {});
    await e.importDropped({ paths: [bulk(e, 'Earlier', 2)] });
    const abort = new AbortController();
    const r = await dropImport.importDrop({ paths: [bulk(e, 'Big', 501)] }, { settings: e.settings, organization: e.org, folderSource: folders,
        signal: abort.signal, onProgress: p => { if (p.done >= 250) abort.abort(); } });
    dropImport.undoDrop(r.lastDrop, { settings: e.settings, organization: e.org, folderSource: folders });
    assert.deepEqual(e.settings.get('linkedPaths'), []);
});

test('nested and separate dropped folders keep their tree: each file once, under the outermost folder', async t => {
    const e = await env(t, { Vid: 'video' });
    const box = path.join(e.inbox, 'Box'), solo = path.join(e.inbox, 'Boxer');
    make(box, ['top.mp4', 'Inner/Deep/a.mp4', 'Inner/b.mp4']); make(solo, ['c.mp4']); make(path.join(e.inbox, 'None'), ['readme.xyz']);
    const { treeOf } = dropImport, file = f => ({ path: f, name: path.basename(f) });
    const tops = [path.join(box, 'Inner'), solo, box, path.join(e.inbox, 'None')].map(p => ({ path: p, dir: true })).concat([{ path: path.join(box, 'top.mp4'), dir: false }]);
    const files = new Map([path.join(box, 'top.mp4'), path.join(box, 'Inner/Deep/a.mp4'), path.join(box, 'Inner/b.mp4'), path.join(solo, 'c.mp4')].map(f => [path.resolve(f).toLowerCase(), file(f)]));
    const shape = n => n.dir ? { [n.name]: n.children.map(shape) } : path.basename(n.path);
    assert.deepEqual(treeOf(tops, files).map(shape), [{ Boxer: ['c.mp4'] }, { Box: [{ Inner: ['b.mp4', { Deep: ['a.mp4'] }] }, 'top.mp4'] }]);
});

// A folder drop asks which media types to add; `pick` answers it.
const choosing = async (e, request, pick) => {
    const asked = [];
    const r = await dropImport.importDrop(request, { settings: e.settings, organization: e.org, folderSource: folders, durations: { known: f => /song/.test(f) ? 200 : 3, probe: () => null },
        choose: async counts => { asked.push(counts); return pick; } });
    return { r, asked };
};

test('a folder drop asks with a count per media type and adds only the chosen ones', async t => {
    const e = await env(t, {});
    const d = external(e, ['a.mp4', 'b.png', 'c.png', 'fx/hit.wav', 'ost/song.wav']);
    const { r, asked } = await choosing(e, { paths: [d] }, ['image', 'music']);
    assert.deepEqual(asked, [{ video: 1, image: 2, sfx: 1, music: 1 }]);
    assert.deepEqual(r.outcome.parts, { video: 0, music: 1, sfx: 0, image: 2 });
    assert.equal((await e.visibleKeys()).size, 3);
    // Undo leaves nothing behind, and the left-out types can be added by dropping the folder again.
    dropImport.undoDrop(r.revision, { settings: e.settings, organization: e.org, folderSource: folders });
    assert.deepEqual([e.settings.get('linkedPaths'), e.settings.get('linkSkip')], [[], []]);
});

test('a type left out the first time is added by dropping the folder again', async t => {
    const e = await env(t, {});
    const d = external(e, ['a.mp4', 'b.png']);
    await choosing(e, { paths: [d] }, ['video']);
    assert.equal((await e.visibleKeys()).size, 1);
    const { r, asked } = await choosing(e, { paths: [d] }, ['image']);
    assert.deepEqual(asked, [{ video: 1, image: 1, sfx: 0, music: 0 }]);
    assert.equal(r.added, 1);
    assert.equal((await e.visibleKeys()).size, 2);
});

test('cancelling the media choice changes nothing', async t => {
    const e = await env(t, {});
    const { r } = await choosing(e, { paths: [external(e, ['a.mp4'])] }, null);
    assert.equal(r.outcome.cancelled, true); assert.equal(r.revision, null);
    assert.deepEqual(e.settings.get('linkedPaths'), []);
    assert.equal((await e.visibleKeys()).size, 0);
});

test('loose files are added without asking', async t => {
    const e = await env(t, {});
    const { r, asked } = await choosing(e, { paths: [e.drop('a.mp4')] }, []);
    assert.equal(asked.length, 0); assert.equal(r.added, 1);
});

test('a folder dropped on a music group counts all its audio as music', async t => {
    const e = await env(t, { Music: 'music' }, { Music: ['Alb/01.mp3', 'Alb/02.mp3'] });
    groupByFolder(e.org, e.localFolders[0]);
    const { asked } = await choosing(e, { paths: [external(e, ['hit.wav'])], targetGroupId: e.org.doc.state.groups[0].id }, ['music']);
    assert.deepEqual(asked, [{ video: 0, image: 0, sfx: 0, music: 1 }]);
});
