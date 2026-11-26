const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));

class Node {
    constructor(tag) { this.tag = tag; this.kids = []; this.parentNode = null; this.on = {}; }
    append(...kids) { for (const k of kids) if (k) { k.remove(); k.parentNode = this; this.kids.push(k); } }
    remove() { if (this.parentNode) this.parentNode.kids.splice(this.parentNode.kids.indexOf(this), 1); this.parentNode = null; }
    addEventListener(type, fn) { (this.on[type] ||= []).push(fn); }
    matches() { return true; }
    close() { this.open = false; const fns = this.on.close || []; this.on.close = []; for (const fn of fns) fn(); }
}

test('toasts still work after a modal dialog that hosted them closes (Details save, then refresh)', () => {
    const body = new Node('body'), stack = new Node('div');
    body.append(stack);
    const connected = n => { for (let e = n; e; e = e.parentNode) if (e === body) return true; return false; };
    const document = { body, querySelectorAll: () => body.kids.filter(k => k.tag === 'dialog' && k.open) };
    const h = (tag, attrs, ...kids) => { const n = new Node(tag); n.append(...kids); return n; };
    const ctx = vm.createContext({ document, h, $: () => (connected(stack) ? stack : null), setTimeout() {} });
    vm.runInContext(slice('    // Developer notices', '    // Errors from YouTube') + '\nthis.toast = toast;', ctx);
    const dlg = new Node('dialog');
    dlg.addEventListener('close', () => dlg.remove()); // what every dialog here does
    body.append(dlg); dlg.open = true;
    ctx.toast('inside');
    assert.equal(stack.parentNode, dlg);
    dlg.close();
    assert.doesNotThrow(() => ctx.toast('Saved.'));
    assert.equal(stack.parentNode, body);
});

test('Edit library keeps empty dividers in a band; the unnamed group needs albums', () => {
    const ctx = vm.createContext({});
    vm.runInContext(slice('    function bandSectionList', '    function bandNode') + '\nthis.list = bandSectionList;', ctx);
    const sections = [{ id: 'm', label: 'Main' }, { id: 's', label: 'Side' }];
    const ids = (albums, editing) => [...ctx.list(sections, albums, editing, 'Albums')].map(([s]) => s.id);
    assert.deepEqual(ids([{ sectionId: 's' }, { sectionId: null }], true), ['m', 's', null]);
    assert.deepEqual(ids([{ sectionId: 's' }, { sectionId: null }], false), ['s', null]);
    assert.deepEqual(ids([], true), ['m', 's']);
    assert.deepEqual(ids([{ sectionId: 'gone' }], false), [null], 'an unknown section shows unnamed');
});

test('a focused franchise band is an edit target (Details, colour keys)', () => {
    const band = { dataset: { key: 'fr1' } };
    const document = { activeElement: { closest: sel => (sel.includes('.fr.band') ? band : null) } };
    const ctx = vm.createContext({ document, manualSelection: () => [], itemByKey: k => (k === 'fr1' ? { key: 'fr1' } : undefined) });
    vm.runInContext(slice('    const focusedCard', '    async function ungroupCard') + '\nthis.targets = editTargets;', ctx);
    assert.deepEqual([...ctx.targets()].map(i => i.key), ['fr1']);
});
