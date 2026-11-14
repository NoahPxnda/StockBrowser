const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { derive, appearance, DEFAULTS } = require('../plugin/core/appearance.js');
const { DEFAULTS: SETTINGS } = require('../plugin/core/settings.js');

test('Chunk 89: text on the main colour stays readable', () => {
    assert.strictEqual(derive('#ffd84a').accentText, '#1a0d06');
    assert.strictEqual(derive('#203060').accentText, '#ffffff');
    assert.strictEqual(derive('#E0703C').accent, '#e0703c');
});

test('Chunk 89: invalid colours are ignored', () => {
    for (const bad of ['', 'red', '#fff', '#12345g', null, undefined, 5]) assert.strictEqual(derive(bad), null);
    assert.deepStrictEqual(appearance({ ...DEFAULTS, accent: 'nope' }).vars, {});
});

test('Chunk 89: default choices add no override (the stock look is unchanged)', () => {
    assert.deepStrictEqual(appearance(DEFAULTS), { vars: {}, playhead: 'line' });
});

test('Chunk 89: choices become CSS variables', () => {
    const { vars, playhead } = appearance({ accent: '#4c8be0', playheadColor: '#e5a23c', playheadStyle: 'capsule', playheadWidth: 4, panelTone: 'slate', cardRound: 16 });
    assert.strictEqual(vars['--accent'], '#4c8be0');
    assert.strictEqual(vars['--accent-text'], '#ffffff');
    assert.strictEqual(vars['--ph-color'], '#e5a23c');
    assert.strictEqual(vars['--ph-w'], '4px');
    assert.strictEqual(vars['--r-card'], '16px');
    assert.ok(vars['--panel']);
    assert.strictEqual(playhead, 'capsule');
    assert.strictEqual(appearance({ playheadStyle: 'bogus' }).playhead, 'line');
});

test('Chunk 89: appearance defaults match the saved-settings defaults', () => {
    for (const k of Object.keys(DEFAULTS)) assert.deepStrictEqual(SETTINGS[k], DEFAULTS[k], k);
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    const page = html.slice(html.indexOf('data-page="appearance"'), html.indexOf('data-page="shortcuts"'));
    for (const k of Object.keys(DEFAULTS).filter(key => key !== 'groupAppearance')) assert.ok(page.includes(` name="${k}"`), k);
    assert.ok(page.includes('id="groupAppearanceEditor"'));
});

test('Chunk 144: saved custom colours retain their exact colour', () => {
    const A = require('../plugin/core/appearance.js');
    assert.ok(A.PRESETS.length >= 6 && A.PRESETS.length <= 10);
    assert.strictEqual(A.nearestPreset('#e1713d'), '#e0703c');
    assert.ok(A.PRESETS.includes(A.nearestPreset('#123456')));
    assert.strictEqual(A.nearestPreset(''), '');
    assert.strictEqual(A.nearestPreset('bad'), '');
    const custom = A.appearance({ ...DEFAULTS, accent: '#fe0000' }).vars['--accent'];
    assert.strictEqual(custom, '#fe0000');
    assert.strictEqual(A.appearance({ playheadColor: '#123456' }).vars['--ph-color'], '#123456');
});

test('Chunk 120: every style choice has a preview image; the page has no free colour picker', () => {
    const A = require('../plugin/core/appearance.js');
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    const page = html.slice(html.indexOf('data-page="appearance"'), html.indexOf('data-page="shortcuts"'));
    assert.ok(!page.includes('type="color"'));
    for (const [name, values] of Object.entries(A.CHOICES)) {
        assert.ok(page.includes(`data-choices="${name}"`), name);
        for (const v of values) assert.match(A.preview(name, v), /^<svg[\s\S]*<\/svg>$/, `${name}/${v}`);
    }
    assert.deepStrictEqual(A.CHOICES.libraryView, ['current', 'rail', 'inline']);
});
