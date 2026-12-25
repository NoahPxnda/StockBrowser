// A plain result card builds its hover buttons, cancel button and mark band only when it needs them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '../plugin/js', file), 'utf8').replace(/\r\n/g, '\n');
const app = read('app.js'), playerJs = read('player.js');
const between = (source, from, to) => {
    const a = source.indexOf(from), b = source.indexOf(to, a);
    if (a < 0 || b < 0) throw new Error(`marker not found: ${a < 0 ? from : to}`);
    return source.slice(a, b);
};

class El {
    constructor(tag, attrs = {}, kids = []) {
        this.tagName = tag; this.attrs = { ...attrs }; this.children = []; this.parent = null; this.dataset = {}; this.on = {};
        this.style = { setProperty() {} }; this.hidden = !!attrs.hidden; this.names = new Set(String(attrs.class || '').split(' ').filter(Boolean));
        const names = this.names;
        this.classList = { add: c => names.add(c), remove: c => names.delete(c), contains: c => names.has(c), toggle: (c, on = !names.has(c)) => { on ? names.add(c) : names.delete(c); return on; } };
        for (const [k, v] of Object.entries(attrs)) { if (k.startsWith('data-')) this.dataset[k.slice(5)] = v; }
        this.append(...kids.flat());
    }
    get firstChild() { return this.children[0] || null; }
    append(...kids) { for (const k of kids) if (k != null) { if (k instanceof El) { k.remove(); k.parent = this; } this.children.push(k); } }
    prepend(...kids) { const old = this.children; this.children = []; this.append(...kids); this.children.push(...old); }
    replaceChildren(...kids) { this.children = []; this.append(...kids); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null; }
    after(k) { k.parent = this.parent; this.parent.children.splice(this.parent.children.indexOf(this) + 1, 0, k); }
    setAttribute(k, v) { this.attrs[k] = v; }
    addEventListener(type, fn) { (this.on[type] ||= []).push(fn); }
    fire(type) { for (const fn of this.on[type] || []) fn({ type, target: this }); }
    closest(sel) { for (let e = this; e; e = e.parent) if (e.matches(sel)) return e; return null; }
    matches(sel) {
        const attr = /^\[data-act="?([\w-]+)"?\]$/.exec(sel);
        if (attr) return this.dataset.act === attr[1];
        const [tag, ...names] = sel.split('.');
        return (!tag || tag === this.tagName) && names.length > 0 && names.every(n => this.names.has(n));
    }
    all(sel, out = []) { for (const c of this.children) if (c instanceof El) { if (c.matches(sel)) out.push(c); c.all(sel, out); } return out; }
    querySelector(sel) { return this.all(sel)[0] || null; }
    count() { return this.children.reduce((n, c) => n + (c instanceof El ? c.count() : 0), 1); }
}

function panel({ connected = true } = {}) {
    const noop = () => {}, h = (tag, attrs, ...kids) => new El(tag, attrs, kids), docEvents = {};
    const cards = new Map();
    const ctx = {
        h, icon: name => new El('svg', { class: 'ico', name }), window: { StockAppearance: { groupType: () => null } }, performance: { now: () => 0 }, requestAnimationFrame: fn => fn(),
        document: { addEventListener: (type, fn) => { (docEvents[type] ||= []).push(fn); }, querySelectorAll: () => cards.values(), createElement: tag => new El(tag) },
        state: { site: 'all', kind: 'video', settings: {}, items: [], busy: new Map(), resolve: { connected } }, ui: { hoverQuietUntil: 0 }, editMode: false,
        groupSel: new Set(), basket: { items: new Map(), sel: { keys: [] } }, marks: new Map(), listView: null, inlineCache: new Map(), inlineOpen: new Set(), SITE_LABEL: {}, ORIGIN_LABEL: {},
        isFolderGroup: i => !!i.playlist?.folder, galleriesOn: () => false, cardTitle: i => i.title, countText: () => '', groupName: () => 'Album', groupWord: () => 'album', listUnit: () => 'video', cardShape: () => '',
        previewsOff: () => false, hasSound: () => true, canMark: i => (i.kind === 'video' || i.kind === 'audio') && !i.playlist, editEligible: () => false, canConvert: () => false, tagRow: () => null,
        fmtDuration: String, qualityText: String, isStarred: () => false, aheadImg: a => new El('img', a), fileUrl: String, startHover: noop, stopHover: noop,
        thumbObserver: { observe: noop }, waveObserver: { observe: noop }, itemByKey: k => ctx.items.get(k), items: new Map(), paintBasket: noop, paintEditBar: noop, LV: {}, hovered: null, enteredQuiet: null, dragged: null,
    };
    vm.runInNewContext(between(app, '    function groupPresentationFor(', '    const openCardPlayer = ') + between(app, '    const isMusicAlbum = ', '    function openRandomAlbumSongs(')
        + between(app, '    function starButton(', '    // A name box for a new') + between(app, '    function setBasket(', '    function pick(')
        + '\nObject.assign(this, { cardFor, paintFlags, setBasket, cardPart: typeof cardPart === "function" ? cardPart : null });', ctx);
    const player = { document: ctx.document, marks: ctx.marks, cardPart: ctx.cardPart, setMark: noop, Marks: { isSet: m => !!m && (m.in != null || m.out != null), waveLeft: () => 0 } };
    vm.runInNewContext(between(playerJs, '    function paintCardMark(', "    // The band's X shows") + '\nthis.paintCardMark = paintCardMark;', player);
    ctx.paintCardMark = player.paintCardMark;
    return Object.assign(ctx, {
        card(item, opts) { const it = { key: 'k', title: 'Clip', kind: 'video', source: 'pexels', thumb: 't.jpg', duration: 10, ...item }; ctx.items.set(it.key, it); const c = ctx.cardFor(it, opts); cards.set(it.key, c); return c; },
        focus(el) { for (const fn of docEvents.focusin || []) fn({ target: el }); },
        order: c => c.querySelector('.media').children.map(e => [...e.names][0] || e.tagName),
    });
}
const PARTS = ['.hovacts', '.cancel-dl', '.mark-band', '.actions', '.star-btn'];

test('an untouched plain card holds none of the hidden parts, but keeps its Pick button for Tab and screen readers', () => {
    const c = panel().card({});
    for (const p of PARTS) assert.equal(c.querySelector(p), null, p);
    assert.equal(c.querySelector('.pick').attrs['aria-label'], 'Pick');
    assert.ok(c.count() <= 14, `${c.count()} elements`);
});

test('pointing at a card, or focusing anything in it, gives it working hover buttons once', () => {
    for (const enter of [(p, c) => c.fire('mouseenter'), (p, c) => p.focus(c), (p, c) => p.focus(c.querySelector('.pick'))]) {
        const p = panel(), c = p.card({});
        enter(p, c); enter(p, c);
        assert.equal(c.all('.hovacts').length, 1);
        assert.deepEqual(c.all('.hov-act').map(b => [b.dataset.act, b.attrs['aria-label']]), [['add', 'Add to timeline'], ['import', 'Media Pool only']]);
        assert.equal(c.querySelector('[data-act=add]').disabled, false);
    }
});

test('with the Swap clip switch off a card holds only what it held before', () => {
    const p = panel(), c = p.card({});
    p.state.swap = { state: 'none' };
    c.fire('mouseenter');
    p.paintFlags(c, p.items.get('k'));
    assert.equal(c.querySelector('[data-act=swap]'), null);
    assert.deepEqual(c.querySelector('.hovacts').children.map(b => b.dataset.act), ['add', 'import']);
    assert.ok(!c.querySelector('.badge.dur').names.has('short'));
});

test('hover buttons built while Resolve is away start disabled, and follow the connection afterwards', () => {
    const p = panel({ connected: false }), c = p.card({});
    c.fire('mouseenter');
    const add = c.querySelector('[data-act=add]');
    assert.equal(add.disabled, true);
    assert.match(add.title, /Open this panel from Resolve/);
    p.state.resolve.connected = true;
    p.paintFlags(c, p.items.get('k'));
    assert.equal(add.disabled, false);
});

test('a download on an untouched card brings the cancel button and progress', () => {
    const p = panel(), c = p.card({});
    p.state.busy.set('k', 0.4);
    p.paintFlags(c, p.items.get('k'));
    assert.ok(c.names.has('busy'));
    assert.equal(c.querySelector('.cancel-dl').dataset.act, 'cancel');
    assert.equal(c.querySelector('.cancel-dl').attrs['aria-label'], 'Cancel download');
    assert.equal(c.querySelector('.progress').firstChild.style.width, '40%');
    p.paintFlags(c, p.items.get('k'));
    assert.equal(c.all('.cancel-dl').length, 1);
    p.state.busy.delete('k');
    p.paintFlags(c, p.items.get('k'));
    assert.ok(!c.names.has('busy'));
});

test('a card repainted during its download has the cancel button from the start', () => {
    const p = panel();
    p.state.busy.set('k', null);
    assert.ok(p.card({}).querySelector('.cancel-dl'));
});

test('marking an untouched card shows the band; clearing hides it; an unmarked card gets none', () => {
    const p = panel(), c = p.card({}), item = p.items.get('k');
    p.paintCardMark(c, item);
    assert.equal(c.querySelector('.mark-band'), null);
    p.marks.set('k', { in: 2, out: 6, dur: 10 });
    p.paintCardMark(c, item);
    const band = c.querySelector('.mark-band');
    assert.equal(band.hidden, false);
    assert.deepEqual([band.style.left, band.style.width], ['20%', '40%']);
    assert.equal(band.firstChild.attrs['aria-label'], 'Remove in / out');
    p.marks.delete('k');
    p.paintCardMark(c, item);
    assert.equal(band.hidden, true);
});

test('picking an untouched card shows the check, also on a card built already picked', () => {
    const p = panel(), c = p.card({});
    assert.equal(c.querySelector('.pick').firstChild, null);
    p.setBasket({ keys: ['k'] });
    assert.ok(c.names.has('picked'));
    assert.equal(c.querySelector('.pick').firstChild.attrs.name, 'check');
    p.setBasket({ keys: [] }); p.setBasket({ keys: ['k'] });
    assert.equal(c.querySelector('.pick').children.length, 1);
    const again = p.card({});
    assert.ok(again.names.has('picked'));
    assert.equal(again.querySelector('.pick').children.length, 1);
});

test('parts land in their old order, so they paint over and under the same things', () => {
    const p = panel(), c = p.card({});
    p.marks.set('k', { in: 1, out: 2, dur: 10 });
    p.state.busy.set('k', null);
    p.paintFlags(c, p.items.get('k')); p.paintCardMark(c, p.items.get('k')); c.fire('mouseenter');
    assert.deepEqual(p.order(c), ['thumb', 'badge', 'badge', 'flags', 'hovacts', 'pick', 'playline', 'mark-band', 'progress', 'cancel-dl']);
});

test('playlists and track rows keep every part they had', () => {
    const p = panel();
    const list = p.card({ key: 'l', playlist: { count: 3 } }), row = p.card({ key: 'r', kind: 'audio' }, { row: 1 });
    assert.ok(list.querySelector('.actions') && list.querySelector('.cancel-dl'));
    for (const s of ['.actions', '.star-btn', '.cancel-dl', '.mark-band']) assert.ok(row.querySelector(s), s);
    assert.ok(row.querySelector('.pick').firstChild);
    row.fire('mouseenter');
    assert.equal(row.querySelector('.hovacts'), null);
});
