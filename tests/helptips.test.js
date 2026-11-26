const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture() {
    const listeners = new Map(), timers = new Map(), frames = new Map();
    let timer = 0;
    const listen = (type, fn, capture) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push({ fn, capture });
    };
    class Element {
        constructor(tag = 'span', attrs = {}) {
            this.tagName = tag.toUpperCase(); this.attrs = { ...attrs }; this.children = [];
            this.style = {}; this.textContent = ''; this.hidden = false;
            this.dataset = { tip: attrs['data-tip'] };
            this.classList = { contains: name => this.className.split(' ').includes(name) };
        }
        get className() { return this.attrs.class || ''; }
        set className(value) { this.attrs.class = value; }
        get isConnected() { return document.body.contains(this); }
        appendChild(el) { el.parentNode?.children.splice(el.parentNode.children.indexOf(el), 1); this.children.push(el); el.parentNode = this; return el; }
        contains(el) { return el === this || this.children.some(child => child.contains(el)); }
        setAttribute(key, value) { this.attrs[key] = value; }
        getAttribute(key) { return this.attrs[key] ?? null; }
        removeAttribute(key) { delete this.attrs[key]; }
        closest(selector) {
            for (let el = this; el; el = el.parentNode) {
                if (selector === '.help[data-tip]' && el.classList.contains('help') && el.dataset.tip) return el;
                if (selector === 'dialog[open]' && el.tagName === 'DIALOG' && el.open) return el;
                if (selector === '[hidden], dialog:not([open])' && (el.hidden || (el.tagName === 'DIALOG' && !el.open))) return el;
            }
            return null;
        }
        getClientRects() { return this.invisible ? [] : [{}]; }
        getBoundingClientRect() { return { left: 10, bottom: 30, top: 10 }; }
        get offsetWidth() { return 200; }
        get offsetHeight() { return 80; }
        focus() { document.activeElement = this; }
    }
    const document = { body: new Element('body'), documentElement: new Element('html'), activeElement: null, hidden: false,
        createElement: tag => new Element(tag), addEventListener: listen, querySelectorAll: () => [] };
    const window = { innerWidth: 440, innerHeight: 850, addEventListener: listen };
    const context = { document, window, getComputedStyle: el => ({ visibility: el.invisible ? 'hidden' : 'visible', display: el.invisible ? 'none' : 'inline-flex' }),
        setTimeout: fn => { timers.set(++timer, fn); return timer; }, clearTimeout: id => timers.delete(id),
        requestAnimationFrame: fn => { frames.set(++timer, fn); return timer; }, cancelAnimationFrame: id => frames.delete(id) };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../plugin/js/helptips.js'), 'utf8'), context);
    const marker = (attrs = {}, parent = document.body, tag = 'button') => parent.appendChild(new Element(tag, { class: 'help', 'data-tip': 'Useful explanation.', 'aria-label': 'Help: Test topic', ...attrs }));
    const event = (type, target, props = {}) => {
        const e = { type, target, relatedTarget: null, prevented: false, stopped: false,
            preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...props };
        for (const { fn } of listeners.get(type) || []) fn(e);
        return e;
    };
    const flushFrames = () => { for (const fn of [...frames.values()]) fn(); frames.clear(); };
    return { document, window, marker, event, flushFrames, focus: marker => { marker.focus(); event('focusin', marker); flushFrames(); }, tip: document.body.children[0], Element,
        flush: () => { for (const fn of timers.values()) fn(); timers.clear(); },
        mode: (dev, hide) => { document.documentElement.className = [dev ? 'dev-mode' : '', hide ? 'hide-help' : ''].join(' '); window.StockHelp.sync(); } };
}

test('dynamic keyboard help uses one modal tooltip and Escape consumes only the first dismissal', () => {
    const f = fixture();
    const dialog = f.document.body.appendChild(new f.Element('dialog')); dialog.open = true;
    const marker = f.marker({ 'aria-describedby': 'existing' }, dialog, 'span'); marker.focus();
    const enter = f.event('keydown', marker, { key: 'Enter' });
    assert.equal(enter.prevented, true, 'span activation cannot submit a form');
    assert.equal(f.tip.hidden, false);
    assert.equal(f.tip.parentNode, dialog);
    assert.equal(f.tip.getAttribute('role'), 'tooltip');
    assert.equal(marker.getAttribute('aria-label'), 'Help: Test topic');
    assert.equal(marker.getAttribute('aria-describedby'), 'existing stockHelpTip');
    assert.equal(f.tip.textContent, 'Useful explanation.');
    const escape = f.event('keydown', marker, { key: 'Escape' });
    assert.equal(escape.prevented, true);
    assert.equal(escape.stopped, true);
    assert.equal(f.document.activeElement, marker);
    assert.equal(dialog.open, true);
    assert.equal(f.tip.hidden, true);
    assert.equal(f.tip.textContent, '');
    assert.equal(marker.getAttribute('aria-describedby'), 'existing');
    assert.equal(f.event('keydown', marker, { key: 'Escape' }).prevented, false);
    f.event('keydown', marker, { key: ' ' });
    assert.equal(f.tip.hidden, false);
});

test('focus, hover and native click share ownership without duplicating descriptions or button activation', () => {
    const f = fixture(), a = f.marker(), b = f.marker({ 'data-tip': '<b>Plain text.</b>', 'aria-describedby': 'other' });
    f.focus(a);
    assert.equal(f.tip.hidden, false);
    assert.equal(f.event('keydown', a, { key: 'Enter' }).prevented, false, 'native buttons keep native activation');
    assert.equal(f.event('click', a).prevented, true);
    assert.equal(a.getAttribute('aria-describedby'), 'stockHelpTip');
    f.event('mouseover', b);
    assert.equal(a.getAttribute('aria-describedby'), null);
    assert.equal(f.tip.textContent, '<b>Plain text.</b>');
    assert.equal(b.getAttribute('aria-describedby'), 'other stockHelpTip');
    f.event('mouseout', b, { relatedTarget: f.tip });
    f.flush();
    assert.equal(f.tip.hidden, false, 'pointer can enter the tooltip');
    f.event('mouseout', b, { relatedTarget: f.document.body });
    f.event('mouseover', f.tip, { relatedTarget: f.document.body }); f.flush();
    assert.equal(f.tip.hidden, false, 'pointer can cross the small gap into the tooltip');
    f.event('mouseout', f.tip, { relatedTarget: f.document.body }); f.flush();
    assert.equal(f.tip.hidden, true);
    assert.equal(b.getAttribute('aria-describedby'), 'other');
});

test('developer gate and Hide help act independently and clear hidden descriptions immediately', () => {
    const f = fixture(), blue = f.marker(), purple = f.marker({ class: 'help dev-note', 'aria-label': 'Developer note: Transactions', 'data-tip': 'Revision check internals.' });
    for (const dev of [false, true]) for (const hide of [false, true]) {
        f.mode(dev, hide);
        for (const [marker, visible] of [[blue, !hide], [purple, dev]]) {
            f.event('click', marker);
            assert.equal(f.tip.hidden, !visible, `dev=${dev}, hide=${hide}, marker=${marker.className}`);
            f.event('focusout', marker);
        }
    }
    f.mode(true, false); f.focus(purple);
    assert.equal(purple.getAttribute('aria-describedby'), 'stockHelpTip');
    f.mode(false, false);
    assert.equal(f.tip.textContent, '');
    assert.equal(purple.getAttribute('aria-describedby'), null);
    f.event('keydown', purple, { key: 'Enter' });
    assert.equal(f.tip.hidden, true, 'synthetic activation cannot expose developer text');
    f.event('click', blue); f.mode(false, true);
    assert.equal(f.tip.textContent, '');
    assert.equal(blue.getAttribute('aria-describedby'), null);
});

test('blur, scroll, resize, dialog close and visibility changes clear tooltip ownership', () => {
    for (const type of ['focusout', 'scroll', 'resize', 'close', 'visibilitychange']) {
        const f = fixture(), marker = f.marker();
        f.focus(marker);
        if (type === 'visibilitychange') f.document.hidden = true;
        f.event(type, marker);
        assert.equal(f.tip.hidden, true, type);
        assert.equal(f.tip.textContent, '', type);
        assert.equal(marker.getAttribute('aria-describedby'), null, type);
    }
    const f = fixture(), marker = f.marker(); marker.invisible = true;
    f.event('click', marker);
    assert.equal(f.tip.hidden, true, 'hidden ancestors cannot be bypassed by synthetic activation');
});

test('keyboard focus scrolling settles before positioning help and pending focus cannot reopen after Escape', () => {
    const f = fixture(), marker = f.marker(); marker.focus();
    f.event('focusin', marker);
    f.event('scroll', f.document);
    f.flushFrames();
    assert.equal(f.tip.hidden, false, 'focus-induced scroll must not erase keyboard help');
    f.event('focusout', marker);
    f.event('focusin', marker);
    assert.equal(f.event('keydown', marker, { key: 'Escape' }).prevented, true);
    f.flushFrames();
    assert.equal(f.tip.hidden, true);
});
