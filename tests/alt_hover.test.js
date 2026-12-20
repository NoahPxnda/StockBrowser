const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');

function fixture(kind) {
    const listeners = new Map(), timers = [];
    const on = (name, handler) => listeners.set(name, [...(listeners.get(name) || []), handler]);
    const emit = (name, event = {}) => { for (const handler of listeners.get(name) || []) handler(event); };
    class Media {
        constructor() { this.duration = 100; this.currentTime = 0; this.paused = true; this.plays = 0; this.events = new Map(); }
        addEventListener(name, handler) { this.events.set(name, handler); }
        play() { this.plays++; this.paused = false; return Promise.resolve().then(() => this.events.get('play')?.()); }
        pause() { this.paused = true; }
        hasAttribute() { return false; }
        remove() {}
    }
    const surface = { getBoundingClientRect: () => ({ left: 0, width: 100 }), insertBefore() {}, querySelector: () => null, style: {} };
    const card = { dataset: { key: 'clip' }, querySelector: () => surface, classList: { add() {}, remove() {}, contains: () => false } };
    const item = { key: 'clip', kind, preview: 'fixture' }, player = { hidden: true };
    const context = { document: { addEventListener: on, querySelector: () => null, hidden: false },
        window: { addEventListener: on, PreviewLevel: { attach() {} }, matchMedia: () => ({ matches: false, addEventListener() {} }) },
        $: () => player, itemByKey: () => item, cardRangeDrag: null, plainMedia: new Set(),
        state: { settings: {} }, ui: { hoverQuietUntil: 0 }, performance: { now: () => 1000 },
        setTimeout: fn => { timers.push(fn); return timers.length; }, clearTimeout() {},
        requestAnimationFrame: () => 1, cancelAnimationFrame() {},
        h: () => new Media(), showWhenFramed: v => v, Audio: Media, whichFor: () => 'preview', readyAhead: () => false,
        knownLevel: () => null, startQuiet() {}, playPlain() {}, whenLevelled() {}, skipLeadingSilence() {},
        playFraction: () => 0, learnShape() {}, Marks: require('../plugin/js/marks.js') };
    vm.createContext(context);
    vm.runInContext(app.slice(app.indexOf("    function previewsOff("), app.indexOf("    async function fetchAhead(")) + app.slice(app.indexOf('    function onCover('), app.indexOf('    // Double-click opens')) +
        app.slice(app.indexOf('    const hover ='), app.indexOf('    // The audio link of a yt-dlp result')) +
        app.slice(app.indexOf('    function stopHover('), app.indexOf('    // ---------- actions ----------')) +
        '\nglobalThis.preview = { hover, startHover, stopHover };', context);
    const key = (name, extra = {}) => emit(name, { key: 'Alt', target: { tagName: 'BODY' }, ...extra });
    return { emit, key, card, item, player, context, timers,
        hover: context.preview.hover,
        async start() { context.preview.startHover(card, item); await timers.at(-1)(); },
        move(x) { emit('pointermove', { altKey: true, clientX: x }); } };
}

test('hover shows the playhead before playback and clears it on early exit', () => {
    for (const kind of ['audio', 'video']) {
        const f = fixture(kind);
        const line = f.card.querySelector('.playline');
        line.offsetLeft = 32;
        line.style.left = '90px';
        f.context.preview.startHover(f.card, f.item);
        assert.equal(line.style.display, 'block');
        assert.equal(line.style.left, kind === 'audio' ? '32px' : '0px');
        f.context.preview.stopHover();
        assert.equal(line.style.display, '');
    }
});

test('video hover plays on an "In project" card with no duration badge', async () => {
    const f = fixture('video');
    // Only badge is nested in .flags, as on a folder file: the DOM refuses it as an insertBefore reference.
    const nested = {}, flags = {}, added = [];
    const media = { querySelector: sel => (sel.includes(':scope > .flags') ? flags : nested),
        insertBefore(v, ref) { if (ref === nested) throw new Error('NotFoundError'); added.push(v); } };
    f.card.querySelector = sel => (sel === '.media' ? media : sel === '.badge' ? nested : { style: {} });
    await f.start();
    assert.equal(added.length, 1);
    assert.equal(f.hover.video.paused, false);
});

test('hovering a downloaded GIF animates the file in the picture, not in a video', async () => {
    const f = fixture('video');
    const img = { src: 'still.jpg', dataset: {} };
    f.item.localFile = 'C:/GIFs/cat.gif';
    f.context.fileUrl = p => `file:///${p}`;
    f.card.querySelector = () => img;
    await f.start();
    assert.equal(img.src, 'file:///C:/GIFs/cat.gif');
    assert.ok(!f.hover.video);
});

for (const kind of ['audio', 'video']) {
    test(`${kind}: Alt pauses seeking until release, including repeated keydown`, async () => {
        const f = fixture(kind);
        await f.start();
        const media = f.hover[kind];
        assert.equal(media.paused, false, 'ordinary hover plays');
        f.key('keydown');
        assert.equal(media.paused, true, 'Alt pauses immediately');
        f.move(65);
        f.key('keydown', { repeat: true });
        assert.equal(media.currentTime, 65);
        assert.equal(media.paused, true);
        f.key('keyup');
        assert.equal(media.paused, false);
        assert.equal(media.currentTime, 65);
        assert.equal(media.plays, 2, 'release resumes once');
        f.key('keyup');
        assert.equal(media.plays, 2);
    });

    test(`${kind}: preview that becomes ready while Alt is held waits for release`, async () => {
        const f = fixture(kind);
        f.context.preview.startHover(f.card, f.item);
        f.key('keydown');
        await f.timers.at(-1)();
        const media = f.hover[kind];
        assert.equal(media.plays, 0);
        f.move(40);
        f.key('keyup');
        assert.equal(media.plays, 1);
        assert.equal(media.currentTime, 40);
    });

    test(`${kind}: entering a card with Alt held and late play events stay paused`, async () => {
        const f = fixture(kind);
        f.key('keydown');
        await f.start();
        const media = f.hover[kind];
        assert.equal(media.plays, 0);
        await media.play();
        assert.equal(media.paused, true, 'late play event cannot bypass held Alt');
        f.key('keyup');
        assert.equal(media.paused, false);
    });

    test(`${kind}: blur and cancellation cannot resume a stale preview`, async () => {
        for (const event of ['blur', 'pointercancel', 'visibilitychange']) {
            const f = fixture(kind);
            await f.start();
            const media = f.hover[kind];
            f.key('keydown');
            if (event === 'visibilitychange') f.context.document.hidden = true;
            f.emit(event);
            f.key('keyup');
            assert.equal(media.paused, true, event);
            assert.equal(media.plays, 1, event);
        }
    });
}

test('site opt-out allows only downloaded hover previews by default', async () => {
    for (const [item, settings, plays] of [
        [{}, {}, false],
        [{ previewFile: 'cache' }, {}, false],
        [{ localFile: 'disk' }, {}, true],
        [{ ready: true }, {}, true],
        [{ ready: true, downloaded: 'video@12' }, {}, false],
        [{ localFile: 'disk' }, { previewDownloads: false }, false],
        [{ localFile: 'disk' }, { hoverPreviews: false }, false],
        [{ localFile: 'disk' }, { previewDownloads: false, noPreview: [] }, true],
    ]) {
        const f = fixture('video');
        Object.assign(f.item, { source: 'site' }, item);
        f.context.state.settings = { noPreview: ['site'], ...settings };
        f.context.fileUrl = path => 'file:' + path;
        f.context.api = { previewFile: async (key, which) => which === 'local' ? 'disk' : null };
        let src;
        const create = f.context.h;
        f.context.h = (tag, props) => { src = props.src; return create(); };
        f.context.preview.startHover(f.card, f.item);
        await f.timers.at(-1)?.();
        assert.equal(f.hover.video?.plays || 0, Number(plays), JSON.stringify([item, settings]));
        if (plays) assert.equal(src, 'file:disk');
    }
});
