const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('scrolling away releases waveform pixels and scrolling back redraws cached peaks', () => {
    const source = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const item = { key: 'local' }, peaks = [12, 42], canvas = {};
    const card = { dataset: item, querySelector: () => canvas };
    let notify, observed = true;
    const context = {
        IntersectionObserver: class {
            constructor(callback) { notify = callback; }
            unobserve() { observed = false; }
        },
        itemByKey: () => item, waveQueue: [], waves: new Map([[item.key, peaks]]),
        aheadFirst() {}, pumpWaves() {},
        drawWave(node, data) { assert.equal(data, peaks); node.width = 480; },
    };
    vm.runInNewContext(source.slice(source.indexOf('const waveObserver ='), source.indexOf('async function pumpWaves')), context);
    function scroll(isIntersecting) {
        if (observed) notify([{ target: card, isIntersecting }]);
        return canvas.width;
    }
    assert.equal(scroll(true), 480);
    assert.equal(scroll(false), 0);
    assert.equal(scroll(true), 480);
});

test('late audio events cannot change a newer preview on the same card', async () => {
    const source = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const classes = new Set(), hover = {}, previewEls = new Set();
    const card = { classList: { add: c => classes.add(c), contains: c => classes.has(c),
        remove: (...names) => names.forEach(c => classes.delete(c)) }, querySelector: () => ({ style: {}, offsetWidth: 120 }) };
    const context = {
        hover, previewEls, plainMedia: new Set(), state: { settings: {} }, $: () => ({ hidden: true }),
        Audio: class extends EventTarget { play() { return Promise.resolve(); } pause() {} hasAttribute() { return false; } },
        setTimeout: fn => { context.run = fn; }, clearTimeout() {}, cancelAnimationFrame() {},
        requestAnimationFrame() {}, fileUrl: x => x, whichFor: () => 'local', quickly: async () => null,
        levelFor() {}, startQuiet() {}, playPlain() {}, whenLevelled() {}, skipLeadingSilence() {},
        altHoverSeeking: false, playFraction: () => 0, Marks: { waveLeft: () => 0 },
    };
    vm.runInNewContext(source.slice(source.indexOf('function trackPreview('), source.indexOf('const streams = new Map()'))
        + source.slice(source.indexOf('function stopHover('), source.indexOf('function destinationChanged(')), context);
    const start = () => { context.startHover(card, { kind: 'audio', localFile: 'test.wav' }, true); return context.run(); };
    await start();
    const old = hover.audio;
    await start();
    old.dispatchEvent(new Event('error'));
    old.dispatchEvent(new Event('ended'));
    assert.ok(classes.has('buffering'));
    assert.ok(classes.has('playing'));
    hover.audio.dispatchEvent(new Event('playing'));
    hover.audio.dispatchEvent(new Event('ended'));
    assert.equal(classes.size, 0);
});
