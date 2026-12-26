// Swap clip, the Resolve side, against a fake timeline that behaves as Resolve 21.2.2 was seen to.
const test = require('node:test');
const assert = require('node:assert');
const { ResolveBridge } = require('../plugin/core/resolve');
const { swapPart } = require('../plugin/core/swap');
const { fakeTimeline } = require('./fake_timeline');

const STATUS = { projectId: 'p1', timelineId: 't1' };

// Three clips in a row, 2 s each at 60 fps; the middle one gets swapped. The new file: 6 s at 30 fps.
function scene({ old = {}, fresh = {}, freshPath = 'C:/Lib/new.mp4', neighbours = true, ...options } = {}) {
    const t = fakeTimeline(options);
    const a = t.clip('C:/Lib/a.mp4', { frames: 600 });
    const b = t.clip('C:/Lib/old.mp4', { frames: 600 });
    const c = t.clip('C:/Lib/c.mp4', { frames: 600 });
    const file = t.clip(freshPath, { srcFps: 30, frames: 180, ...fresh });
    if (neighbours) {
        t.place(a, { start: 0, end: 120 });
        t.place(c, { start: 240, end: 360 });
    }
    const target = t.place(b, { start: 120, end: 240, from: 60, ...old });
    const bridge = new ResolveBridge(t.wi, 'id');
    const swap = (opts = {}) => bridge.swapClip(freshPath, opts.kind || 'video', { status: STATUS, id: (target.video || target.audio).uid, what: 'both', part: { start: 1, end: 6 }, bin: '', color: '', ...opts });
    return { ...t, bridge, target, file, swap };
}

const at = (t, type, track, start) => t.pieces().find(p => p.type === type && p.track === track && p.start === start && !p.transition);
const ops = t => t.state.log.map(e => e[0]);
const others = list => list.filter(p => p.file !== 'C:/Lib/old.mp4' && p.file !== 'C:/Lib/new.mp4');

test('a plain swap replaces picture and sound, leaves the neighbours alone and makes four changes', async () => {
    const t = scene({ old: { look: { zoom: 2 }, sound: { volume: -6 } } });
    const before = t.pieces();
    const r = await t.swap();
    assert.deepEqual(ops(t), ['Append', 'CopyAttributes', 'CopyAttributes', 'SetPosition']);
    for (const type of ['video', 'audio']) {
        const piece = at(t, type, 1, 120);
        assert.deepEqual([piece.file, piece.end, piece.from], ['C:/Lib/new.mp4', 240, 30]);
    }
    assert.deepEqual(at(t, 'video', 1, 120).look, { zoom: 2 });
    assert.deepEqual(at(t, 'audio', 1, 120).sound, { volume: -6 });
    assert.deepEqual(at(t, 'video', 1, 120).linked, ['audio1@120']);
    assert.deepEqual(others(t.pieces()), others(before));
    assert.equal(t.pieces().length, before.length);
    assert.equal(t.state.playhead, '00:00:02:00');
    assert.deepEqual(
        [r.name, r.from, r.to, r.empty, r.keptSound, r.soundFailed, r.notes, r.destination.projectId],
        ['old.mp4', 1, 3, 0, false, false, [], 'p1']);
});

test('a playhead that Resolve moves late to the new clip is put back; one the user moves stays', async () => {
    const wait = ms => new Promise(done => setTimeout(done, ms));
    for (const back of [false, true]) {
        const t = scene();
        await t.swap();
        if (back) await t.bridge.swapBack();
        t.state.playhead = '00:00:08:59';
        await wait(500);
        assert.equal(t.state.playhead, '00:00:02:00');
        t.state.playhead = '00:00:05:00';
        await wait(500);
        assert.equal(t.state.playhead, '00:00:05:00');
        // The next job ends it, after one last look.
        t.state.playhead = '00:00:08:59';
        await t.bridge.inTurn(async () => assert.equal(t.state.playhead, '00:00:02:00'));
        t.state.playhead = '00:00:08:59';
        await wait(500);
        assert.equal(t.state.playhead, '00:00:08:59');
    }
});

test('swapPart picks the part that goes in', () => {
    const base = { spot: 120, fps: 60, srcFps: 30, srcFrames: 180, part: null };
    assert.deepEqual(swapPart({ ...base, random: () => 0 }), { startFrame: 0, endFrame: 60, length: 120 });
    assert.deepEqual(swapPart({ ...base, random: () => 0.5 }), { startFrame: 60, endFrame: 120, length: 120 });
    assert.deepEqual(swapPart({ ...base, random: () => 0.9999 }), { startFrame: 120, endFrame: 180, length: 120 });
    assert.deepEqual(swapPart({ ...base, part: { start: 1, end: 6 } }), { startFrame: 30, endFrame: 90, length: 120 });
    assert.deepEqual(swapPart({ ...base, part: { start: 1, end: 1.5 } }), { startFrame: 30, endFrame: 45, length: 30 });
    assert.deepEqual(swapPart({ ...base, part: { start: 0, end: Infinity } }), { startFrame: 0, endFrame: 60, length: 120 });
    // 61 frames of a 60 fps timeline at 25 fps: one more source frame than fits, never more than the spot.
    assert.deepEqual(swapPart({ spot: 61, fps: 60, srcFps: 25, srcFrames: 100, part: null, random: () => 0 }), { startFrame: 0, endFrame: 26, length: 61 });
    assert.deepEqual(swapPart({ ...base, srcFrames: 30, random: () => 0.7 }), { startFrame: 0, endFrame: 30, length: 60 });
});

test('a step that fails before the move leaves the timeline as it was', async () => {
    for (const failAt of ['Append', 'Nameless', 'SetEnd', 'CopyAttributes', 'SetPosition']) {
        const t = scene({ fresh: { srcFps: 25, frames: 150 }, old: { end: 181, from: 0 }, neighbours: false });
        const before = t.pieces(), ids = t.ids();
        t.state.failAt = failAt;
        await assert.rejects(t.swap(), /Nothing was swapped|no sound to place/, failAt);
        assert.deepEqual(t.pieces(), before, failAt);
        assert.deepEqual(t.ids(), ids, failAt);
    }
});

test('a check that fails changes nothing', async () => {
    const cases = {
        'locked V': [t => t.state.locked.add('video1'), /Track V1 is locked/],
        'locked A': [t => t.state.locked.add('audio1'), /Track A1 is locked/],
        'clip gone': [t => t.state.tracks.video[0].splice(1, 1), /Nothing was swapped/],
        'other page': [t => { t.state.page = 'color'; }, /Edit or Cut page/],
        'old Resolve': [t => { t.state.version = [21, 1, 1]; }, /21\.1\.2/],
    };
    for (const [name, [breakIt, error]] of Object.entries(cases)) {
        const t = scene();
        breakIt(t);
        await assert.rejects(t.swap(), error, name);
        assert.deepEqual(t.state.log, [], name);
    }
    const t = scene();
    t.state.timelineId = 't2';
    assert.equal((await t.swap()).destinationChanged.timelineId, 't2');
    assert.deepEqual(t.state.log, []);
});

test('a clip trimmed while the new one was being placed is left alone', async () => {
    const t = scene();
    const copy = t.target.video.CopyAttributes;
    t.target.video.CopyAttributes = (...args) => { t.target.video.d.end = 200; return copy(...args); };
    await assert.rejects(t.swap(), /changed.*Nothing was swapped/);
    assert.equal(at(t, 'video', 1, 120).file, 'C:/Lib/old.mp4');
    assert.equal(t.pieces().filter(p => p.file === 'C:/Lib/new.mp4').length, 0);
});

test('a timeline switched while the new clip was being placed reports it and removes the new clip', async () => {
    const t = scene();
    const before = t.pieces();
    const copy = t.target.audio.CopyAttributes;
    t.target.audio.CopyAttributes = (...args) => { t.state.timelineId = 't2'; return copy(...args); };
    assert.ok((await t.swap()).destinationChanged);
    assert.deepEqual(t.pieces(), before);
});

test('a shorter part leaves a gap, and the rest of the old clip goes only after the move', async () => {
    const t = scene();
    const before = t.pieces();
    const r = await t.swap({ part: { start: 1, end: 1.5 } });
    assert.ok(ops(t).indexOf('DeleteClips') > ops(t).indexOf('SetPosition'));
    assert.equal(r.empty, 1.5);
    for (const type of ['video', 'audio']) assert.equal(at(t, type, 1, 120).end, 150);
    assert.equal(t.pieces().filter(p => p.file === 'C:/Lib/old.mp4').length, 0);
    assert.deepEqual(others(t.pieces()), others(before));
});

test('a picture on V2 with its sound on A1 takes two moves and leaves A2 alone', async () => {
    const t = scene({ old: { track: 2, soundTrack: 1 }, neighbours: false });
    const music = t.clip('C:/Lib/music.wav', { type: 'Audio', seconds: 30 });
    t.place(music, { soundTrack: 2, start: 0, end: 600 });
    const before = t.pieces().filter(p => p.file === 'C:/Lib/music.wav');
    await t.swap();
    assert.equal(ops(t).filter(o => o === 'SetPosition').length, 2);
    assert.equal(at(t, 'video', 2, 120).file, 'C:/Lib/new.mp4');
    assert.equal(at(t, 'audio', 1, 120).file, 'C:/Lib/new.mp4');
    assert.deepEqual(at(t, 'video', 2, 120).linked, ['audio1@120']);
    assert.deepEqual(t.pieces().filter(p => p.file === 'C:/Lib/music.wav'), before);
});

test('old sound with other edges than its picture does not overwrite the neighbour', async () => {
    const t = scene({ old: { soundStart: 140, soundEnd: 230 } });
    const before = others(t.pieces());
    await t.swap();
    assert.deepEqual(others(t.pieces()), before);
    const sound = at(t, 'audio', 1, 140);
    assert.deepEqual([sound.file, sound.end], ['C:/Lib/new.mp4', 230]);
    assert.equal(at(t, 'video', 1, 120).end, 240);
});

test('a second sound of the same picture is removed with the first', async () => {
    const t = scene();
    const extra = t.clip('C:/Lib/old.wav', { type: 'Audio', seconds: 30 });
    const second = t.place(extra, { soundTrack: 2, start: 120, end: 240 }).audio;
    second.links.add(t.target.video);
    t.target.video.links.add(second);
    await t.swap();
    assert.equal(t.pieces().filter(p => p.file === 'C:/Lib/old.wav').length, 0);
});

test('swap leaves the timeline alone when secondary sound moves during preparation', async () => {
    const t = scene();
    const extra = t.clip('C:/Lib/old.wav', { type: 'Audio', seconds: 30 });
    const second = t.place(extra, { soundTrack: 2, start: 120, end: 240 }).audio;
    second.links.add(t.target.video);
    t.target.video.links.add(second);
    const copy = t.target.video.CopyAttributes;
    t.target.video.CopyAttributes = async (...args) => {
        assert(await second.SetPosition({ trackIndex: 2, startFrame: 500 }, false));
        return copy(...args);
    };
    const ids = t.ids();

    await assert.rejects(t.swap(), /changed.*Nothing was swapped/);
    assert.deepEqual(t.ids(), ids);
    assert.equal(at(t, 'audio', 2, 500).file, 'C:/Lib/old.wav');
});

test('swap cleanup preserves secondary sound moved after the replacement', async () => {
    const t = scene();
    const extra = t.clip('C:/Lib/old.wav', { type: 'Audio', seconds: 30 });
    const second = t.place(extra, { soundTrack: 2, start: 120, end: 240 }).audio;
    second.links.add(t.target.video);
    t.target.video.links.add(second);
    const list = t.tl.GetItemListInTrack;
    let moved = false;
    t.tl.GetItemListInTrack = async (...args) => {
        if (!moved && ops(t).includes('SetPosition')) {
            moved = true;
            assert(await second.SetPosition({ trackIndex: 2, startFrame: 500 }, false));
        }
        return list(...args);
    };

    await t.swap();
    assert.equal(at(t, 'audio', 2, 500).file, 'C:/Lib/old.wav');
    await assert.rejects(t.bridge.swapBack(), /timeline changed since the swap/);
});

test('short swap cleanup never deletes a different clip inserted into the tail', async () => {
    const t = scene();
    const insert = t.place(t.clip('other.mp4', { frames: 40 }), { track: 2, start: 5, end: 25, only: 'picture' }).video;
    const list = t.tl.GetItemListInTrack;
    let moved = false;
    t.tl.GetItemListInTrack = async (...args) => {
        if (!moved && ops(t).includes('SetPosition')) {
            moved = true;
            assert(await insert.SetPosition({ trackIndex: 1, startFrame: 200 }, false));
        }
        return list(...args);
    };
    await t.swap({ part: { start: 0, end: 1 } });
    assert(moved);
    assert.equal(at(t, 'video', 1, 200)?.file, 'other.mp4');
});

test('sound only and picture only replace one half and link it to the other', async () => {
    let t = scene();
    await t.swap({ what: 'sound' });
    assert.equal(at(t, 'video', 1, 120).file, 'C:/Lib/old.mp4');
    assert.equal(at(t, 'audio', 1, 120).file, 'C:/Lib/new.mp4');
    assert.deepEqual(at(t, 'video', 1, 120).linked, ['audio1@120']);

    t = scene();
    const r = await t.swap({ what: 'picture' });
    assert.equal(at(t, 'video', 1, 120).file, 'C:/Lib/new.mp4');
    assert.equal(at(t, 'audio', 1, 120).file, 'C:/Lib/old.mp4');
    assert.deepEqual(at(t, 'video', 1, 120).linked, ['audio1@120']);
    assert.equal(r.keptSound, false);
});

test('a silent clip, a picture and a GIF keep the old sound', async () => {
    for (const [name, fresh, opts] of [
        ['silent', { audio: false }, {}],
        ['image', { type: 'Still' }, { kind: 'image' }],
        ['gif', {}, { noSound: true }],
    ]) {
        const t = scene({ fresh });
        const r = await t.swap({ part: null, ...opts });
        const picture = at(t, 'video', 1, 120);
        assert.deepEqual([picture.file, picture.end], ['C:/Lib/new.mp4', 240], name);
        assert.equal(at(t, 'audio', 1, 120).file, 'C:/Lib/old.mp4', name);
        assert.deepEqual(picture.linked, ['audio1@120'], name);
        assert.equal(r.keptSound, true, name);
        if (name === 'image') assert.deepEqual([r.from, r.to], [null, null]);
    }
});

test('a sound result replaces only the sound', async () => {
    const t = scene({ fresh: { type: 'Audio', seconds: 30 }, freshPath: 'C:/Lib/new.wav' });
    await t.swap({ kind: 'audio', part: { start: 1, end: 9 } });
    assert.equal(at(t, 'video', 1, 120).file, 'C:/Lib/old.mp4');
    const sound = at(t, 'audio', 1, 120);
    assert.deepEqual([sound.file, sound.end, sound.from], ['C:/Lib/new.wav', 240, 60]);
    assert.deepEqual(sound.linked, ['video1@120']);
});

test('a half that the clip does not have is refused', async () => {
    let t = scene({ old: { only: 'picture' } });
    await assert.rejects(t.swap({ what: 'sound' }), /has no sound/);
    t = scene({ old: { only: 'sound' } });
    await assert.rejects(t.swap({ what: 'picture' }), /Only the sound is selected/);
    assert.deepEqual(t.state.log, []);
    t = scene({ old: { only: 'picture' } });
    await t.swap();
    assert.equal(t.pieces().filter(p => p.type === 'audio' && p.file === 'C:/Lib/new.mp4').length, 0);
});

const MARKER = { color: 'Red', name: 'cut here', note: '', duration: 1, customData: '' };

// Transitions on both edges, fades, markers and a clip without a color whose replacement has one.
function dressed(options = {}) {
    const t = scene({ old: { fades: { FadeIn: 12, FadeOut: 0 }, markers: { 63: MARKER } }, fresh: { color: 'Orange' }, ...options });
    for (const type of ['video', 'audio']) { t.transition(type, 1, 108, 132); t.transition(type, 1, 228, 252); }
    return t;
}

test('transitions and fades come back, and a clip without a color does not get one', async () => {
    const t = dressed();
    const before = t.pieces();
    const r = await t.swap();
    const now = t.pieces();
    assert.deepEqual(now.filter(p => p.transition), before.filter(p => p.transition));
    for (const type of ['video', 'audio']) {
        assert.deepEqual(at(t, type, 1, 120).fades, { FadeIn: 12, FadeOut: 0 });
        assert.equal(at(t, type, 1, 120).color, '');
    }
    assert.deepEqual(at(t, 'video', 1, 120).markers, { 63: MARKER });
    assert.deepEqual(r.notes, []);
});

// Resolve draws a clip marker at (its number - GetLeftOffset()), so the numbers have to move with the part.
test('markers stay at the same place on the clip, wherever the new part starts in its file, and swap back restores them', async () => {
    // The old clip starts 60 frames into its file: marker 90 shows 30 frames in, marker 3 is hidden before it.
    const markers = { 3: MARKER, 90: MARKER };
    const cases = {
        'later part': [{}, { part: { start: 4, end: 6 } }, 270],
        'earlier part': [{}, { part: { start: 0, end: 2 } }, 30],
        picture: [{ fresh: { type: 'Still' } }, { kind: 'image', part: null }, 30],
    };
    for (const [name, [options, opts, number]] of Object.entries(cases)) {
        const t = scene({ old: { markers }, ...options });
        const before = t.pieces();
        await t.swap(opts);
        assert.deepEqual(at(t, 'video', 1, 120).markers, { [number]: MARKER }, name);
        await t.bridge.swapBack();
        assert.deepEqual(t.pieces(), before, name);
    }
});

test('a swap and a swap back on the Cut page stay on the Cut page', async () => {
    const t = scene();
    t.state.page = 'cut';
    await t.swap();
    assert.equal(t.state.page, 'cut');
    await t.bridge.swapBack();
    assert.equal(t.state.page, 'cut');
});

test('a transition that cannot be put back is reported', async () => {
    const t = dressed();
    t.state.failAt = 'AddTransition';
    assert.deepEqual((await t.swap()).notes, ['A transition could not be put back.']);
});

test('a second move that fails keeps the old sound', async () => {
    const t = scene({ old: { track: 2, soundTrack: 1 }, neighbours: false });
    t.state.failAt = 'SetPosition2';
    const r = await t.swap();
    assert.equal(r.soundFailed, true);
    assert.equal(at(t, 'video', 2, 120).file, 'C:/Lib/new.mp4');
    assert.equal(at(t, 'audio', 1, 120).file, 'C:/Lib/old.mp4');
    assert.deepEqual(at(t, 'video', 2, 120).linked, ['audio1@120']);
    assert.equal(t.pieces().filter(p => p.file === 'C:/Lib/new.mp4').length, 1);
});

test('the Fusion composition is asked about, and no changes nothing', async () => {
    const t = scene({ old: { fusion: ['comp text'] } });
    assert.deepEqual(await t.swap({ confirmFusion: async () => false }), { cancelled: true });
    assert.deepEqual(t.state.log, []);
});

test('swap back returns every swap to the start', async () => {
    const cases = {
        'shorter part': [{}, { part: { start: 1, end: 1.5 } }],
        'two tracks': [{ old: { track: 2, soundTrack: 1 } }, {}],
        'other sound edges': [{ old: { soundStart: 140, soundEnd: 230 } }, {}],
        'sound only': [{}, { what: 'sound' }],
        'picture only': [{}, { what: 'picture' }],
        silent: [{ fresh: { audio: false } }, {}],
        image: [{ fresh: { type: 'Still' } }, { kind: 'image', part: null }],
        'half speed': [{ old: { speed: 50, rate: 0.5 } }, {}],
        fusion: [{ old: { fusion: ['comp text'] } }, { confirmFusion: async () => true }],
    };
    for (const [name, [options, opts]] of Object.entries(cases)) {
        const t = scene(options);
        const before = t.pieces();
        await t.swap(opts);
        await t.bridge.swapBack();
        assert.deepEqual(t.pieces(), before, name);
    }
    const t = dressed();
    const before = t.pieces();
    await t.swap();
    await t.bridge.swapBack();
    assert.deepEqual(t.pieces(), before, 'dressed');
    await assert.rejects(t.bridge.swapBack(), /Use Ctrl\+Z/, 'once only');
});

test('the old sound can be removed, and swap back brings it back', async () => {
    const t = scene({ fresh: { audio: false }, old: { sound: { AudioVolume: -6, AudioPan: 20 } } });
    const before = t.pieces();
    await t.swap();
    await t.bridge.removeOldSound();
    assert.equal(at(t, 'audio', 1, 120), undefined);
    await assert.rejects(t.bridge.removeOldSound(), /no old sound/i);
    await t.bridge.swapBack();
    assert.deepEqual(t.pieces(), before);
});

test('remove old sound leaves all retained sound alone if one clip has moved', async () => {
    const t = scene({ fresh: { audio: false } });
    const extra = t.clip('C:/Lib/old.wav', { type: 'Audio', seconds: 30 });
    const second = t.place(extra, { soundTrack: 2, start: 120, end: 240 }).audio;
    second.links.add(t.target.video);
    t.target.video.links.add(second);
    assert((await t.swap()).keptSound);
    assert(await t.target.audio.SetPosition({ trackIndex: 2, startFrame: 500 }, false));
    const before = t.pieces();
    t.state.log.length = 0;

    await assert.rejects(t.bridge.removeOldSound(), /timeline changed since the swap/);
    assert.deepEqual(t.pieces(), before);
    assert.deepEqual(t.state.log, []);
});

test('swap back leaves a new edit in the spot untouched if it arrives during preparation', async () => {
    for (const kind of ['picture', 'sound']) {
        const t = scene();
        await t.swap({ part: { start: 0, end: 1 } });
        const insert = t.clip('C:/Lib/insert.mp4', { frames: 600 });
        const current = t.state.tracks.video[0].find(i => i.d.start === 120);
        const copy = current.CopyAttributes;
        const before = t.ids();
        let inserted;
        current.CopyAttributes = (...args) => {
            const placed = t.place(insert, { start: 190, end: 210, only: kind });
            inserted = placed.video || placed.audio;
            return copy(...args);
        };
        t.state.log.length = 0;

        await assert.rejects(t.bridge.swapBack(), /timeline changed since the swap/, kind);
        assert(inserted);
        assert.deepEqual(t.ids().sort(), [...before, inserted.uid].sort(), kind);
        assert(!ops(t).includes('SetPosition'), kind);
    }
});

test('swap back is refused when the timeline changed, and fails without touching the new clip', async () => {
    const gap = scene();
    await gap.swap({ part: { start: 1, end: 1.5 } });
    gap.place(gap.clip('C:/Lib/x.mp4', { frames: 600 }), { start: 180, end: 200 });
    gap.state.log.length = 0;
    await assert.rejects(gap.bridge.swapBack(), /timeline changed since the swap/);
    assert.deepEqual(gap.state.log, []);

    const moved = scene();
    await moved.swap();
    moved.state.tracks.video[0][1].d.end = 200;
    await assert.rejects(moved.bridge.swapBack(), /timeline changed since the swap/);

    const other = scene();
    await other.swap();
    other.state.timelineId = 't2';
    await assert.rejects(other.bridge.swapBack(), /timeline changed since the swap/);

    for (const failAt of ['Append', 'Nameless', 'SetEnd', 'CopyAttributes', 'SetPosition']) {
        const t = scene({ fresh: { audio: false }, old: { speed: 50, rate: 0.5 } });
        await t.swap();
        const before = t.pieces(), ids = t.ids();
        t.state.failAt = failAt;
        await assert.rejects(t.bridge.swapBack(), /timeline changed since the swap/, failAt);
        assert.deepEqual(t.pieces(), before, failAt);
        assert.deepEqual(t.ids(), ids, failAt);
    }
});

test('Swap back keeps audio moved after the picture was restored', async () => {
    const t = scene();
    await t.swap();
    const sound = t.bridge.lastSwap.placed.find(p => p.type === 'audio').item;
    const list = t.tl.GetItemListInTrack;
    let moved = false;
    t.tl.GetItemListInTrack = async (...args) => {
        if (!moved && at(t, 'video', 1, 120)?.file === 'C:/Lib/old.mp4') {
            moved = true;
            assert(await sound.SetPosition({ trackIndex: 2, startFrame: 500 }, false));
        }
        return list(...args);
    };
    const result = await t.bridge.swapBack();
    assert(moved);
    assert.equal(at(t, 'audio', 2, 500)?.file, 'C:/Lib/new.mp4');
    assert.ok(result.notes.length);
});

test('timelineSelection says what is selected', async () => {
    const read = async (select, tweak) => {
        const t = scene();
        const title = t.place(t.clip('', { frames: 600 }), { track: 2, start: 0, end: 60, only: 'picture' }).video;
        title.d.type_ = 'generator';
        const compound = t.place(t.clip('', { frames: 600 }), { track: 2, start: 60, end: 120, only: 'picture' }).video;
        t.state.selected = select({ ...t, title, compound });
        tweak?.(t);
        return t.bridge.timelineSelection();
    };
    const one = await read(t => [t.target.video, t.target.audio]);
    assert.deepEqual([one.state, one.name, one.seconds, one.picture, one.sound, one.fusion, one.projectId, one.timelineId], ['one', 'old.mp4', 2, true, true, false, 'p1', 't1']);
    assert.equal(one.id.startsWith('item'), true);
    const sound = await read(t => [t.target.audio]);
    assert.deepEqual([sound.state, sound.picture, sound.sound], ['one', false, true]);
    assert.deepEqual(await read(() => []), { state: 'none' });
    assert.deepEqual(await read(t => [t.target.video, t.title]), { state: 'several' });
    assert.deepEqual(await read(t => Array(21).fill(t.target.video)), { state: 'several' });
    assert.match((await read(t => [t.title])).why, /Only video, picture and sound/);
    assert.match((await read(t => [t.compound])).why, /Only video, picture and sound/);
    assert.match((await read(t => [t.target.video], t => { t.state.page = 'color'; })).why, /Edit or Cut page/);
    assert.match((await read(t => [t.target.video], t => { t.state.version = [20, 3, 0]; })).why, /21\.1\.2/);
    assert.deepEqual(await read(t => [t.target.video], t => { t.target.video.GetStart = async () => { throw new Error('gone'); }; }), { state: 'none' });
});

// The real IPC handler with in-memory downloads and usage.
function swapHandler(bridge, { partOnly = false } = {}) {
    const src = require('node:fs').readFileSync(require.resolve('../plugin/main.js'), 'utf8');
    const usage = [], files = [], handlers = {};
    require('node:vm').runInNewContext(src.slice(src.indexOf('const resolveKind ='), src.indexOf("ipcMain.handle('stock:showInFolder'")), {
        bridge, ipcMain: { handle(name, fn) { handlers[name] = fn; } }, wrap: fn => fn,
        settings: { all: () => ({}), get: k => ({ partOnlyDownload: partOnly })[k] },
        fullAsset: async key => ({ key, kind: 'video', source: 'link', ytdlp: true }),
        library: { findExisting: () => null }, ytdlpVariant: () => ({ opts: { mode: 'av' } }),
        ensure: async (key, opts) => {
            files.push(opts);
            return { path: 'C:/Lib/new.mp4', asset: { key, kind: 'video' }, quality: 'HD' };
        },
        chooseProfile: () => null, saveGroup: () => 'video', DEFAULT_BINS: { video: 'Videos' },
        markUsedSafely: (key, project) => usage.push([key, { ...project }]),
    });
    return { handlers, usage, files };
}

test('the swap handler starts a downloaded section at its front, records the use and reports a changed timeline', async () => {
    let t = scene();
    let h = swapHandler(t.bridge, { partOnly: true });
    const part = { start: 1, end: 2 };
    const r = await h.handlers['stock:swapClip']('clip', { id: t.target.video.uid, what: 'both', part, destination: STATUS });
    assert.deepEqual(h.files.map(f => f.section), [part]);
    assert.deepEqual([r.from, r.quality], [0, 'HD']);
    assert.deepEqual(h.usage, [['clip', { id: 'p1', name: 'My Project' }]]);

    t = scene();
    h = swapHandler(t.bridge);
    t.state.timelineId = 't2';
    await assert.rejects(h.handlers['stock:swapClip']('clip', { id: t.target.video.uid, what: 'both', destination: STATUS }), /timeline changed\. Nothing was swapped/);
    assert.deepEqual([t.state.log, h.usage], [[], []]);
});
