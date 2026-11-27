const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');

// A music row holds only its buttons: no flags, picture or progress bar like a card.
test('painting a music row does not throw, so "Add to timeline" reaches Resolve', () => {
    const add = {}, classes = new Set();
    const row = {
        querySelector: s => (s === '[data-act=add]' ? add : null),
        classList: { contains: c => classes.has(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)) },
    };
    const context = { state: { site: 'library', resolve: { connected: true }, busy: new Map([['k', null]]) }, h: () => ({ append: () => {}, replaceChildren: () => {} }), icon: () => null, qualityText: q => q };
    vm.runInNewContext(source.slice(source.indexOf('    function paintFlags('), source.indexOf('    function repaint(')) + '\nthis.paint = paintFlags;', context);
    context.paint(row, { key: 'k', downloaded: 'on disk', source: 'folders' });
    assert.strictEqual(add.disabled, false);
    assert.ok(classes.has('busy'));
});
