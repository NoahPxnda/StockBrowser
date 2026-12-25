const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../plugin/core/filterpills');

const D = { hideAi: false, commercialOnly: false, hideShortForm: false, orientation: '', minQuality: '', maxLength: 0, cc0Only: false, exclude: '', gifType: 'gifs', tag: '', project: 'current', libShow: '', sort: 'popular' };
const vg = (site, kind, extra = {}) => P.visibleGroups({ site, kind, youtube: false, taggable: ['library', 'folders'].includes(site), ...extra });

test('visibleGroups', () => {
    const v = vg('all', 'video');
    assert.deepStrictEqual([v.visual, v.timed, v.shortform, v.audio], [true, true, true, true]);
    const a = vg('library', 'audio');
    assert.deepStrictEqual([a.audio, a.tagged, a.project], [false, true, true]);
    assert.strictEqual(vg('folders', 'video').libview, true);
    const c = vg('collections', '');
    assert.deepStrictEqual([c.tagged, c.search, c.visual, c.timed], [false, false, false, false]);
});

test('audio group shows on every Online tab (the No credit needed pill)', () => {
    assert.strictEqual(vg('all', 'video').audio, true);
    assert.strictEqual(vg('pexels', 'image').audio, true);
    assert.strictEqual(vg('folders', 'video').audio, false);
});

test('activeKeys', () => {
    assert.deepStrictEqual(P.activeKeys({ ...D, hideAi: true }, vg('all', 'video')), ['hideAi']);
    assert.deepStrictEqual(P.activeKeys({ ...D, orientation: 'square' }, vg('all', 'audio')), []);
    assert.deepStrictEqual(P.activeKeys({ ...D, cc0Only: true }, vg('library', 'audio')), []);
    assert.deepStrictEqual(P.activeKeys({ ...D, cc0Only: true }, vg('all', 'video')), ['cc0Only']);
    assert.deepStrictEqual(P.activeKeys({ ...D, needsLook: true }, vg('folders', 'video')), []);
    assert.deepStrictEqual(P.activeKeys({ ...D, tag: 'rain' }, vg('all', 'video')), []);
    assert.deepStrictEqual(P.activeKeys({ ...D, tag: 'rain', hideAi: true }, vg('folders', 'video')), ['tag', 'hideAi']);
    assert.deepStrictEqual(P.activeKeys({ ...D, sort: 'latest' }, vg('all', 'video')), []);
    assert.deepStrictEqual(P.activeKeys({ ...D, hideAi: true, maxLength: 10, orientation: 'portrait' }, vg('all', 'video')), ['maxLength', 'orientation', 'hideAi']);
});

test('isOn', () => {
    assert.strictEqual(P.isOn('maxLength', '0'), false);
    assert.strictEqual(P.isOn('maxLength', 0), false);
    assert.strictEqual(P.isOn('maxLength', 30), true);
    assert.strictEqual(P.isOn('exclude', '  '), false);
    assert.strictEqual(P.isOn('project', 'current'), false);
    assert.strictEqual(P.isOn('gifType', 'gifs'), false);
    assert.strictEqual(P.isOn('libShow', 'franchise'), true);
});

test('clearAll', () => {
    const f = { ...D, hideAi: true, tag: 'x', sort: 'latest', orientation: 'square' };
    const copy = { ...f };
    const n = P.clearAll(f, ['hideAi', 'tag']);
    assert.deepStrictEqual([n.hideAi, n.tag, n.sort, n.orientation], [false, '', 'latest', 'square']);
    assert.deepStrictEqual(f, copy);
});

test('markup', () => {
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    const at = s => html.indexOf(s);
    assert.ok(!html.includes('id="tagChip"') && !html.includes('id="filterCount"') && !html.includes('id="pillBar"'));
    for (const id of ['filtersBtn', 'filtersPanel', 'filtersOnCount', 'filtersReset', 'filtersDone']) assert.ok(at('<header') < at(`id="${id}"`) && at(`id="${id}"`) < at('<main'));
    assert.ok(at('core/filterpills.js') > 0 && at('core/filterpills.js') < at('js/app.js'));
});

test('Library has no Sort: its files keep their own order, so the menu would do nothing', () => {
    assert.strictEqual(vg('folders', 'music').search, false);
    assert.strictEqual(vg('folders', 'video').search, false);
    assert.strictEqual(vg('all', 'video').search, true);
});

test('frame rate shows in the Library for videos only', () => {
    assert.strictEqual(vg('folders', 'video').fps, true);
    for (const [site, kind] of [['folders', 'image'], ['all', 'video'], ['disk', 'video'], ['collections', 'video']]) assert.strictEqual(vg(site, kind).fps, false, site + kind);
    assert.deepStrictEqual(P.activeKeys({ ...D, fps: '24' }, vg('folders', 'video')).includes('fps'), true);
    assert.strictEqual(P.clearAll({ ...D, fps: '24' }, ['fps']).fps, '');
});
