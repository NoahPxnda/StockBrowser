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
    // Drop frame writes back what it reads, so the playhead lands where the clip ends.
    for (const [tc, fps] of [['01:00:00;00', 29.97], ['00:01:00;02', 29.97], ['00:10:00;00', 29.97], ['01:23:45;16', 29.97], ['00:01:00;04', 59.94]]) {
        assert.equal(framesToTimecode(timecodeToFrames(tc, fps), fps, true), tc);
    }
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
    assert.equal(append.mediaType, undefined, 'picture and sound in one append');
    assert.equal(f.tl.playhead, framesToTimecode(append.recordFrame + 240, 24), 'playhead moved to clip end');

    // Second add of the same file: found in the bin, no second import.
    f.tl.playhead = '01:00:30:00';
    const r2 = await b.addToTimeline('C:\\Lib\\a.mp4', 'video', 10);
    assert.equal(r2.imported, false);
    assert.equal(f.log.filter(l => l[0] === 'ImportMedia').length, 1);
    assert.equal(f.log.filter(l => l[0] === 'AddSubFolder').length, 2, 'bins created once');
});

test('every add gets a new track unless the outermost one is entirely empty', async () => {
    const start = timecodeToFrames('01:00:10:00', 24);
    const far = [[start + 5000, start + 5100]]; // a clip nowhere near the playhead still makes the track used
    const f = fakeResolve({ tracks: { video: [[], far], audio: [[], []] } });
    const b = new ResolveBridge(f.wi, 'id');
    const v = await b.addToTimeline('C:\Lib\v.mp4', 'video', 3, { movePlayhead: false, media: 'video' });
    assert.equal(v.track, 3, 'V1 is free at the playhead, but only the outermost track counts and V2 has a clip');
    const a = await b.addToTimeline('C:\Lib\s.mp3', 'audio', 1, { movePlayhead: false });
    assert.deepEqual([a.track, a.trackType], [2, 'audio'], 'A2 is the outermost and entirely empty: no new track');
    const a2 = await b.addToTimeline('C:\Lib\s.mp3', 'audio', 1, { movePlayhead: false });
    assert.equal(a2.track, 3);
    assert.deepEqual(f.log.filter(l => l[0] === 'AddTrack').map(l => l[1]), ['video', 'audio']);
    assert.equal(f.log.filter(l => l[0] === 'Append')[1][1].mediaType, 2);
});

test('a sequence keeps its clips on the tracks its first clip got', async () => {
    const f = fakeResolve({ tracks: { video: [[[0, 10]]], audio: [[[0, 10]]] } });
    const b = new ResolveBridge(f.wi, 'id');
    const first = await b.addToTimeline('C:\Lib\1.mp4', 'video', 3);
    assert.deepEqual([first.track, first.audioTrack], [2, 2]);
    const next = await b.addToTimeline('C:\Lib\2.mp4', 'video', 3, { keep: { video: 2, audio: 2 } });
    assert.equal(next.track, 2);
    assert.equal(f.log.filter(l => l[0] === 'AddTrack').length, 2, 'no tracks beyond the first clip\'s');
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

// Items for the credits walk: media clips, Fusion clips/titles, nested and compound clips.
const mediaItem = (p, extra = {}) => ({ GetMediaPoolItem: async () => ({ GetClipProperty: async k => (k === 'File Path' ? p : ''), ...extra }) });
const compOf = (...attrs) => ({ GetToolList: async () => Object.fromEntries(attrs.map((a, i) => [i + 1, { GetAttrs: async () => a }])) });
const fusionTitle = comp => ({
    GetMediaPoolItem: async () => { throw new Error('Item is not a media'); },
    GetFusionCompCount: async () => 1, GetFusionCompByIndex: async () => comp,
});

test('timeline credits read Loader and MediaIn files inside Fusion comps', async () => {
    const f = fakeResolve();
    const comp = compOf({ TOOLST_Clip_Name: { 1: 'C:\\Lib\\l.png' } }, { TOOLST_Clip_Name: ['C:\\Lib\\m.mp4'] }, { TOOLB_Other: 1 });
    f.tl.GetItemListInTrack = async t => (t === 'video' ? [fusionTitle(comp)] : []);
    const r = await new ResolveBridge(f.wi, 'id').timelineFiles();
    assert.deepEqual(r.files, ['C:\\Lib\\l.png', 'C:\\Lib\\m.mp4']);
});

test('timeline credits follow nested timelines and survive a cycle', async () => {
    const uid = id => ({ GetUniqueId: async () => id, GetClipProperty: async () => '' });
    const inner = { GetName: async () => 'Inner', GetMediaPoolItem: async () => uid('t2'), GetTrackCount: async t => (t === 'video' ? 1 : 0),
        GetItemListInTrack: async () => [mediaItem('C:\\Lib\\n.mp4'), { GetMediaPoolItem: async () => uid('t1') }] };
    const main = { GetMediaPoolItem: async () => uid('t1') };
    const f = fakeResolve({ timelines: [main, inner] });
    f.tl.GetMediaPoolItem = main.GetMediaPoolItem;
    f.tl.GetItemListInTrack = async t => (t === 'video' ? [{ GetMediaPoolItem: async () => uid('t2') }] : []);
    const r = await new ResolveBridge(f.wi, 'id').timelineFiles();
    assert.deepEqual(r.files, ['C:\\Lib\\n.mp4']);
});

test('timeline credits read compound clips through an OTIO export, then delete it', async () => {
    const f = fakeResolve();
    const compound = mediaItem('', { GetClipProperty: async k => (k === 'Type' ? 'Compound' : '') });
    f.tl.GetItemListInTrack = async t => (t === 'video' ? [mediaItem('C:\\Lib\\top.mp4'), compound] : []);
    let exported = null;
    f.tl.Export = async (file, type, sub) => {
        exported = file;
        assert.deepEqual([type, sub], ['otio', 'none']);
        const ref = u => ({ OTIO_SCHEMA: 'ExternalReference.1', target_url: u });
        const clip = u => ({ OTIO_SCHEMA: 'Clip.2', media_references: { DEFAULT_MEDIA: ref(u) } });
        require('fs').writeFileSync(file, JSON.stringify({ tracks: { children: [{ children: [clip('C:\\Lib\\c one.mp4'), { children: [clip('file://localhost/C:/Lib/deep.wav')] }] }] } }));
        return true;
    };
    const r = await new ResolveBridge(f.wi, 'id').timelineFiles();
    assert.deepEqual(r.files.map(p => p.replace(/\\/g, '/')), ['C:/Lib/top.mp4', 'C:/Lib/c one.mp4', 'C:/Lib/deep.wav']);
    assert.equal(require('fs').existsSync(exported), false);

    // A failed export costs only the compound contents.
    f.tl.Export = async () => false;
    assert.deepEqual((await new ResolveBridge(f.wi, 'id').timelineFiles()).files, ['C:\\Lib\\top.mp4']);
});

test('timeline credits do not export when there is no compound clip', async () => {
    const f = fakeResolve();
    let exports = 0;
    f.tl.Export = async () => { exports++; return true; };
    f.tl.GetItemListInTrack = async t => (t === 'video' ? [mediaItem('C:\\Lib\\a.mp4')] : []);
    await new ResolveBridge(f.wi, 'id').timelineFiles();
    assert.equal(exports, 0);
});

test('a locked outermost track is never used, even when empty', async () => {
    const f = fakeResolve({ tracks: { video: [[]], audio: [[[0, 10]], []] } });
    f.tl.GetIsTrackLocked = async (t, i) => t === 'audio' && i === 2;
    const a = await new ResolveBridge(f.wi, 'id').addToTimeline('C:\Lib\hit.wav', 'audio', 1, { movePlayhead: false });
    assert.equal(a.track, 3);
});

test('videos: picture and sound in ONE linked append (one undo step), only the sound, or no sound', async () => {
    const f = fakeResolve();
    let linkCalls = 0;
    f.tl.SetClipsLinked = async () => { linkCalls++; return true; };
    const b = new ResolveBridge(f.wi, 'id');
    const av = await b.addToTimeline('C:\\Lib\\v.mp4', 'video', 3, { movePlayhead: false });
    assert.deepEqual([av.trackType, av.track, av.audioTrack], ['video', 1, 1]);
    const appends = f.log.filter(l => l[0] === 'Append');
    assert.equal(appends.length, 1);
    assert.equal(appends[0][1].mediaType, undefined);
    assert.equal(linkCalls, 0, 'Resolve links them itself; SetClipsLinked would be another undo step');
    const ao = await b.addToTimeline('C:\\Lib\\v.mp4', 'video', 3, { movePlayhead: false, media: 'audio' });
    assert.deepEqual([ao.trackType, ao.track, ao.audioTrack], ['audio', 2, null]);

    // A silent file: the picture goes on alone.
    const s = new ResolveBridge(fakeResolve().wi, 'id');
    const silent = await s.addToTimeline('C:\\Lib\\silent.mp4', 'video', 3, { movePlayhead: false });
    assert.deepEqual([silent.track, silent.audioTrack], [1, null]);
    await assert.rejects(s.addToTimeline('C:\\Lib\\silent.mp4', 'video', 3, { movePlayhead: false, media: 'audio' }), /no sound/);
});

test('picture + sound: one new index for both, reusing empty outermost tracks', async () => {
    const used = [[0, 10]];
    // V2 is the outermost and empty, A3 has a clip -> index 4 for both (V3, V4 and A4 added).
    const f = fakeResolve({ tracks: { video: [used, []], audio: [[], [], used] } });
    const r = await new ResolveBridge(f.wi, 'id').addToTimeline('C:\Lib\v.mp4', 'video', 3, { movePlayhead: false });
    assert.equal(r.track, 4);
    assert.deepEqual(f.log.filter(l => l[0] === 'AddTrack').map(l => l[1]), ['video', 'video', 'audio']);
    // V2 and A2 are both outermost and empty -> 2, nothing added.
    const g = fakeResolve({ tracks: { video: [used, []], audio: [used, []] } });
    const r2 = await new ResolveBridge(g.wi, 'id').addToTimeline('C:\Lib\v.mp4', 'video', 3, { movePlayhead: false });
    assert.equal(r2.track, 2);
    assert.equal(g.log.filter(l => l[0] === 'AddTrack').length, 0);
});

test('track scan stays logarithmic on a long track', async () => {
    const { trackFree } = require('../plugin/core/resolve');
    const items = Array.from({ length: 1000 }, (_, i) => [i * 100, i * 100 + 90]);
    const f = fakeResolve({ tracks: { video: [items, []], audio: [[]] } });
    assert.strictEqual(await trackFree(f.tl, 'video', 1, 50095, 50099), true); // in the gap after item 500
    assert.ok(f.tl.calls <= 25, `calls: ${f.tl.calls}`);
    f.tl.calls = 0;
    assert.strictEqual(await trackFree(f.tl, 'video', 1, 50050, 50060), false); // on a busy clip
    assert.ok(f.tl.calls <= 25, `calls: ${f.tl.calls}`);
});

// Every Resolve scripting call costs real time: count them through a proxy on a 20-clip timeline.
function counted(obj, n) {
    return new Proxy(obj, {
        get(t, k) {
            const v = t[k];
            if (typeof v !== 'function') return v;
            return async (...a) => { n.count++; const r = await v.apply(t, a); return r && typeof r === 'object' && !Array.isArray(r) && !('path' in r) ? counted(r, n) : r; };
        },
    });
}

test('adding one clip to a busy timeline stays under the Resolve call budget', async () => {
    const busy = Array.from({ length: 20 }, (_, i) => [i * 100, i * 100 + 90]);
    const f = fakeResolve({ clips: ['C:\Lib\a.mp4'], tracks: { video: [busy.map(c => c.map(x => x + 1e6))], audio: [[]] } });
    const n = { count: 0 };
    const b = new ResolveBridge(counted(f.wi, n), 'id');
    await b.addToTimeline('C:\Lib\a.mp4', 'video', 10, { status: { timeline: 'Timeline 1' } });
    assert.ok(n.count <= 22, `Resolve calls: ${n.count}`); // 2 of them add the clip's own V and A track
});

// A drag onto the timeline keeps the In/Out of the clip in the open Media Pool bin: that clip gets the marks.
test('markClip: the original file goes into the open bin and gets In/Out; clearing takes them off', async () => {
    const f = fakeResolve({ clipFps: 30 });
    const b = new ResolveBridge(f.wi, 'id');
    await b.markClip('k', 'C:\Lib\s.wav', { start: 5, end: 10 });
    await b.markClip('k', 'C:\Lib\s.wav', { start: 1, end: 2 });
    assert.deepEqual(f.log, [
        ['ImportMedia', 'Master', 'C:\Lib\s.wav'],
        ['MarkInOut', 'C:\Lib\s.wav', 150, 299],
        ['MarkInOut', 'C:\Lib\s.wav', 30, 59],
    ]);
    await b.clearMarks('k');
    await b.clearMarks('k');
    assert.deepEqual(f.log.slice(3), [['ClearMarkInOut', 'C:\Lib\s.wav']]);
});

test('markClip: a copy in another bin does not count, and two calls at once import once', async () => {
    const f = fakeResolve({ clips: ['C:\Lib\s.wav'], clipFps: 30 });
    const open = { name: 'Open', clips: [], GetName: async () => 'Open', GetClipList: async () => open.clips, GetSubFolderList: async () => [] };
    const pool = await (await (await f.wi.GetResolve()).GetProjectManager().then(m => m.GetCurrentProject())).GetMediaPool();
    await pool.SetCurrentFolder(open);
    const b = new ResolveBridge(f.wi, 'id');
    const part = { start: 0, end: 1 };
    await Promise.all([b.markClip('k', 'C:\Lib\s.wav', part), b.markClip('k', 'c:\lib\S.WAV', part)]);
    assert.deepEqual(f.log.filter(l => l[0] === 'ImportMedia'), [['ImportMedia', 'Open', 'C:\Lib\s.wav']]);
});

test('playhead stays put when it should not move, though Resolve moves it on append', async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    const first = await b.addToTimeline('C:\Lib\v.mp4', 'video', 10, { movePlayhead: false });
    assert.equal(f.tl.playhead, '01:00:10:00');
    // So the next clip stacks on the next free track at the same spot.
    const second = await b.addToTimeline('C:\Lib\w.mp4', 'video', 10, { movePlayhead: false });
    assert.deepEqual([first.track, second.track], [1, 2]);
});

test('on the Fusion page a picture becomes a Loader node; sound still goes on the timeline', async () => {
    const f = fakeResolve();
    const tools = [], comp = {
        StartUndo: async () => {}, EndUndo: async () => {}, SetActiveTool: async () => {},
        AddTool: async name => { const t = { name, inputs: {}, SetInput: async (k, v) => { t.inputs[k] = v; }, GetAttrs: async () => ({ TOOLS_Name: `${name}1` }) }; tools.push(t); return t; },
    };
    (await f.wi.GetResolve()).GetCurrentPage = async () => 'fusion';
    f.tl.GetCurrentVideoItem = async () => ({ GetFusionCompByIndex: async () => comp });
    const b = new ResolveBridge(f.wi, 'id');
    const r = await b.addToTimeline('C:\Lib\a.png', 'image', 5);
    assert.equal(r.fusion, 'Loader1');
    assert.deepEqual([tools[0].name, tools[0].inputs.Clip], ['Loader', 'C:\Lib\a.png']);
    assert.equal(f.log.filter(l => l[0] === 'Append').length, 0);
    const s = await b.addToTimeline('C:\Lib\a.wav', 'audio', 5);
    assert.equal(s.fusion, undefined);
    assert.equal(f.log.filter(l => l[0] === 'Append').length, 1);
});

test('a sound is normalized by Resolve on the timeline, not by a copy on disk', async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    const r = await b.addToTimeline('C:\Lib\s.mp3', 'audio', 1, { normalize: { mode: 'loudness', target: -16 } });
    assert.equal(r.normalized, true);
    assert.deepEqual(f.log.find(l => l[0] === 'Normalize'), ['Normalize', 1, { normalizationMode: 'ITU-R BS.1770-4', targetLoudness: -16, setLevelMode: 'independent' }]);
    await b.addToTimeline('C:\Lib\p.mp3', 'audio', 1, { normalize: { mode: 'peak', target: -1 } });
    assert.equal(f.log.filter(l => l[0] === 'Normalize')[1][2].normalizationMode, 'Sample Peak Program');
    await b.addToTimeline('C:\Lib\v.mp4', 'video', 1, { normalize: { mode: 'peak', target: -1 } });
    assert.equal(f.log.filter(l => l[0] === 'Normalize').length, 2, 'videos are left alone');
    await b.addToTimeline('C:\Lib\off.mp3', 'audio', 1);
    assert.equal(f.log.filter(l => l[0] === 'Normalize').length, 2, 'setting off: no normalizing');
});

test('two imports of the same file started together import it once', async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    const [a, c] = await Promise.all([b.importOnly('C:\Lib\a.mp4', 'video'), b.importOnly('C:\Lib\a.mp4', 'video')]);
    assert.equal(f.log.filter(l => l[0] === 'ImportMedia').length, 1);
    assert.deepEqual([a.imported, c.imported].sort(), [false, true]);
});

test('a failed import puts the open Media Pool bin back', async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    const open = await f.pool.GetCurrentFolder();
    f.pool.ImportMedia = async () => { throw new Error('import failed'); };
    await assert.rejects(b.importOnly('C:\Lib\a.mp4', 'video'), /import failed/);
    assert.equal(await f.pool.GetCurrentFolder(), open);
});
