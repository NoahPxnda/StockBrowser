const test = require('node:test');
const assert = require('node:assert/strict');
const Hints = require('../plugin/core/footerhints');

// A stand-in element: closest() answers for exactly the selectors it is given.
const el = (selectors, props = {}) => {
    const node = { dataset: {}, querySelector: () => null, closest: s => (selectors.includes(s) ? node : null), ...props };
    return node;
};
const video = { kind: 'video' };
const ctx = (over = {}) => ({
    settings: {}, connected: true, item: () => video, playerItem: () => video,
    hasSound: i => i.kind === 'video' && !i.gif, canConvert: i => !i.gif, canMark: i => !i.gif && i.kind !== 'image', ...over,
});

test('nothing under the pointer gives no hint', () => {
    assert.equal(Hints.hint(el([]), ctx()), '');
    assert.equal(Hints.hint(null, ctx()), '');
});

test('hints use the current key bindings', () => {
    const settings = { shortcuts: { 'mark.in': 'Q', palette: 'Ctrl+J' } };
    assert.match(Hints.hint(el(['.card']), ctx({ settings })), /Q \/ O mark In and Out/);
    assert.match(Hints.hint(el(['#searchForm']), ctx({ settings })), /Ctrl\+J/);
});

test('a card hint lists only what works on that card', () => {
    const image = Hints.hint(el(['.card']), ctx({ item: () => ({ kind: 'image' }) }));
    assert.doesNotMatch(image, /Hover plays|mark In/);
    const off = Hints.hint(el(['.card']), ctx({ settings: { hoverPreviews: false, hoverKey: 'g' } }));
    assert.match(off, /^G plays/);
});

test('the add button follows the item and Resolve', () => {
    assert.match(Hints.hint(el(['[data-act]', '.card'], { dataset: { act: 'add' } }), ctx()), /Shift: video only/);
    assert.doesNotMatch(Hints.hint(el(['#pAdd']), ctx({ playerItem: () => ({ kind: 'audio' }) })), /Shift/);
    assert.match(Hints.hint(el(['#pAdd']), ctx({ connected: false })), /Open this panel from Resolve/);
});

test('a right-click is only promised on groups that have a menu', () => {
    const card = el(['.card.is-playlist', '.card']);
    assert.doesNotMatch(Hints.hint(card, ctx({ item: () => ({ kind: 'video', source: 'pexels', playlist: {} }) })), /Right-click/i);
    assert.match(Hints.hint(card, ctx({ item: () => ({ kind: 'video', source: 'folders', playlist: {}, group: { id: 'g1' } }) })), /right-click: details/);
});
