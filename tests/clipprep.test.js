// Which downloaded file a drag takes. Nothing is ever cut: marks become In/Out in Resolve.
const test = require('node:test');
const assert = require('node:assert');
const { dragSection, dragPrefers } = require('../plugin/core/clipprep');

test('marked drag prefers a full source even when the exact section is also on disk', () => {
    const fs = require('node:fs'), path = require('node:path');
    const lib = new (require('../plugin/core/library').Library)(require('./helpers').tempSettings());
    const key = 'youtube:video:test', files = {};
    for (const quality of ['av-1080p@10-20', 'av-1080p']) {
        const file = path.join(lib.settings.get('libraryDir'), quality + '.mp4');
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, 'fixture');
        files[quality] = { file: lib.ref(file) };
    }
    lib.mutate(idx => { idx.items[key] = { asset: { key, kind: 'video' }, files }; });
    const src = fs.readFileSync(require.resolve('../plugin/main.js'), 'utf8');
    const ctx = { dragSection, dragPrefers, libraryStatus: (keys, _, prefer) => lib.status(keys, { prefer }) };
    require('node:vm').runInNewContext(src.slice(src.indexOf('function dragSource('), src.indexOf('function dragIcon(')), ctx);
    assert.equal(ctx.dragSource(key, { start: 10, end: 20 }, 'av').quality, 'av-1080p');
});

test('dragSection: a file that is only a downloaded part is dragged as it is for its own marks', () => {
    const q = 'av-1080p@10-20';
    assert.equal(dragSection('av-1080p', { start: 1, end: 2 }), null, 'a whole file: cut as usual');
    assert.equal(dragSection(q, { start: 10, end: 20 }), 'same');
    assert.equal(dragSection(q, null), 'same');
    assert.equal(dragSection(q, { start: 12, end: 14 }), 'other');
});

test('a downloaded part is dragged only for its own marks and the tracks it holds', () => {
    const part = { start: 10, end: 20 };
    assert.ok(dragPrefers('av-1080p@10-20', part, 'video'));
    assert.ok(dragPrefers('audio-mp3@10-20', part, 'audio'));
    assert.ok(!dragPrefers('audio-mp3@10-20', part));
    assert.ok(!dragPrefers('video-1080p@10-20', part, 'audio'));
    assert.ok(!dragPrefers('av-1080p@10-20', { start: 1, end: 2 }));
    assert.ok(!dragPrefers('av-1080p@10-20', null));
});
