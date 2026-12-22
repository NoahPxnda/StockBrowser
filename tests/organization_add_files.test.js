const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const folders = require('../plugin/core/sources/folders');
const { LibraryOrganization } = require('../plugin/core/libraryorganization');

const TOPS = ['auto', 'music', 'sound', 'gif', 'texture'];
const EXT = { audio: 'mp3', video: 'mp4', image: 'png' };
const manual = value => ({ value, origin: 'manual' });

function fixture() {
    const dir = tempDir(), top = name => path.join(dir, name);
    const file = (n, kind, name = 'auto') => ({ path: path.join(top(name), `file ${n}.${EXT[kind]}`), top: top(name), root: top(name), name: `file ${n}.${EXT[kind]}`, rel: `file ${n}.${EXT[kind]}`, kind });
    const values = { folderTypes: { [top('music')]: 'music', [top('sound')]: 'sound', [top('gif')]: 'gif', [top('texture')]: 'texture' }, groupOverrides: {}, coverOverrides: {} };
    const settings = { get: key => values[key] };
    const open = (name = 'organization.json', downloads = () => []) => new LibraryOrganization({ file: path.join(dir, name), downloads });
    return { dir, top, file, values, settings, open };
}

test('adding one file reads the tags of that file only and keeps Undo', t => {
    const f = fixture(), org = f.open(), read = [];
    folders.setOrganization(org);
    folders.setTagsReader(p => { read.push(p); return null; });
    t.after(() => { folders.setOrganization(null); folders.setTagsReader(null); });
    const files = [1, 2, 3].map(n => f.file(n, 'audio', 'music'));
    folders.groupsOf(files, f.settings);
    org.change(s => { s.groups.push({ id: 'album', division: 'music', role: 'set', label: manual('Album') }); s.placements[0].groupId = manual('album'); });
    read.length = 0;
    const extra = f.file(4, 'audio', 'music');
    folders.groupsOf([extra, ...files], f.settings);
    assert.deepEqual(read, [extra.path]);
    assert.deepEqual([org.doc.state.assets.length, org.doc.undo.assets.length], [4, 4]);
    assert.equal(org.undo(org.doc.revision).state.groups.length, 0);
    assert.equal(org.redo(org.doc.revision).state.assets.length, 4);
});

// The full merge (no divisionOf) is the reference. Two panels share one file, each with its own cached copy.
test('adding files stores the same document as the full merge on random changes', t => {
    let seed = 334, n = 0, short = 0;
    const int = max => { seed = (seed * 1664525 + 1013904223) >>> 0; return Math.floor(seed / 2 ** 32 * max); }, pick = list => list[int(list.length)];
    for (let round = 0; round < 6; round++) {
        const f = fixture(), typed = x => ({ sound: 'sfx' }[f.values.folderTypes[x.top]] || f.values.folderTypes[x.top]);
        const divisionOf = x => typed(x) || (x.kind === 'audio' ? 'sfx' : x.kind);
        const make = x => ({ ...folders.asset(x), division: divisionOf(x) });
        let files = Array.from({ length: 20 }, () => f.file(n++, pick(Object.keys(EXT)), pick(TOPS))), downloads = [];
        const main = path.join(f.dir, 'organization.json'), copy = path.join(f.dir, 'copy.json');
        const panels = [f.open(undefined, () => downloads), f.open(undefined, () => downloads)];
        for (const p of panels) {
            const add = p.store.addFiles;
            p.store.addFiles = function (input) { const doc = add.call(this, input); if (doc) short++; return doc; };
            p.refresh(files, f.settings, make, divisionOf);
        }
        panels[0].change(s => { for (const division of ['music', 'sfx', 'video']) for (const k of [1, 2]) s.groups.push({ id: `${division}${k}`, division, role: 'set', label: manual(`${division} ${k}`) }); });
        for (let step = 0; step < 25; step++) {
            for (let ops = 1 + int(3); ops--;) {
                const org = pick(panels), op = int(9);
                if (op < 3) files = [f.file(n++, pick(Object.keys(EXT)), pick(TOPS)), ...files];
                if (op === 3) files = files.filter(() => int(10));
                if (op === 4) { const kind = pick(Object.keys(EXT)); downloads = [...downloads, { key: `web:${n}`, source: 'web', kind, title: `Download ${n}`, localFile: int(2) && files.length ? pick(files).path : f.file(n, kind).path, ...(kind === 'audio' && int(2) ? { category: 'music' } : {}) }]; n++; }
                if (op === 5) f.values.folderTypes = { ...f.values.folderTypes, [f.top(pick(TOPS))]: pick(['music', 'sound', 'gif', 'texture', undefined]) };
                if (op === 6) org.current().undo && org.undo(org.doc.revision);
                if (op === 7) org.current().redo && org.redo(org.doc.revision);
                if (op === 8) { org.current(); org.change(s => {
                    const p = pick(s.placements), a = s.assets.find(x => x.key === p.assetKey), groups = s.groups.filter(g => g.division === a.division);
                    if (a.kind === 'audio' && int(2)) { a.division = pick(['music', 'sfx']); a.chosen = true; p.groupId = manual(null); }
                    else if (groups.length && (a.kind === 'audio') === (a.division !== 'video')) p.groupId = manual(pick(groups).id);
                }); }
            }
            fs.copyFileSync(main, copy);
            const org = pick(panels), listed = [...files], shown = r => [r.files.map(x => x.key || x.path), r.groups.map(g => [g.id, g.memberKeys]), [...r.member.keys()]];
            const want = shown(f.open('copy.json', () => downloads).refresh(listed, f.settings, make));
            assert.deepEqual(shown(org.refresh(listed, f.settings, make, divisionOf)), want, `round ${round} step ${step}`);
            const text = fs.readFileSync(main, 'utf8');
            assert.ok(text === fs.readFileSync(copy, 'utf8'), `round ${round} step ${step}: another document`);
            assert.ok(JSON.stringify(org.doc) === text, 'the copy in memory is the stored one');
        }
    }
    assert.ok(short > 40, `the short path ran ${short} times`);
});

// The short path asks for the division without building a card: both must agree for every file.
test('groupsOf hands over the division the card would get, for every type, download and stored category', t => {
    const f = fixture();
    let given;
    folders.setOrganization({ store: { file: path.join(f.dir, 'none.json') }, version: () => '', refresh: (files, settings, make, divisionOf) => { given = { make, divisionOf }; return { groups: [] }; } });
    t.after(() => folders.setOrganization(null));
    const types = [...folders.TYPES, 'unknown'];
    f.values.folderTypes = Object.fromEntries(types.map(type => [f.top(type), type]));
    const stored = [{}, { division: 'gif' }, { category: 'music' }, { division: 'sfx', category: 'music' }];
    const files = types.flatMap(type => Object.keys(EXT).flatMap((kind, n) => [f.file(n, kind, type),
        ...stored.map(extra => ({ ...f.file(n, kind, type), asset: { key: `web:${type}${kind}`, source: 'web', kind, ...extra } }))]));
    folders.groupsOf(files, f.settings);
    const category = { sound: 'sfx', music: 'music', texture: 'texture', illustration: 'illustration', gif: 'gif' };
    for (const x of files) {
        const type = folders.TYPES.includes(f.values.folderTypes[x.top]) ? f.values.folderTypes[x.top] : 'auto';
        const card = folders.asset(x, type);
        const want = card.division || card.category || category[type] || (x.kind === 'audio' ? 'sfx' : x.kind);
        assert.equal(given.divisionOf(x), want, `${type} ${x.kind} ${JSON.stringify(x.asset)}`);
        assert.equal(given.make(x).division, want);
    }
});
