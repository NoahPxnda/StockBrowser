const test = require('node:test');
const assert = require('node:assert/strict');
const { migrateLegacy } = require('../plugin/core/organizationmigration');

test('migrateLegacy keeps every group override and cover override', () => {
    const file = { key: 'k1', path: 'D:\Music\a.mp3', kind: 'audio', division: 'music' };
    const input = {
        inventory: [file],
        groups: [{ type: 'album', title: 'Album', kind: 'audio', top: 'D:/Music', dir: 'D:/Music', files: [file] }],
        groupOverrides: { albums: { 'd:\music\a.mp3': 'Custom Album', 'd:\music\gone.mp3': 'Lost' } },
        coverOverrides: { oldAlbum: '/covers/x.jpg' },
    };
    const { state, migration } = migrateLegacy(input);
    assert.equal(state.assets.length, 1);
    assert.equal(state.assets[0].legacy.value.albums, 'Custom Album');
    assert.deepEqual(state.pending.map(p => [p.map, p.value]), [['albums', 'Lost']]);
    assert.deepEqual(migration.unmatchedCovers, { oldAlbum: '/covers/x.jpg' });
    assert.deepEqual(migration.original.groupOverrides, input.groupOverrides);
    assert.deepEqual(migration.original.coverOverrides, input.coverOverrides);
});

test('legacy group evidence is copied into stored group metadata', () => {
    const file = { path: 'C:/m/a/01.mp3', kind: 'audio', name: '01.mp3', top: 'C:/m' };
    const album = { type: 'album', title: 'A', artist: '', kind: 'audio', dir: 'C:/m/a', top: 'C:/m', files: [file], evidence: { level: 'medium', reasons: ['folder-name'] } };
    const { state } = migrateLegacy({ inventory: [{ ...file, key: 'k1', division: 'music' }], groups: [album] });
    assert.deepEqual(state.groups[0].metadata.value.evidence, { level: 'medium', reasons: ['folder-name'] });
    assert.equal(state.groups[0].label.origin, 'source');
});
