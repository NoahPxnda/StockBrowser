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
    const { vars, playhead } = appearance({ accent: '#203060', playheadColor: '#ffd84a', playheadStyle: 'capsule', playheadWidth: 4, panelTone: 'slate', cardRound: 16 });
    assert.strictEqual(vars['--accent'], '#203060');
    assert.strictEqual(vars['--accent-text'], '#ffffff');
    assert.strictEqual(vars['--ph-color'], '#ffd84a');
    assert.strictEqual(vars['--ph-w'], '4px');
    assert.strictEqual(vars['--r-card'], '16px');
    assert.ok(vars['--panel']);
    assert.strictEqual(playhead, 'capsule');
    assert.strictEqual(appearance({ playheadStyle: 'bogus' }).playhead, 'line');
});

test('Chunk 89: appearance defaults match the saved-settings defaults', () => {
    for (const k of Object.keys(DEFAULTS)) assert.deepStrictEqual(SETTINGS[k], DEFAULTS[k], k);
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    const page = html.slice(html.indexOf('data-page="appearance"'), html.indexOf('data-page="general"'));
    for (const k of Object.keys(DEFAULTS)) assert.ok(page.includes(` name="${k}"`), k);
});
