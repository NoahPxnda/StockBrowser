// Dragging a marked clip: Resolve gets the marks first, then the original file is dragged.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
const between = (from, to) => {
    const a = src.indexOf(from), b = src.indexOf(to, a);
    if (a < 0 || b < 0) throw new Error(`app.js marker not found: ${a < 0 ? from : to}`);
    return src.slice(a, b);
};
const code = between('let drag = null;', '// With hover previews off (everywhere');

function panel({ part, kind = 'audio', fail, cancelled } = {}) {
    const on = {}, log = [];
    let finish;
    const ctx = {
        document: { addEventListener: (t, fn) => { (on[t] ||= []).push(fn); }, elementFromPoint: () => null },
        editMode: false, DRAG_PX: 5, DOWNLOAD_DRAG_PX: 40, state: { busy: new Set() },
        stopHover: () => {}, hasSound: () => true, withPart: () => (part ? { part } : {}),
        toast: m => log.push(['toast', m]), playerOpts: () => undefined, doAction: () => {}, setTimeout: () => {},
        api: {
            startDrag: (key, o) => { log.push(['startDrag', o.part, o.media]); return {}; },
            prepareDrag: (key, p) => { log.push(['mark', p]); return new Promise((ok, no) => { finish = () => (fail ? no(new Error(fail)) : ok({ cancelled })); }); },
        },
    };
    vm.runInNewContext(code + '\nthis.armDrag = armDrag;', ctx);
    const send = (type, e) => (on[type] || []).forEach(fn => fn(e));
    const start = (mods = {}) => {
        ctx.armDrag({ button: 0, clientX: 0, clientY: 0, target: { closest: () => null } }, { contains: () => true }, () => ({ key: 'k', kind, ready: true }));
        send('pointermove', { buttons: 1, clientX: 20, clientY: 0, ...mods });
    };
    const done = async () => { finish(); await new Promise(r => setImmediate(r)); };
    return { log, start, send, done };
}
const part = { start: 5, end: 10 };

test('marked: In/Out is set first, the drag starts while the button is still held', async () => {
    const p = panel({ part });
    p.start();
    assert.deepEqual(p.log, [['mark', part]]);
    await p.done();
    assert.deepEqual(p.log[1], ['startDrag', part, 'audio']);
});

test('marked, released before Resolve answered: no drag, says drag again', async () => {
    const p = panel({ part });
    p.start();
    p.send('pointerup', {});
    await p.done();
    assert.equal(p.log.length, 2);
    assert.match(p.log[1][1], /drag it again/i);
});

test('marked and Resolve cannot take the marks: no full-length drag, says why', async () => {
    const p = panel({ part, fail: 'No project is open in Resolve.' });
    p.start();
    await p.done();
    assert.ok(!p.log.some(l => l[0] === 'startDrag'));
    assert.match(p.log[1][1], /No project is open/);
});

test('declining to replace saved Marks prevents a native drag', async () => {
    const p = panel({ part, cancelled: true });
    p.start();
    await p.done();
    assert.ok(!p.log.some(l => l[0] === 'startDrag'));
});

test('unmarked drags at once', () => {
    const p = panel({ kind: 'video' });
    p.start();
    assert.deepEqual(p.log, [['startDrag', undefined, 'av']]);
});

test('Shift / Alt drag would need a new file: nothing dragged, points to Add to timeline', () => {
    const p = panel({ kind: 'video' });
    p.start({ shiftKey: true });
    assert.equal(p.log.length, 1);
    assert.match(p.log[0][1], /Add to timeline/);
});
