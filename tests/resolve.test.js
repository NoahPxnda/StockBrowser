// ResolveBridge against a small fake of Resolve's object model.
const test = require('node:test');
const assert = require('node:assert');
const { ResolveBridge, timecodeToFrames, framesToTimecode } = require('../plugin/core/resolve');
const { fakeResolve } = require('./fake_resolve');

test('timecode helpers', () => {
    assert.equal(timecodeToFrames('01:00:00:00', 24), 86400);
    assert.equal(timecodeToFrames('00:00:01:12', 24), 36);
    assert.equal(framesToTimecode(86400 + 36, 24), '01:00:01:12');
    assert.equal(timecodeToFrames('00:01:00;02', 29.97), 1800);
});

test('clip already in the project is reused, not imported again', async () => {
    const f = fakeResolve({ clips: ['C:\\Lib\\Videos\\pexels\\sky_42_1080p.mp4'] });
    const b = new ResolveBridge(f.wi, 'id');
    const r = await b.addToTimeline('c:\\lib\\videos\\pexels\\SKY_42_1080p.mp4', 'video', 10);
    assert.equal(r.imported, false);
    assert.equal(f.log.filter(l => l[0] === 'ImportMedia').length, 0);
});

test('new clip goes into Stock Library/Videos and lands at the playhead', async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    const r = await b.addToTimeline('C:\\Lib\\a.mp4', 'video', 10);
    assert.equal(r.imported, true);
    assert.deepEqual(f.log.find(l => l[0] === 'ImportMedia'), ['ImportMedia', 'Videos', 'C:\\Lib\\a.mp4']);
    const append = f.log.find(l => l[0] === 'Append')[1];
    assert.equal(append.recordFrame, timecodeToFrames('01:00:10:00', 24));
    assert.equal(append.trackIndex, 1);
    assert.equal(append.mediaType, 1);
    assert.equal(f.tl.playhead, framesToTimecode(append.recordFrame + 240, 24), 'playhead moved to clip end');

    // Second add of the same file: found in the bin, no second import.
    f.tl.playhead = '01:00:30:00';
    const r2 = await b.addToTimeline('C:\\Lib\\a.mp4', 'video', 10);
    assert.equal(r2.imported, false);
    assert.equal(f.log.filter(l => l[0] === 'ImportMedia').length, 1);
    assert.equal(f.log.filter(l => l[0] === 'AddSubFolder').length, 2, 'bins created once');
});

test('busy track -> next free track; all busy -> new track', async () => {
    const start = timecodeToFrames('01:00:10:00', 24);
    const f = fakeResolve({ tracks: { video: [[[start - 10, start + 50]], []], audio: [[[start, start + 5]]] } });
    const b = new ResolveBridge(f.wi, 'id');
    const v = await b.addToTimeline('C:\\Lib\\v.mp4', 'video', 3, { movePlayhead: false });
    assert.equal(v.track, 2);
    const a = await b.addToTimeline('C:\\Lib\\s.mp3', 'audio', 1, { movePlayhead: false });
    assert.equal(a.track, 2);
    assert.equal(a.trackType, 'audio');
    assert.deepEqual(f.log.find(l => l[0] === 'AddTrack'), ['AddTrack', 'audio']);
    assert.equal(f.log.filter(l => l[0] === 'Append')[1][1].mediaType, 2);
});

test('inProject reports which library files the project has', async () => {
    const f = fakeResolve({ clips: ['C:\\Lib\\x.mp4'] });
    const b = new ResolveBridge(f.wi, 'id');
    // The first look doesn't wait for the (slow) Media Pool walk; the walk reports when it's done.
    let told = false;
    assert.deepEqual(await b.inProject(['C:\\Lib\\x.mp4'], { onFresh: () => { told = true; } }), []);
    await b.walking;
    assert.equal(told, true);
    assert.deepEqual(await b.inProject(['C:\\Lib\\x.mp4', 'C:\\Lib\\y.mp4']), ['C:\\Lib\\x.mp4']);
});

test('uses Resolve\'s promise API when it has one, and connects only once', async () => {
    const f = fakeResolve();
    let inits = 0;
    const wi = {
        Initialize: async () => { throw new Error('blocking API used'); }, GetResolve: async () => { throw new Error('blocking API used'); },
        InitializePromise: async () => { inits++; return true; }, GetResolvePromise: () => f.wi.GetResolve(),
    };
    const b = new ResolveBridge(wi, 'id');
    const [s1, s2] = await Promise.all([b.status(), b.status()]);
    assert.equal(s1.project, 'My Project');
    assert.equal(s2.project, 'My Project');
    assert.equal(inits, 1);
});

test('no Resolve -> not connected, no crash', async () => {
    const b = new ResolveBridge(null, 'id');
    assert.deepEqual(await b.status(), { connected: false, project: null, timeline: null });
    assert.deepEqual(await b.inProject(['a']), []);
});

test('timeline credits skip titles, generators and other items that are not media', async () => {
    const f = fakeResolve();
    const clip = p => ({ GetMediaPoolItem: async () => ({ GetClipProperty: async () => p }) });
    const notMedia = { GetMediaPoolItem: async () => { throw new Error('GetMediaPoolItem: Error response (Item is not a media)'); } };
    f.tl.GetItemListInTrack = async t => (t === 'video' ? [clip('C:\Lib\a.mp4'), notMedia, { GetMediaPoolItem: async () => null }] : [clip('C:\Lib\b.wav')]);
    const r = await new ResolveBridge(f.wi, 'id').timelineFiles();
    assert.deepEqual(r.files, ['C:\Lib\a.mp4', 'C:\Lib\b.wav']);
});
