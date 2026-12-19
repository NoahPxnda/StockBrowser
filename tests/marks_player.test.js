const test = require('node:test');
const assert = require('node:assert');
const Marks = require('../plugin/js/marks');
const { ResolveBridge } = require('../plugin/core/resolve');
const { fakeResolve } = require('./fake_resolve');

test('in / out: on frames, the other mark dropped when crossed, whole clip = no part', () => {
    const fps = 23.976;
    let m = Marks.setIn(null, 4.1712, { dur: 20, fps });
    assert.equal(Math.round(m.in * fps), 100, 'in sits on frame 100');
    m = Marks.setOut(m, 8.5, { dur: 20, fps });
    assert.deepEqual(Marks.toPart(m, 20), { start: m.in, end: m.out });
    assert.equal(Marks.setIn(m, 9, { dur: 20, fps }).out, null, 'an in after the out drops the out');
    assert.equal(Marks.setOut(m, 2, { dur: 20 }).in, null, 'an out before the in drops the in');
    assert.equal(Marks.setOut(null, 99, { dur: 20 }).out, 20, 'clamped to the clip');
    assert.deepEqual(Marks.toPart({ in: 5, out: null }, 20), { start: 5, end: 20 });
    assert.equal(Marks.toPart({ in: 5, out: null }, 0), null, 'in only, length unknown');
    assert.equal(Marks.toPart({ in: 0, out: 20 }, 20), undefined);
    assert.equal(Marks.toPart(null, 20), undefined);
});

test('clearOne removes just that point', () => {
    assert.deepEqual(Marks.clearOne({ in: 2, out: 5 }, 'in'), { in: null, out: 5 });
    assert.deepEqual(Marks.clearOne({ in: 2, out: 5 }, 'out'), { in: 2, out: null });
    assert.equal(Marks.isSet(Marks.clearOne({ in: 2, out: null }, 'in')), false, 'only mark: nothing left');
    assert.deepEqual(Marks.clearOne({ in: 2, out: null }, 'out'), { in: 2, out: null }, 'missing mark ignored');
    assert.equal(Marks.isSet(Marks.clearOne(null, 'in')), false);
});

test('waveLeft counts the inset of the box around a card waveform', () => {
    const media = {}, face = { offsetLeft: 14 };
    assert.equal(Marks.waveLeft({ offsetParent: face, offsetLeft: 10 }, { parentElement: media }), 24);
    assert.equal(Marks.waveLeft({ offsetParent: media, offsetLeft: 10 }, { parentElement: media }), 10, 'waveform directly in the same box');
});

test('J K L shuttle, frame rate guess and timecode', () => {
    assert.deepEqual([0, 1, 2, 4, 8].map(r => Marks.shuttle(r, 'l')), [1, 2, 4, 8, 8]);
    assert.deepEqual([0, 2, -1, -4].map(r => Marks.shuttle(r, 'j')), [-1, -1, -2, -8]);
    assert.equal(Marks.shuttle(4, 'K'), 0);
    assert.equal(Marks.guessFps([1 / 25, 2 / 25, 1 / 25, 1 / 25]), 25);
    assert.equal(Marks.guessFps(Array(6).fill(1001 / 30000)), 29.97);
    assert.equal(Marks.guessFps([0.5, 0.5, 0.5]), 0);
    assert.equal(Marks.timecode(12 + 4 / 25, 25), '00:00:12:04');
    assert.equal(Marks.timecode(3725.4), '1:02:05.40');
    assert.equal(Marks.timecode(72.4), '1:12.40');
});

test('marked part: frame-accurate on the timeline, In / Out on "Media Pool only"', async () => {
    const f = fakeResolve({ clipFps: '25' });
    const b = new ResolveBridge(f.wi, 'id');
    const m = Marks.setOut(Marks.setIn(null, 2.04, { dur: 10, fps: 25 }), 6, { dur: 10, fps: 25 });
    await b.addToTimeline('C:/Lib/v.mp4', 'video', 10, { part: Marks.toPart(m, 10), movePlayhead: false });
    const info = f.log.find(l => l[0] === 'Append')[1];
    assert.deepEqual([info.startFrame, info.endFrame], [51, 150], 'in frame 51 up to, not including, out frame 150');
    const r = await b.importOnly('C:/Lib/w.mp4', 'video', { part: { start: 1, end: 3 } });
    assert.ok(r.marked);
    assert.deepEqual(f.log.find(l => l[0] === 'MarkInOut').slice(2), [25, 74]);
    await b.importOnly('C:/Lib/x.mp4', 'video', {});
    assert.equal(f.log.filter(l => l[0] === 'MarkInOut').length, 1, 'no marks: nothing set');
});

test('player facts: rows for the facts, chips for tags and status (source check, app.js is not importable)', () => {
    const fs = require('node:fs');
    const src = ['app', 'player'].map(f => fs.readFileSync(require.resolve('../plugin/js/' + f + '.js'), 'utf8')).join(' ');
    const html = fs.readFileSync(require.resolve('../plugin/index.html'), 'utf8');
    assert.match(html, /id="pTags"/);
    for (const t of ["['Size',", "['License',", "['Credit',", "['Show',", "['About',", "['Saved to',", "'In library'", "'In this project'", 'Not downloaded'])
        assert.ok(src.includes(t), `paintPlayer still has ${t}`);
    for (const dropped of ["['Type',", "['Shape',"])
        assert.ok(!src.includes(dropped), `${dropped} is not a fact row any more`);
    // Length came back for sounds only (audio full view, SPEC Player).
    assert.match(src, /item\.kind === 'audio' && item\.duration \? \['Length',/);
});

test('chunk 93: no mark note, player volume slider, right-drag blocks the context menu', () => {
    const fs = require('node:fs');
    const app = ['app', 'player'].map(f => fs.readFileSync(require.resolve('../plugin/js/' + f + '.js'), 'utf8')).join(' ');
    const html = fs.readFileSync(require.resolve('../plugin/index.html'), 'utf8');
    assert.ok(!/pMarkNote|paintMarkNote/.test(app + html), 'the long mark note is gone');
    assert.match(app, /id: 'pVolume'/);
    assert.match(app, /querySelectorAll\('\.pvol input'\)/, 'applyVolume keeps the player slider in sync');
    assert.match(app, /performance\.now\(\) < ui\.markMenuBlockUntil \|\| cardRangeDrag \|\| player\.rangeDragging\(\)/);
});
