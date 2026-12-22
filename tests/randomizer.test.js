// Custom Randomizer: picking the clips, and placing them in Resolve.
const test = require('node:test');
const assert = require('node:assert');
const { secs, makeMix, swap } = require('../plugin/core/randomizer');

const overlaps = list => list.some((a, i) => list.some((b, j) => i < j && a.file === b.file && a.start < b.start + b.len && b.start < a.start + a.len));

test('lengths are read as seconds or minutes:seconds', () => {
    assert.deepEqual(['4', '2.5', '1:30', '1:02:03'].map(secs), [4, 2.5, 90, 3723]);
    for (const bad of ['', 'x', '-1', '1:75', '1:2:3:4', '1:', 'Infinity']) assert.ok(Number.isNaN(secs(bad)), bad);
});

test('a mix fills the total with clips inside the limits and never repeats footage', () => {
    const files = [{ frames: 7000 }, { frames: 900 }, { frames: 60 }]; // enough that gaps between clips never block the last one
    for (let i = 0; i < 100; i++) {
        const { list, len } = makeMix(files, { min: 48, max: 96, total: 1000 });
        assert.equal(len, 1000);
        assert.ok(list.every(s => s.len >= 48 && s.len <= 96 && s.start >= 0 && s.start + s.len <= s.file.frames));
        assert.ok(!overlaps(list));
    }
});

test('a mix stops when the footage runs out, and a swap needs unused footage', () => {
    const files = [{ frames: 100 }];
    const { list, len } = makeMix(files, { min: 40, max: 40, total: 400 });
    assert.ok(len < 400 && list.length >= 1 && !overlaps(list));
    assert.equal(swap([{ frames: 40 }], [{ file: files[0], start: 0, len: 41 }], 0), null);
    const other = { frames: 500 }, next = swap([other], list, 0);
    assert.ok(next.file === other && next.len === 40);
    assert.deepEqual(makeMix(files, { min: 200, max: 200, total: 400 }), { list: [], len: 0 });
});

const { ResolveBridge } = require('../plugin/core/resolve');
const { fakeResolve } = require('./fake_resolve');
const clip = (path, start, length) => ({ path, bin: 'Videos', start, length });
function recordAppends(fake) {
    const calls = [];
    fake.pool.AppendToTimeline = async infos => { calls.push(infos); return infos.map(() => ({})); };
    return calls;
}

test('all clips go in with one import and one append, without gaps, on a free track', async () => {
    const fake = fakeResolve({ clips: ['C:/v/a.mp4'], tracks: { video: [[[86400, 90000]]], audio: [[]] }, clipFps: 25 });
    const calls = recordAppends(fake), imports = [], importMedia = fake.pool.ImportMedia;
    fake.pool.ImportMedia = async paths => { imports.push(paths); return importMedia(paths); };
    const r = await new ResolveBridge(fake.wi, 'x').addClips([clip('C:/v/a.mp4', 10, 2.04), clip('C:/v/b.mp4', 1, 3), clip('C:/v/c.mp4', 0, 2), clip('C:/v/b.mp4', 20, 2.5)]);
    assert.deepEqual(imports, [['C:/v/b.mp4', 'C:/v/c.mp4']]);
    assert.equal(calls.length, 1);
    const infos = calls[0];
    assert.deepEqual([r.placed, r.track, r.made], [4, 2, false]);
    assert.ok(infos.every(i => i.mediaType === 1 && i.trackIndex === 2));
    // Resolve's own length for a part: rounded down to whole timeline frames.
    let at = 86400 + 240;
    for (const i of infos) { assert.equal(i.recordFrame, at); at += Math.floor((i.endFrame - i.startFrame) * 24 / 25 + 1e-6); }
    assert.equal(at - 86640, Math.round(9.54 * 24));
    assert.equal(infos[0].startFrame, 250);
});

test('a new timeline gets a free name, and sound comes linked with the picture', async () => {
    const fake = fakeResolve({ clips: ['C:/v/a.mp4'], playhead: '01:00:00:00' });
    const calls = recordAppends(fake), names = [];
    fake.pool.CreateEmptyTimeline = async name => { names.push(name); return names.length > 1 ? fake.tl : null; };
    const r = await new ResolveBridge(fake.wi, 'x').addClips([clip('C:/v/a.mp4', 0, 2)], { audio: true, newTimeline: 'JoJo' });
    assert.deepEqual(names, ['JoJo', 'JoJo 2']);
    assert.equal(r.made, true);
    assert.equal(calls[0][0].recordFrame, 86400);
    assert.ok(!('mediaType' in calls[0][0]));
});
