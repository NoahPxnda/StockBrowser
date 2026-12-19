// Edit library: once a made-up group gets its real id, itemByKey finds the card under its new key at once.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

test('a group card is found under its real key right after adoptRealIds', () => {
    const src = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8').replace(/\r\n/g, '\n');
    // One top-level declaration, from its first line to the closing brace of the function that follows it.
    const slice = from => { const at = src.indexOf(from); return src.slice(at, src.indexOf('\n    }\n', at) + 7); };
    const code = [
        slice('    let byKeyCache = '),
        slice('    function adoptRealIds() {'),
        '({ itemByKey, adoptRealIds })',
    ].join('\n');
    const card = { id: 'tmp1', key: 'folders:group:tmp1', group: { id: 'tmp1' } };
    const state = { items: [card] };
    const ctx = {
        state, tempIds: new Map([['tmp1', 'real9']]), groupSel: new Set(), histUndo: [], histRedo: [], editMode: false,
        viewNow: () => ({ items: state.items, inline: {} }), paintBands() {},
        panelTracks: new Map(), basket: { items: new Map() }, listView: null, ungroupedByKey: new Map(),
    };
    const { itemByKey, adoptRealIds } = vm.runInNewContext(code, ctx);
    assert.equal(itemByKey('folders:group:tmp1'), card); // builds the key cache
    adoptRealIds();
    assert.equal(card.key, 'folders:group:real9');
    assert.equal(itemByKey('folders:group:real9'), card);
    assert.equal(itemByKey('folders:group:tmp1'), undefined);
});
