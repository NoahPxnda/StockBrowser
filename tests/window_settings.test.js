const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { DEFAULTS } = require('../plugin/core/settings');

test('Chunk 18: hover key, developer switch and minimum window size', () => {
    assert.strictEqual(DEFAULTS.hoverPreviews, true);
    assert.strictEqual(DEFAULTS.hoverKey, 'p');
    assert.strictEqual(DEFAULTS.devMode, null); // null = on only in the dev build
    const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    assert.match(main, /minWidth: 7[6-9]\d|minWidth: [89]\d\d|minWidth: init\.minWidth/);
    assert.match(main, /getDisplayNearestPoint/);
    assert.match(main, /'display-metrics-changed'.*fitWindow/);
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    assert.match(html, /name="hoverKey"/);
    assert.match(html, /name="devMode"/);
});
