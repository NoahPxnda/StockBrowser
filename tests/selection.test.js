// Picking cards (core/selection.js) and stacked placement for the basket.
const test = require('node:test');
const assert = require('node:assert');
const Sel = require('../plugin/core/selection');
const { ResolveBridge, timecodeToFrames } = require('../plugin/core/resolve');
const { fakeResolve } = require('./fake_resolve');

const plain = { ctrl: false, shift: false };
const ctrl = { ctrl: true, shift: false };
const shift = { ctrl: false, shift: true };

test('click, ctrl-click and shift-click inside one result list', () => {
    const vis = ['a', 'b', 'c', 'd', 'e'];
    let s = Sel.click(Sel.empty(), 'b', plain, vis);
    assert.deepEqual(s.keys, ['b']);
    s = Sel.click(s, 'd', plain, vis);
    assert.deepEqual(s.keys, ['d'], 'a plain click picks just that card');
    s = Sel.click(s, 'a', ctrl, vis);
    assert.deepEqual(s.keys, ['d', 'a']);
    s = Sel.click(s, 'd', ctrl, vis);
    assert.deepEqual(s.keys, ['a'], 'ctrl-click takes it out again');
    s = Sel.click(s, 'c', shift, vis);
    assert.deepEqual(s.keys, ['c', 'd'], 'range from the last clicked card (d), like Explorer');
    s = Sel.click(Sel.click(s, 'a', plain, vis), 'c', shift, vis);
    assert.deepEqual(s.keys, ['a', 'b', 'c']);
    s = Sel.click(s, 'e', { ctrl: true, shift: true }, vis);
    assert.deepEqual(s.keys, ['a', 'b', 'c', 'd', 'e'], 'ctrl+shift adds the range');
});

test('a click opens the player until Ctrl-click starts selection mode, Esc (empty basket) ends it', () => {
    const vis = ['a', 'b', 'c'];
    assert.equal(Sel.intent(Sel.empty(), plain), null, 'plain click: open the player');
    let s = Sel.click(Sel.empty(), 'a', Sel.intent(Sel.empty(), ctrl), vis);
    assert.deepEqual(s.keys, ['a']);
    s = Sel.click(s, 'b', Sel.intent(s, plain), vis);
    assert.deepEqual(s.keys, ['a', 'b'], 'in selection mode a plain click adds');
    s = Sel.click(s, 'a', Sel.intent(s, plain), vis);
    assert.deepEqual(s.keys, ['b'], 'clicking a picked card unpicks it');
    assert.equal(Sel.intent(Sel.empty(), plain), null, 'basket emptied (Esc): clicks open again');
});

test('the basket keeps clips from earlier searches', () => {
    const first = ['a', 'b', 'c'];
    const second = ['x', 'y', 'z', 'w'];
    let s = Sel.click(Sel.empty(), 'a', plain, first);
    s = Sel.click(s, 'c', ctrl, first);
    // New search: a plain click there doesn't drop a and c.
    s = Sel.click(s, 'x', plain, second);
    s = Sel.click(s, 'z', shift, second);
    assert.deepEqual(s.keys, ['a', 'c', 'x', 'y', 'z']);
    // A shift-click whose anchor isn't on screen acts like a plain click.
    s = Sel.click({ keys: s.keys, anchor: 'a' }, 'w', shift, second);
    assert.deepEqual(s.keys, ['a', 'c', 'w']);
    assert.deepEqual(Sel.remove(s, 'c').keys, ['a', 'w']);
});

test('pool runs at most `limit` tasks at once and all of them', async () => {
    let running = 0, peak = 0;
    const done = [];
    await Sel.pool([1, 2, 3, 4, 5, 6, 7], 3, async n => {
        running += 1; peak = Math.max(peak, running);
        await new Promise(r => setTimeout(r, 5));
        done.push(n);
        running -= 1;
    });
    assert.equal(peak, 3);
    assert.equal(done.length, 7);
});

test('stacked: every clip at the same playhead, each on its own track', async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    const at = f.tl.playhead;
    const tracks = [];
    for (const p of ['C:\\Lib\\1.mp4', 'C:\\Lib\\2.mp4', 'C:\\Lib\\3.mp4']) tracks.push((await b.addToTimeline(p, 'video', 4, { movePlayhead: false })).track);
    assert.deepEqual(tracks, [1, 2, 3]);
    const frames = f.log.filter(l => l[0] === 'Append').map(l => l[1].recordFrame);
    assert.deepEqual(new Set(frames), new Set([timecodeToFrames(at, 24)]));
    assert.equal(f.tl.playhead, at, 'playhead stays');
});

test('keyboard: Shift+arrow extends a range from the anchor, plain arrows reset the anchor, Ctrl+Space toggles', () => {
    const v = ['a', 'b', 'c', 'd'];
    const base = { keys: ['old', 'a'], anchor: 'a' };
    let s = Sel.move(base, 'a', 'c', { shift: true }, v);
    assert.deepEqual([...s.keys].sort(), ['a', 'b', 'c', 'old']);
    assert.equal(s.anchor, 'a');
    s = Sel.move(s, 'c', 'b', { shift: true }, v);
    assert.deepEqual([...s.keys].sort(), ['a', 'b', 'old'], 'range shrinks, earlier-search clips stay');
    const p = Sel.move(s, 'b', 'd', {}, v);
    assert.deepEqual(p.keys, s.keys, 'plain move keeps the basket');
    assert.equal(p.anchor, 'd');
    const t = Sel.click(Sel.click(base, 'c', { ctrl: true }, v), 'c', { ctrl: true }, v);
    assert.deepEqual(t.keys, base.keys, 'toggling twice restores');
});
