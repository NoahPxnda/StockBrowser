// Swap clip in the panel: the grey reasons, the message after a swap and the selection poll, cut out of app.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8').replace(/\r\n/g, '\n');
const from = app.indexOf('    // ---------- swap clip ----------'), to = app.indexOf('    // ---------- end of swap clip ----------');

function panel({ settings = { swapClip: true }, answer = { state: 'none' } } = {}) {
    assert.ok(from >= 0 && to > from, 'swap clip block not found');
    const calls = [];
    const ctx = {
        state: { settings, inResolve: true, swap: { state: 'none' } }, document: { hidden: false, querySelectorAll: () => [] },
        $: () => ({}), itemByKey: () => null, isFolderGroup: () => false, markPart: () => undefined,
        api: { timelineSelection: async () => { calls.push('read'); return answer; } },
    };
    vm.runInNewContext(app.slice(from, to) + '\nObject.assign(this, { swapWhy, swapMessage, pollSwap });', ctx);
    return Object.assign(ctx, { calls });
}

const one = { state: 'one', id: 'i1', name: 'Ocean waves', seconds: 4, picture: true, sound: true };

test('every grey reason of the swap button', () => {
    const p = panel(), why = (swap, item = { kind: 'video' }) => { p.state.swap = swap; return p.swapWhy(item); };
    assert.equal(why(one), '');
    assert.equal(why({ state: 'none' }), 'Select a clip on the Resolve timeline first');
    assert.equal(why({ state: 'several' }), 'Select one clip to swap');
    assert.equal(why({ state: 'blocked', why: 'Open the Edit or Cut page to swap.' }), 'Open the Edit or Cut page to swap.');
    assert.equal(why({ ...one, sound: false }, { kind: 'audio' }), 'The timeline clip has no sound');
    assert.equal(why({ ...one, picture: false }, { kind: 'image' }), 'Only a sound is selected');
    assert.equal(why({ ...one, picture: false }, { kind: 'video', gif: true }), 'Only a sound is selected');
    assert.equal(why({ ...one, picture: false }), '');
});

test('the message after a swap says what was swapped, which part and what is left', () => {
    const { swapMessage } = panel();
    const r = { name: 'Ocean waves', from: 3.2, to: 7.2, empty: 0, keptSound: false, soundFailed: false, notes: [] };
    const say = (over, { what = 'both', part = false, silent = '' } = {}) => swapMessage({ title: 'Forest in mist' }, what, { ...r, ...over }, part, silent);
    assert.equal(say({}), 'Swapped “Ocean waves” for “Forest in mist”. Random part, 3.2–7.2 s of the file.');
    assert.equal(say({ from: 3, to: 7 }, { part: true }), 'Swapped “Ocean waves” for “Forest in mist”. Uses 3.0–7.0 s of the file.');
    assert.equal(say({ from: null, to: null }, { what: 'picture' }), 'Swapped the picture of “Ocean waves” for “Forest in mist”.');
    assert.match(say({}, { what: 'sound' }), /^Swapped the sound of “Ocean waves”/);
    assert.match(say({ empty: 1.5 }), / 1\.5 s of the spot is empty\.$/);
    assert.match(say({ keptSound: true }, { silent: ' This video has no sound.' }), / The old sound stayed\.$/);
    assert.match(say({ soundFailed: true, keptSound: true }), / The new sound could not be placed, so the old sound stayed\.$/);
    assert.match(say({ notes: ['A transition could not be put back.'] }, { silent: ' Note.' }), / A transition could not be put back\. Note\.$/);
});

test('the selection is read only while the switch is on', async () => {
    const off = panel({ settings: {}, answer: one });
    await off.pollSwap();
    assert.deepEqual(off.calls, []);
    const on = panel({ answer: one });
    await on.pollSwap();
    assert.deepEqual(on.calls, ['read']);
    assert.equal(on.state.swap.name, 'Ocean waves');
});
