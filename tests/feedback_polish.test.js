const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
const settings = fs.readFileSync(require.resolve('../plugin/js/settings.js'), 'utf8');
class Element {
    constructor(tag, attrs = {}, children = []) { Object.assign(this, attrs); this.tag = tag; this.children = children.flat().filter(c => c != null); }
    replaceChildren(...children) { this.children = children.map(c => c instanceof Element ? c : String(c)); }
    append(...children) { this.children.push(...children); }
}
const h = (tag, attrs, ...children) => new Element(tag, attrs, children);

test('picked-group toolbar never renders a null section action', () => {
    const bar = new Element('div');
    const context = { h, $: () => bar, document: { querySelectorAll: () => [] }, organizeMode: false,
        groupSel: new Set(['album']), itemByKey: () => ({}), listView: null, clearGroupSel() {} };
    vm.runInNewContext(app.slice(app.indexOf('    function paintGroupSel()'), app.indexOf('    async function undoGroupEdit()')) + '\npaintGroupSel();', context);
    assert.equal(bar.children.includes('null'), false);
    assert.equal(bar.children.at(-1).children[0], 'Clear');
    context.listView = { item: { group: { stable: true } } };
    vm.runInNewContext('paintGroupSel();', context);
    assert.ok(bar.children.some(child => child.children?.includes('Move to section…')));
});

test('album track titles drop hierarchical numbering without changing stored names or numeric song titles', () => {
    const context = { listView: { item: { group: { type: 'album', ai: true } } }, itemByKey: () => ({ group: { type: 'album' } }) };
    vm.createContext(context);
    const start = app.includes('    const groupFor =') ? app.indexOf('    const groupFor =') : app.indexOf('    const cardTitle =');
    vm.runInContext(app.slice(start, app.indexOf('    const listUnit =')) + '\nglobalThis.titleOf = cardTitle;', context);
    const item = { title: '1.1.2 the Rainforest', kind: 'audio', category: 'music' };
    assert.equal(context.titleOf(item), 'the Rainforest');
    assert.equal(item.title, '1.1.2 the Rainforest');
    for (const title of ['1979', '99 Luftballons', '1.5 Degrees', '1.1.2']) assert.equal(context.titleOf({ ...item, title }), title);
    assert.equal(context.titleOf({ ...item, kind: 'video' }), item.title);
    context.listView = null;
    assert.equal(context.titleOf(item), item.title);
    assert.equal(context.titleOf({ ...item, inlineOf: 'album' }), 'the Rainforest');
    assert.equal(context.titleOf({ title: 'Show · Season 1', show: 'Show' }), 'Season 1');
});

test('source pills preserve independent Recommended, AI only and Paid flags', () => {
    const start = settings.indexOf('    const KEY_RECOMMENDED =');
    const end = settings.indexOf('    // Sites with keys, grouped;');
    const context = { h };
    vm.runInNewContext(settings.slice(start, end) + '\nglobalThis.badges = sourceBadges;', context);
    assert.deepEqual(Array.from(context.badges({ name: 'pixabay', paid: true, aiOnly: true }), e => e.text), ['Recommended', 'AI only', 'Paid']);
    assert.equal(context.badges({ name: 'ordinary' }).length, 0);
});

