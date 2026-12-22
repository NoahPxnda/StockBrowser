const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Conversions, DAY } = require('../plugin/core/conversions');
const { tempDir } = require('./helpers');

function setup() {
    const lib = tempDir();
    const src = path.join(lib, 'clip.webm');
    const out = path.join(lib, 'Converted', 'clip_dnxhr.mov');
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(src, 'a');
    fs.writeFileSync(out, 'b');
    return { c: new Conversions(() => lib), src, out };
}

test('sweep: a copy whose project was last open 31 days ago goes; reopening lists it as missing', () => {
    const { c, src, out } = setup();
    const t0 = Date.now();
    c.record(out, { source: src, key: 'k', profile: 'dnxhr' }, { id: 'P1', name: 'Film' }, t0 - 31 * DAY);
    assert.deepEqual(c.sweep(30, t0), [out]);
    assert.ok(!fs.existsSync(out));
    assert.ok(fs.existsSync(src), 'original untouched');
    const m = c.missing('P1');
    assert.equal(m.length, 1);
    assert.deepEqual([m[0].out, m[0].source, m[0].profile], [out, src, 'dnxhr']);
    assert.equal(c.missing('P2').length, 0);
    fs.writeFileSync(out, 'b');
    c.restored(out);
    assert.equal(c.missing('P1').length, 0);
});

test('write is atomic: a record round-trips with no temp file left behind', () => {
    const { c, src, out } = setup();
    c.record(out, { source: src, key: 'k', profile: 'dnxhr' }, { id: 'P1', name: 'Film' });
    const read = c.read();
    assert.equal(read.files[out].source, src);
    assert.equal(read.files[out].key, 'k');
    assert.deepEqual(fs.readdirSync(path.dirname(c.file)).filter(f => f.includes('.tmp')), []);
});

test('sweep keeps: recently seen project, other project still using it, missing original, no project', () => {
    const { c, src, out } = setup();
    const t0 = Date.now();
    c.record(out, { source: src, profile: 'dnxhr' }, { id: 'P1' }, t0 - 40 * DAY);
    c.record(out, { source: src, profile: 'dnxhr' }, { id: 'P2' }, t0 - 5 * DAY);
    assert.deepEqual(c.sweep(30, t0), [], 'P2 used it 5 days ago');
    c.seen({ id: 'P2' }, t0 - 2 * DAY + 3 * 3600e3); // old enough to rewrite
    const { c: c2, src: s2, out: o2 } = setup();
    c2.record(o2, { source: s2, profile: 'dnxhr' }, { id: 'P1' }, t0 - 40 * DAY);
    c2.seen({ id: 'P1' }, t0);
    assert.deepEqual(c2.sweep(30, t0), [], 'seen again today');
    const { c: c3, src: s3, out: o3 } = setup();
    c3.record(o3, { source: s3, profile: 'dnxhr' }, { id: 'P1' }, t0 - 40 * DAY);
    fs.rmSync(s3);
    assert.deepEqual(c3.sweep(30, t0), [], 'original gone: the copy is all there is');
    const { c: c4, src: s4, out: o4 } = setup();
    c4.record(o4, { source: s4, profile: 'dnxhr' }, null, t0 - 40 * DAY);
    assert.deepEqual(c4.sweep(30, t0), [], 'no project known');
});

test('options: recorded with the copy, returned by missing(); legacy profile-only records have none', () => {
    const { c, src, out } = setup();
    const out2 = path.join(path.dirname(out), 'clip_mp4.mp4');
    c.record(out, { source: src, key: 'k', profile: 'dnxhr' }, { id: 'P1', name: 'Film' });
    c.record(out2, { source: src, key: 'k', profile: 'mp4', options: { res: '720', fps: 0, crf: 23 } }, { id: 'P1', name: 'Film' });
    fs.rmSync(out); 
    const m = Object.fromEntries(c.missing('P1').map(x => [x.out, x]));
    assert.equal(m[out].options, undefined);
    fs.writeFileSync(out, 'b'); fs.rmSync(out2, { force: true });
    assert.deepEqual(c.missing('P1')[0].options, { res: '720', fps: 0, crf: 23 });
});

test('sweep: a copy made beside its original is never deleted; an old record without the flag still is', () => {
    const { c, src, out } = setup();
    const t0 = Date.now();
    const beside = path.join(path.dirname(src), 'clip_converted.mov');
    fs.writeFileSync(beside, 'c');
    c.record(beside, { source: src, key: 'k', profile: 'dnxhr', beside: true }, { id: 'P1' }, t0 - 40 * DAY);
    c.record(out, { source: src, key: 'k', profile: 'dnxhr' }, { id: 'P1' }, t0 - 40 * DAY);
    assert.deepEqual(c.sweep(30, t0), [out]);
    assert.ok(fs.existsSync(beside));
    assert.equal(c.read().files[beside].beside, true);
});

test('find: matches only the same source, profile and options (defaults count as options), in the asked folder', () => {
    const { c, src, out } = setup();
    c.record(out, { source: src, key: 'k', profile: 'mp4', options: { res: '720', fps: 0, crf: 23 } }, { id: 'P1' });
    assert.equal(c.find(src, 'mp4', { res: '720', fps: 0, crf: 23 }), out);
    assert.equal(c.find(src, 'mp4', { res: '720', crf: 23 }), out, 'fps 0 is its default');
    assert.equal(c.find(src, 'mp4', { res: '720', fps: 0, crf: 18 }), null, 'other options');
    assert.equal(c.find(src, 'dnxhr'), null, 'other profile');
    assert.equal(c.find(path.join(path.dirname(src), 'other.webm'), 'mp4', { res: '720', fps: 0, crf: 23 }), null, 'other source');
    assert.equal(c.find(src, 'mp4', { res: '720', fps: 0, crf: 23 }, path.dirname(out)), out);
    assert.equal(c.find(src, 'mp4', { res: '720', fps: 0, crf: 23 }, path.dirname(src)), null, 'other folder');
});

test('two open panels keep each other\'s records', () => {
    const { c: a, src, out } = setup(), other = path.join(path.dirname(out), 'second.mov');
    const b = new Conversions(() => path.dirname(src));
    a.read(); b.read();
    a.record(out, { source: src, key: 'k', profile: 'dnxhr' }, { id: 'P1', name: 'Film' });
    b.record(other, { source: src, key: 'k', profile: 'prores' }, { id: 'P2', name: 'Other' });
    a.restored(out);
    assert.deepEqual(Object.keys(new Conversions(() => path.dirname(src)).read().files).sort(), [out, other].sort());
    assert.deepEqual(fs.readdirSync(path.dirname(a.file)).filter(f => /\.(tmp|lock)/.test(f)), []);
});
