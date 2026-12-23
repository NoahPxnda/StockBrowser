const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const S = require('../plugin/core/shortcuts');
const { DEFAULTS } = require('../plugin/core/settings');

test('chord names a key press', () => {
    assert.strictEqual(S.chord({ key: 'k', ctrlKey: true }), 'Ctrl+K');
    assert.strictEqual(S.chord({ key: 'j' }), 'J');
    assert.strictEqual(S.chord({ key: ' ' }), 'Space');
    assert.strictEqual(S.chord({ key: 'Home' }), 'Home');
    assert.strictEqual(S.chord({ key: 'L', shiftKey: true, altKey: true, metaKey: true }), 'Ctrl+Alt+Shift+L');
    // zoom keys: + is Shift+=, numpad keys count too
    assert.strictEqual(S.chord({ key: '+', ctrlKey: true, shiftKey: true }), 'Ctrl+=');
    assert.strictEqual(S.chord({ key: '+', code: 'NumpadAdd', ctrlKey: true }), 'Ctrl+=');
    assert.strictEqual(S.chord({ key: '-', code: 'NumpadSubtract', ctrlKey: true }), 'Ctrl+-');
    assert.strictEqual(S.chord({ key: '0', code: 'Numpad0', ctrlKey: true }), 'Ctrl+0');
    assert.strictEqual(S.chord({ key: 'Control', ctrlKey: true }), null); // a lone modifier is not a shortcut
});

test('defaults match today\'s keys; overrides win; junk overrides are ignored', () => {
    assert.strictEqual(S.binding({}, 'palette'), 'Ctrl+K');
    assert.strictEqual(S.binding({}, 'player.play'), 'Space');
    assert.strictEqual(S.binding({ shortcuts: { palette: 'Ctrl+J' } }, 'palette'), 'Ctrl+J');
    assert.strictEqual(S.binding({ shortcuts: { palette: 42 } }, 'palette'), 'Ctrl+K');
    assert.strictEqual(S.binding({ shortcuts: { nope: 'X' } }, 'nope'), null);
});

test('actionFor finds the action a key press triggers, within a set', () => {
    const e = { key: 'l' };
    assert.strictEqual(S.actionFor(e, {}), 'player.fwd');
    assert.strictEqual(S.actionFor(e, {}, ['card.bigger']), null);
    assert.strictEqual(S.actionFor({ key: 'l' }, { shortcuts: { 'player.fwd': 'N' } }), null);
    assert.strictEqual(S.actionFor({ key: 'n' }, { shortcuts: { 'player.fwd': 'N' } }), 'player.fwd');
    assert.strictEqual(S.actionFor({ key: '=', ctrlKey: true }, {}), 'card.bigger');
});

test('conflict: another action or a fixed key already uses the chord', () => {
    assert.strictEqual(S.conflict({}, 'palette', 'Ctrl+=').label, 'Bigger results');
    assert.strictEqual(S.conflict({}, 'palette', 'Ctrl+K'), null); // own current binding is fine
    assert.match(S.conflict({}, 'player.fwd', 'I').label, /in point/i); // fixed key
    assert.strictEqual(S.conflict({}, 'player.fwd', 'N'), null);
    assert.match(S.conflict({ hoverKey: 'n' }, 'player.fwd', 'N').label, /hover/i);
});

test('setBinding / reset keep only real overrides', () => {
    let sc = S.setBinding({}, 'palette', 'Ctrl+J');
    assert.deepStrictEqual(sc, { palette: 'Ctrl+J' });
    assert.deepStrictEqual(S.setBinding(sc, 'palette', 'Ctrl+K'), {}); // back to default = no override
    assert.deepStrictEqual(S.setBinding(sc, 'player.fwd', 'N'), { palette: 'Ctrl+J', 'player.fwd': 'N' });
});

test('settings default, general page list, and wiring', () => {
    assert.deepStrictEqual(DEFAULTS.shortcuts, {});
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    assert.ok(html.includes('id="shortcutList"') && html.includes('core/shortcuts.js'));
    const app = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    assert.ok(app.includes("Shortcuts.actionFor"));
});

test('legacy aliases dispatch one configurable action and disappear after rebinding', () => {
    for (const key of ['ArrowLeft', 'ArrowUp', 'PageUp']) assert.equal(S.actionFor({ key }, {}), 'player.previous');
    for (const key of ['ArrowRight', 'ArrowDown', 'PageDown']) assert.equal(S.actionFor({ key }, {}), 'player.next');
    assert.equal(S.actionFor({ key: 'ArrowLeft', shiftKey: true }, {}), 'player.frameBack');
    assert.equal(S.actionFor({ key: '/' }, {}), 'search.focus');
    assert.equal(S.actionFor({ key: 'i' }, {}), 'mark.in');
    const settings = { shortcuts: { 'player.previous': 'Alt+B', palette: 'Ctrl+J' } };
    for (const key of ['ArrowLeft', 'ArrowUp', 'PageUp']) assert.equal(S.actionFor({ key }, settings), null);
    assert.equal(S.actionFor({ key: 'b', altKey: true }, settings), 'player.previous');
    assert.equal(S.binding(settings, 'palette'), 'Ctrl+J');
    assert.match(S.conflict({}, 'palette', 'PageUp').label, /previous/i);
    for (const key of ['Escape', 'Tab', 'Ctrl+C', 'Ctrl+V']) assert.ok(S.conflict({}, 'palette', key));
});

test('Ctrl+Shift+R restarts the panel by default and can be rebound', () => {
    assert.equal(S.actionFor({ key: 'R', ctrlKey: true, shiftKey: true }, {}), 'app.restart');
    assert.equal(S.actionFor({ key: 'r', ctrlKey: true }, {}), null);
    assert.equal(S.actionFor({ key: 'R', ctrlKey: true, shiftKey: true }, { shortcuts: { 'app.restart': 'Ctrl+Alt+R' } }), null);
});

test('chunk 209: edit keys are scoped to edit mode', () => {
    const ids = ['edit.open', 'edit.rename', 'edit.group', 'edit.merge', 'edit.remove', 'edit.contents', 'edit.ungrouped', 'edit.select', 'edit.undo'];
    for (const id of ids) assert.strictEqual(S.ACTIONS.find(a => a.id === id)?.scope, 'edit', id);
    assert.strictEqual(S.ACTIONS.find(a => a.id === 'edit.view'), undefined, 'the view switch is gone (chunk 217)');
    assert.strictEqual(S.conflict({}, 'edit.contents', 'Ctrl+K').label, 'Open the action palette');
    assert.ok(S.conflict({}, 'edit.group', 'M'), 'two edit keys cannot share a chord');
    assert.strictEqual(S.conflict({}, 'player.fwd', 'G'), null, 'a global key may reuse an edit key');
    assert.strictEqual(S.actionFor({ key: 'l' }, {}, ids), null, 'L is not an edit key any more');
    assert.strictEqual(S.actionFor({ key: 'l' }, {}), 'player.fwd', 'edit ids are skipped unless asked for');
});

test('chunk 210: details, top, hide, colour and redo keys are edit-scoped', () => {
    const ids = ['edit.details', 'edit.top', 'edit.hide', 'edit.redo', 'edit.color0', ...[1, 2, 3, 4, 5, 6].map(n => 'edit.color' + n)];
    for (const id of ids) assert.strictEqual(S.ACTIONS.find(a => a.id === id)?.scope, 'edit', id);
    assert.strictEqual(S.conflict({}, 'edit.details', 'I'), null); // mark.in is I, but only outside edit mode
    assert.strictEqual(S.conflict({}, 'edit.hide', 'H'), null);
    assert.strictEqual(S.conflict({}, 'edit.redo', 'Ctrl+Shift+Z'), null);
    assert.ok(S.conflict({}, 'edit.redo', 'Ctrl+Z'), 'redo cannot take the undo key');
    assert.strictEqual(S.actionFor({ key: '3' }, {}, ids), 'edit.color3');
    assert.strictEqual(S.actionFor({ key: 'z', ctrlKey: true, shiftKey: true }, {}, ids), 'edit.redo');
});

test('chunk 211: D adds a divider in edit mode only', () => {
    assert.strictEqual(S.binding({}, 'edit.divider'), 'D');
    assert.strictEqual(S.actionFor({ key: 'd' }, {}, ['edit.divider']), 'edit.divider');
    assert.strictEqual(S.conflict({}, 'edit.divider', 'D'), null);
});

test('chunk 220: M mutes the player and clashes with nothing', () => {
    assert.strictEqual(S.binding({}, 'player.mute'), 'M');
    assert.strictEqual(S.conflict({}, 'player.mute', 'M'), null);
    assert.strictEqual(S.actionFor({ key: 'm' }, {}), 'player.mute');
});

test('Side mouse buttons add video only (forward) or audio only (back)', () => {
    const src = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    assert.ok(src.includes("e.button === 4 ? { shiftKey: true } : { altKey: true }"));
});

test('R adds the card under the pointer to the timeline, and can be rebound', () => {
    assert.equal(S.actionFor({ key: 'r' }, {}), 'card.add');
    assert.equal(S.actionFor({ key: 'a' }, {}), null);
    assert.equal(S.actionFor({ key: 'r', ctrlKey: true }, {}), null); // Ctrl+A stays native select-all
    assert.equal(S.actionFor({ key: 'q' }, { shortcuts: { 'card.add': 'Q' } }), 'card.add');
    assert.ok(fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8').includes("['card.add']"));
});

test('Ctrl+number picks a Scope and Alt+number a Media type, free of clashes and rebindable', () => {
    const scopes = ['online', 'folders', 'disk', 'collections'].map(s => 'scope.' + s);
    scopes.forEach((id, i) => assert.equal(S.actionFor({ key: String(i + 1), ctrlKey: true }, {}), id));
    for (let n = 1; n <= 7; n++) {
        assert.equal(S.actionFor({ key: String(n), altKey: true }, {}), 'kind.' + n);
        assert.equal(S.actionFor({ key: String(n) }, {}), null); // plain numbers stay the colour tags of edit mode
    }
    for (const id of [...scopes, 'kind.1', 'kind.7']) assert.equal(S.conflict({}, id, S.binding({}, id)), null);
    assert.equal(S.actionFor({ key: '1', altKey: true }, { shortcuts: { 'kind.1': 'Alt+V' } }), null);
});
