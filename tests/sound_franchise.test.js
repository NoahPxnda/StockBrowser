const test = require('node:test');
const assert = require('node:assert/strict');
const { franchiseInfo } = require('../plugin/core/foldergroups');

const f = p => ({ path: p, kind: 'audio' });
const music = { type: 'franchise', kind: 'audio', title: 'JoJo', albums: [], files: [f('/m/jojo.mp3')] };
const pack = (title, p) => ({ type: 'pack', kind: 'audio', title, files: [f(p)] });
const tagOf = (info, p) => info.tagByPath.get(p.toLowerCase());

test('a pack named like a franchise plus a sound word takes its tag; music count is unchanged', () => {
    const p = pack('JoJo sfx', '/s/hit.wav');
    const info = franchiseInfo([music, p]);
    assert.equal(tagOf(info, '/s/hit.wav'), 'JoJo');
    assert.equal(p.tag, 'JoJo');
    assert.equal(info.musicCount.get('jojo'), 1);
});

test('loose pack names stay untagged', () => {
    const a = pack('Explosions', '/s/a.wav'), b = pack("JoJo's Bizarre sfx pack", '/s/b.wav');
    const info = franchiseInfo([music, a, b]);
    assert.equal(tagOf(info, '/s/a.wav'), undefined);
    assert.equal(tagOf(info, '/s/b.wav'), undefined);
});

test('pack metadata links by hand and an empty value unlinks a name match', () => {
    const hits = pack('Hits', '/s/h.wav'), named = pack('JoJo sfx', '/s/n.wav');
    const info = franchiseInfo([music, hits, named], { groupMeta: { hits: { franchise: 'JoJo' }, 'jojo sfx': { franchise: '' } } });
    assert.equal(tagOf(info, '/s/h.wav'), 'JoJo');
    assert.equal(tagOf(info, '/s/n.wav'), undefined);
});
