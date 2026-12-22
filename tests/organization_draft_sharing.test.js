const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');

// Fixed ids and colours (stubbed before the core takes its own copies), so a run is comparable byte for byte.
let ids = 0;
crypto.randomUUID = () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`;
crypto.randomInt = (a, b) => (b === undefined ? 0 : a);
const core = process.env.STOCK_CORE || path.join(__dirname, '..', 'plugin', 'core'); // STOCK_CORE: run against older code
const { LibraryOrganization } = require(path.join(core, 'libraryorganization'));
const { openDraft } = require(path.join(core, 'organizationdraft'));

// What the code before chunk 333 produced for this scenario.
const GOLDEN = 'ec535e767babeba929aeecdeb455de6d701f54c95573f30992ae2aafb11b3038';

const value = v => ({ value: v, origin: 'manual' });
const source = v => ({ value: v, origin: 'source' });

// 3 franchises with a divider each, 8 albums, 60 tracks.
function library(dir, albums = 8, files = 60) {
    const assets = [], placements = [], groups = [], sections = [];
    for (let u = 0; u < 3; u++) {
        groups.push({ id: `u${u}`, division: 'music', role: 'umbrella', label: source(`Franchise ${u}`), metadata: source({ legacyType: 'franchise' }) });
        sections.push({ id: `s${u}`, groupId: `u${u}`, label: source(`Divider ${u}`), order: source(0) });
    }
    for (let i = 0; i < albums; i++) groups.push({ id: `g${i}`, division: 'music', role: 'set', label: source(`Album ${i}`), parent: source(i < 6 ? `u${i % 3}` : null), metadata: source({ legacyType: 'album' }) });
    for (let i = 0; i < files; i++) {
        const key = `folders:f${i}`;
        assets.push({ key, source: 'folders', kind: 'audio', division: 'music', path: `X:/lib/Album ${i % albums}/Track ${i}.mp3` });
        placements.push({ assetKey: key, groupId: source(i % 10 === 9 ? null : `g${i % albums}`) });
    }
    const file = path.join(dir, 'organization.json');
    const state = { groups, sections, assets, placements, exclusions: [], pending: [] };
    fs.writeFileSync(file, JSON.stringify({ schemaVersion: 1, revision: 0, state, undo: null, migration: { version: 1, original: {}, groupIds: {} } }));
    return new LibraryOrganization({ file });
}

// Thirty varied steps, as [name, run(org)].
function scenario() {
    const edit = e => o => o.edit({ ...e, expectedRevision: o.current().revision });
    const divider = e => o => o.editSections({ ...e, expectedRevision: o.current().revision });
    const k = (...n) => n.map(i => `folders:f${i}`);
    const made = (o, label) => o.current().state.groups.find(g => g.label.value === label).id;
    const late = f => o => f(o)(o);
    return [
        edit({ action: 'create', keys: k(9, 19), label: 'New album' }),
        edit({ action: 'create', keys: [], division: 'music', role: 'umbrella', label: 'New franchise' }),
        edit({ action: 'rename', keys: ['g0'], label: 'Renamed', artist: 'Someone' }),
        edit({ action: 'details', keys: ['u0'], color: 3 }),
        edit({ action: 'details', keys: ['g1'], hidden: true }),
        edit({ action: 'details', keys: ['g1'], hidden: false }),
        edit({ action: 'details', keys: ['u1'], collage: ['g1', 'g4'], tag: 'Tag' }),
        edit({ action: 'reorder', division: 'music', order: ['u2', 'u0', 'u1'] }),
        edit({ action: 'move', keys: k(1, 2, 3), targetId: 'g0' }),
        edit({ action: 'remove', keys: k(11, 3, 5) }),
        edit({ action: 'move', keys: k(5, 9), targetId: 'g0', members: k(5, 0, 9) }),
        edit({ action: 'details', keys: ['g0'], members: k(9, 8) }),
        edit({ action: 'details', keys: k(8), label: 'Track eight' }),
        edit({ action: 'display', keys: k(16, 24), names: { 'folders:f16': 'A', 'folders:f24': 'B' } }),
        edit({ action: 'albumMetadata', keys: ['g2', 'g3'], fields: { artist: 'Band', year: '2001' } }),
        divider({ action: 'create', groupId: 'u0', label: 'Second' }),
        late(o => edit({ action: 'move', keys: ['g6', 'g7'], targetId: 'u0', sectionId: made(o, 'New franchise') && 's0' })),
        divider({ action: 'rename', groupId: 'u0', sectionId: 's0', label: 'First' }),
        divider({ action: 'reorderMembers', groupId: 'u0', sectionId: 's0', order: ['g7'] }),
        edit({ action: 'details', keys: ['u2'], layout: [{ sectionId: 's2', ids: ['g5', 'g2'] }, { sectionId: null, ids: ['g4'] }] }),
        edit({ action: 'merge', keys: ['g4'], targetId: 'g3', label: 'Merged' }),
        edit({ action: 'disc', keys: ['g2'], targetId: 'g1', members: k(10, 17), names: { 'folders:f10': 'Disc 2' } }),
        edit({ action: 'nest', keys: ['u2'], targetId: 'u1' }),
        edit({ action: 'remove', keys: ['g6'] }),
        divider({ action: 'remove', groupId: 'u0', sectionId: 's0' }),
        edit({ action: 'ungroup', keys: ['g7'] }),
        edit({ action: 'move', keys: k(11, 3), targetId: 'g5' }),
        o => o.setDivision('folders:f0', 'sfx'),
        o => edit({ action: 'dissolve', keys: ['u0'], confirmation: o.previewEdit({ action: 'dissolve', keys: ['u0'], expectedRevision: o.current().revision }).confirmation })(o),
        edit({ action: 'create', keys: ['g1', 'g5'], label: 'Gathered' }),
    ];
}

const freeze = x => { if (x && typeof x === 'object' && !Object.isFrozen(x)) { Object.values(x).forEach(freeze); Object.freeze(x); } return x; };

function run() {
    ids = 0;
    const org = library(tempDir()), d = openDraft(org), log = [], states = [];
    // Every stored state is frozen and remembered: a later change in place shows up as a difference.
    const note = () => {
        const state = freeze(d.org.current().state), json = JSON.stringify(state);
        states.push([state, json]);
        log.push(json, d.labels(), d.last(), d.steps());
        d.org.tree({ division: 'music' });
        d.org.review({ division: 'music' });
        d.org.groupItems([], { division: 'music' });
    };
    note();
    for (const step of scenario()) { step(d.org); note(); }
    assert.equal(d.steps(), 30);
    for (let i = 0; i < 30; i++) { d.org.undo(d.org.current().revision); note(); }
    for (let i = 0; i < 30; i++) { d.org.redo(d.org.current().revision); note(); }
    d.group(() => { for (const label of ['x', 'y']) d.org.rename('g1', label, undefined, d.org.current().revision); }, { fold: true });
    note();
    d.org.undo(d.org.current().revision);
    note();
    d.org.redo(d.org.current().revision);
    note();
    // Another panel changed the library underneath: save merges, and may change the rows it writes, never the draft's.
    org.rename('g5', 'From elsewhere', undefined, org.current().revision);
    d.save();
    log.push(JSON.stringify(org.current().state));
    for (const [state, json] of states) assert.equal(JSON.stringify(state), json, 'a stored state changed in place');
    return crypto.createHash('sha256').update(JSON.stringify(log)).digest('hex');
}

test('30 edits, every undo and redo, and save give the same states as before', () => {
    assert.equal(run(), GOLDEN);
});

test('undo steps share the rows that did not change', () => {
    ids = 0;
    const d = openDraft(library(tempDir())), before = d.org.current().state;
    d.org.rename('g0', 'Renamed', undefined, d.org.current().revision);
    const after = d.org.current().state;
    for (const name of ['sections', 'assets', 'placements']) assert.ok(after[name].every((row, i) => row === before[name][i]), name);
    assert.deepEqual(after.groups.map((g, i) => g === before.groups[i]).filter(x => !x).length, 1);
});

