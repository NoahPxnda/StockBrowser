const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../plugin/core/filterpills');

const D = { hideAi: false, commercialOnly: false, hideShortForm: false, orientation: '', minQuality: '', maxLength: 0, cc0Only: false, exclude: '', gifType: 'gifs', tag: '', project: 'current', libShow: '', sort: 'popular' };
const vg = (site, kind, extra = {}) => P.visibleGroups({ site, kind, youtube: false, taggable: ['library', 'folders'].includes(site), ...extra });

test('visibleGroups', () => {
    const v = vg('all', 'video');
    assert.deepStrictEqual([v.visual, v.timed, v.shortform, v.audio], [true, true, true, false]);
    const a = vg('library', 'audio');
    assert.deepStrictEqual([a.audio, a.tagged, a.project], [false, true, true]);
    assert.strictEqual(vg('folders', 'video').libview, true);
    const c = vg('collections', '');
    assert.deepStrictEqual([c.tagged, c.search, c.visual, c.timed], [false, false, false, false]);
});

test('activeKeys', () => {
    assert.deepStrictEqual(P.activeKeys({ ...D, hideAi: true }, vg('all', 'video')), ['hideAi']);
    assert.deepStrictEqual(P.activeKeys({ ...D, orientation: 'square' }, vg('all', 'audio')), []);
    assert.deepStrictEqual(P.activeKeys({ ...D, cc0Only: true }, vg('library', 'audio')), []);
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

test('label', () => {
    assert.strictEqual(P.label('minQuality', '1080p', ''), 'Full HD+');
    assert.strictEqual(P.label('tag', 'rain', ''), 'Tag: rain');
    const ex = P.label('exclude', 'x'.repeat(40), '');
    assert.strictEqual(ex, 'Not: ' + 'x'.repeat(23) + '…');
    assert.strictEqual(P.label('libShow', 'franchise', 'Franchises only'), 'Franchises only');
    assert.strictEqual(P.label('project', 'abc', 'Ad spot (4)'), 'Ad spot');
    assert.strictEqual(P.label('project', 'abc', ''), 'Other project');
    assert.strictEqual(P.label('project', 'all', ''), 'All projects');
    assert.strictEqual(P.label('maxLength', 30, 'Up to 30 s'), 'Up to 30 s');
});

test('quickKeys', () => {
    assert.deepStrictEqual(P.quickKeys(vg('all', 'video')), ['maxLength', 'orientation', 'minQuality']);
    assert.deepStrictEqual(P.quickKeys(vg('folders', 'video')), ['libShow', 'tag', 'maxLength', 'orientation', 'minQuality']);
    assert.deepStrictEqual(P.quickKeys(vg('all', 'gif')), ['gifType']);
    assert.deepStrictEqual(P.quickKeys(vg('all', 'audio')), ['maxLength', 'cc0Only']);
    assert.deepStrictEqual(P.quickKeys(vg('library', 'image')), ['project', 'tag', 'orientation', 'minQuality']);
});

test('fit', () => {
    const w = { active: [100, 100], quick: [80, 80], fixed: [90, 70], arrow: 40, gap: 6 };
    const full = 200 + 160 + 160 + 6 * 6;
    assert.deepStrictEqual(P.fit(w, full), { active: 2, quick: 2 });
    assert.deepStrictEqual(P.fit(w, full - 1), { active: 2, quick: 1 });
    assert.deepStrictEqual(P.fit(w, 200 + 160 + 6 * 4), { active: 2, quick: 0 });
    const r = P.fit(w, 100 + 160 + 40 + 6 * 4);
    assert.deepStrictEqual(r, { active: 1, quick: 0 });
    assert.deepStrictEqual(P.fit(w, 10), { active: 0, quick: 0 });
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
    const css = fs.readFileSync(path.join(__dirname, '../plugin/css/app.css'), 'utf8');
    assert.ok(!html.includes('id="tagChip"') && !html.includes('id="filterCount"'));
    const at = s => html.indexOf(s);
    assert.ok(at('</header>') < at('id="pillBar"') && at('id="pillBar"') < at('id="resultsBar"'));
    for (const id of ['filtersBtn', 'filtersPanel']) assert.ok(at('id="pillBar"') < at(`id="${id}"`) && at(`id="${id}"`) < at('id="resultsBar"'));
    assert.ok(at('core/filterpills.js') > 0 && at('core/filterpills.js') < at('js/app.js'));
    for (const k of new Set([...P.ORDER, ...P.quickKeys({ visual: 1, audio: 1, gif: 1, timed: 1, shortform: 1, tagged: 1, project: 1, libview: 1 })])) {
        assert.ok(html.includes(`data-f="${k}"`), 'control for ' + k);
    }
    for (const v of ['--danger-tint', '--danger-edge', '--r-pill', '--pill-h']) assert.ok(css.includes(v + ':'), v);
    assert.ok(!css.includes('.tag-chip'));
});
