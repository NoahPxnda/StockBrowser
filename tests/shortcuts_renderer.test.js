const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Shortcuts = require('../plugin/core/shortcuts');
function fixture({ fail = false } = {}) {
    const listeners = new Map(), nodes = new Map(), saved = [], errors = [];
    const node = id => { if (!nodes.has(id)) nodes.set(id, { value: '', dataset: {}, addEventListener(type, fn) { listeners.set(id + ':' + type, fn); }, querySelector() { return null; }, contains: () => false, focus() {}, innerHTML: '' }); return nodes.get(id); };
    const state = { settings: { shortcuts: {}, hoverKey: 'p' } };
    const context = { Shortcuts, state, $: node, document: node('document'), window: node('window'), toast: message => errors.push(message), flashSaved() {}, syncControls() {},
        saveSettings: async patch => { if (fail) throw Error('Save rejected'); saved.push(patch); return { ...state.settings, ...patch }; },
    };
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/settings.js'), 'utf8');
    vm.runInNewContext(source.slice(source.indexOf('    // Settings → General → Keyboard shortcuts:'), source.indexOf("    $('#hoverKey').addEventListener")) + '\nthis.paint = paintShortcuts;', context);
    const button = { dataset: { sc: 'palette' }, textContent: '', focus() {}, closest(selector) { return selector === '[data-sc]' ? this : null; } };
    const event = (key, extra = {}) => ({ key, target: button, preventDefault() {}, stopPropagation() {}, stopImmediatePropagation() {}, ...extra });
    const fire = async (id, type, event) => { const fn = listeners.get(id + ':' + type); if (fn) await fn(event); };
    return { saved, errors, state, nodes, paint: context.paint, button, event, fire,
        start: () => fire('#shortcutList', 'click', { target: button }),
        down: e => fire('document', 'keydown', e).then(() => fire('#shortcutList', 'keydown', e)),
        up: e => fire('document', 'keyup', e).then(() => fire('#shortcutList', 'keyup', e)),
    };
}
for (const order of [['Control', 'Shift', 'K'], ['K', 'Shift', 'Control']]) test('capture saves once after last release: ' + order.join(', '), async () => {
    const f = fixture(); await f.start();
    await f.down(f.event('Control', { ctrlKey: true }));
    await f.down(f.event('Shift', { ctrlKey: true, shiftKey: true }));
    await f.down(f.event('K', { ctrlKey: true, shiftKey: true }));
    assert.equal(f.saved.length, 0);
    for (const key of order.slice(0, 2)) { await f.up(f.event(key)); assert.equal(f.saved.length, 0); }
    await f.up(f.event(order[2])); await Promise.resolve();
    assert.equal(f.saved.length, 1); assert.equal(f.saved[0].shortcuts.palette, 'Ctrl+Shift+K');
});

for (const mode of ['modifier', 'repeat', 'ambiguous', 'Escape', 'Tab', 'blur', 'focusout', 'close', 'navigation']) test('capture cancels without saving: ' + mode, async () => {
    const f = fixture(); await f.start();
    if (mode === 'modifier') { await f.down(f.event('Control', { ctrlKey: true })); await f.up(f.event('Control')); }
    else if (mode === 'repeat') { await f.down(f.event('m', { repeat: true })); await f.up(f.event('m')); }
    else {
        await f.down(f.event('m'));
        if (mode === 'ambiguous') await f.down(f.event('n'));
        else if (mode === 'Escape' || mode === 'Tab') await f.down(f.event(mode));
        else if (mode === 'blur') await f.fire('window', 'blur', {});
        else if (mode === 'focusout') await f.fire('#shortcutList', 'focusout', {});
        else if (mode === 'close') await f.fire('#settings', 'close', {});
        else await f.fire('#settings', 'click', { target: { closest: () => null } });
        await f.up(f.event('m')); await f.up(f.event('n'));
    }
    assert.equal(f.saved.length, 0);
});

test('conflicts and rejected saves keep previous binding; capture retry works', async () => {
    const f = fixture(); await f.start(); await f.down(f.event('p')); await f.up(f.event('p'));
    assert.equal(f.saved.length, 0); assert.match(f.errors[0], /hover/i);
    await f.start(); await f.down(f.event('n')); await f.up(f.event('n'));
    assert.equal(f.saved.length, 1); assert.equal(f.state.settings.shortcuts.palette, 'N');
    const rejected = fixture({ fail: true }); await rejected.start(); await rejected.down(rejected.event('n')); await rejected.up(rejected.event('n'));
    assert.equal(rejected.state.settings.shortcuts.palette, undefined); assert.match(rejected.errors[0], /Save rejected/);
});

test('shortcut filtering uses task groups and effective keys; reset leaves hoverKey unchanged', async () => {
    const f = fixture(); f.nodes.get('#shortcutSearch').value = 'marks'; f.paint();
    assert.match(f.nodes.get('#shortcutList').innerHTML, /Marks and trimming/);
    assert.ok(!f.nodes.get('#shortcutList').innerHTML.includes('Open the action palette'));
    assert.ok(!/set-row|set-text|set-ctl/.test(f.nodes.get('#shortcutList').innerHTML));
    await f.fire('#shortcutsReset', 'click', {});
    assert.equal(f.state.settings.hoverKey, 'p'); assert.deepEqual(Object.keys(f.state.settings.shortcuts), []);
});

function playerFixture(shortcuts = {}) {
    const calls = [], handlers = [], nodes = { '#player': { hidden: false }, '#q': { focus: () => calls.push(['search']) } };
    const item = { key: 'clip' };
    const context = { Shortcuts, state: { settings: { shortcuts } }, $: id => nodes[id] || {},
        document: { addEventListener: (_type, fn) => handlers.push(fn), querySelector: selector => selector === 'dialog[open]' && nodes.modal || null },
        current: () => item, playerMedia: { duration: 10, currentTime: 3 }, hover: {}, itemByKey: () => item,
        canMark: () => true, setMark: (...args) => calls.push(['clear', ...args]), markAt: (_item, mark) => calls.push(['mark', mark]),
        stepPlayer: direction => calls.push(['clip', direction]), stepFrame: direction => calls.push(['frame', direction]),
        closePlayer: () => calls.push(['close']), togglePlay: () => calls.push(['play']), toast() {},
        Number, Marks: { shuttle: () => 1 }, playRate: () => 1, setShuttle: rate => calls.push(['shuttle', rate]), seekTo: time => calls.push(['seek', time]), mediaDur: () => 10,
    };
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/player.js'), 'utf8');
    const markStart = source.indexOf('    // Mark bindings work');
    const markEnd = source.indexOf('\n    });', markStart) + '\n    });'.length;
    const playerStart = source.indexOf('    const PLAYER_ACTS');
    const playerEnd = source.indexOf('\n    return { openPlayer', playerStart);
    vm.runInNewContext(source.slice(markStart, markEnd) + source.slice(playerStart, playerEnd), context);
    const key = (key, extra = {}) => {
        const event = { key, target: { tagName: 'DIV' }, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
        for (const handler of handlers) handler(event);
    };
    return { key, calls, nodes, context };
}

test('Player keeps Search behind the overlay inactive until Escape', () => {
    const f = playerFixture();
    for (const key of ['/', 'B', 'l', 'u', 'e', 'Escape']) f.key(key);
    assert.deepEqual(f.calls, [['shuttle', 1], ['close']]);
});

test('Escape dismisses the Player from its volume and format controls', () => {
    for (const target of [{ tagName: 'INPUT', type: 'range' }, { tagName: 'SELECT' }]) {
        const f = playerFixture();
        f.key('Escape', { target });
        assert.deepEqual(f.calls, [['close']]);
    }
});

test('Player close unloads playback and returns focus to the visible result', () => {
    for (const list of [true, false]) {
        const calls = [];
        const result = name => ({
            classList: { add(value) { calls.push(value); } }, addEventListener() {}, focus() { calls.push(name); },
            matches: selector => selector === ':focus-visible',
            getClientRects: () => (name === 'row') === list ? [{}] : [],
        });
        const row = result('row'), card = result('card');
        const document = {
            addEventListener() {},
            querySelector(selector) {
                if (!selector.includes('[data-key="clip"]')) return null;
                return selector.includes('.fr.file') ? row : card;
            },
        };
        const context = { window: {}, document, performance, cancelAnimationFrame() {}, CSS: { escape: String } };
        vm.runInNewContext(fs.readFileSync(require.resolve('../plugin/js/player.js'), 'utf8'), context);
        const overlay = { hidden: false, addEventListener() {} };
        const player = context.window.StockPlayer({
            $: id => id === '#player' ? overlay : { addEventListener() {}, replaceChildren() {} },
            state: { site: 'disk', items: [{ key: 'clip' }], playerIndex: 0 },
            ui: {}, stopHover() {}, previewEls: ['video'], unloadMedia: el => calls.push(el),
        });
        player.closePlayer();
        assert.equal(overlay.hidden, true);
        assert.deepEqual(calls, ['video', list ? 'row' : 'card']);
    }
});

test('only a successful Add from the same Player session closes the preview', async () => {
    const source = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const action = source.slice(source.indexOf('    async function doAction('), source.indexOf('    // Stops a running download'));
    for (const outcome of ['success', 'cancel', 'failure', 'reopened', 'outside']) {
        const item = { key: 'clip', kind: 'video' };
        let closed = 0;
        const ctx = {
            ui: { playerSession: outcome === 'outside' ? null : {} },
            state: { busy: new Map() }, editMode: false, itemByKey: () => item,
            currentPlayerItem: () => item, withPart: () => ({}), repaint() {}, toast() {}, silentNote: () => '',
            closePlayer() { closed++; }, isCancel: () => false, errorToast(e) { if (e.message !== 'offline') throw e; },
            async addClip() {
                if (outcome === 'failure') throw Error('offline');
                if (outcome === 'reopened') ctx.ui.playerSession = {};
                return outcome === 'cancel' ? null : { track: 1 };
            },
        };
        vm.runInNewContext(action, ctx);
        await ctx.doAction('add', item.key);
        assert.equal(closed, Number(outcome === 'success'), outcome);
    }
});

test('real player dispatch ignores rebound Search and rebinds marks, clips and frames once', () => {
    const f = playerFixture({ 'search.focus': 'Ctrl+F', 'mark.in': 'Alt+M', 'player.next': 'Alt+N', 'player.frameBack': 'Alt+B' });
    for (const key of ['/', 'i', 'ArrowRight']) f.key(key);
    f.key('ArrowLeft', { shiftKey: true }); assert.deepEqual(f.calls, []);
    f.key('f', { ctrlKey: true }); f.key('m', { altKey: true }); f.key('n', { altKey: true }); f.key('b', { altKey: true });
    assert.deepEqual(f.calls, [['mark', 'in'], ['clip', 1], ['frame', -1]]);
});

test('real player guards dialogs and native input, keeps button Space and default clip aliases', () => {
    const f = playerFixture();
    for (const target of [{ tagName: 'INPUT' }, { tagName: 'DIV', isContentEditable: true }]) for (const key of ['/', 'i', 'ArrowRight', ' ', 'Escape']) f.key(key, { target });
    f.nodes.modal = {};
    for (const key of ['/', 'i', 'ArrowRight', ' ', 'Escape']) f.key(key);
    assert.deepEqual(f.calls, []); delete f.nodes.modal;
    f.key(' ', { target: { tagName: 'BUTTON', id: 'anotherButton' } }); assert.deepEqual(f.calls, []);
    for (const key of ['ArrowLeft', 'ArrowUp', 'PageUp', 'ArrowRight', 'ArrowDown', 'PageDown']) f.key(key);
    assert.deepEqual(f.calls, [['clip', -1], ['clip', -1], ['clip', -1], ['clip', 1], ['clip', 1], ['clip', 1]]);
    f.context.playerMedia = null; f.key('ArrowLeft', { shiftKey: true }); assert.deepEqual(f.calls.at(-1), ['clip', -1]);
});

test('capture also snapshots modifiers pressed after the action key', async () => {
    const f = fixture(); await f.start();
    await f.down(f.event('k', { code: 'KeyK' }));
    await f.down(f.event('Control', { code: 'ControlLeft', ctrlKey: true }));
    await f.down(f.event('Shift', { code: 'ShiftLeft', ctrlKey: true, shiftKey: true }));
    await f.up(f.event('k', { code: 'KeyK' }));
    await f.up(f.event('Control', { code: 'ControlLeft' }));
    assert.equal(f.saved.length, 0);
    await f.up(f.event('Shift', { code: 'ShiftLeft' }));
    assert.equal(f.saved.length, 1); assert.equal(f.saved[0].shortcuts.palette, 'Ctrl+Shift+K');
});
