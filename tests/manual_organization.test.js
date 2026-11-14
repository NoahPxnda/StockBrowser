const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Sel = require('../plugin/core/selection');

function fixture() {
    const elements = new Map(), listeners = {}, calls = [];
    const document = { activeElement: null, addEventListener: (name, fn) => { listeners[name] = fn; },
        querySelectorAll: () => [], querySelector: () => null };
    class Element {
        constructor(tag, attrs = {}, children = []) {
            Object.assign(this, attrs); this.tag = tag; this.attrs = attrs; this.children = children.flat().filter(Boolean);
            this.textContent = attrs.text || ''; this.value = attrs.value || ''; this.listeners = {};
            this.classList = { toggle() {} };
        }
        append(...children) { this.children.push(...children.filter(Boolean)); }
        replaceChildren(...children) { this.children = children.filter(Boolean); }
        setAttribute(key, value) { this.attrs[key] = value; }
        addEventListener(name, fn) { this.listeners[name] = fn; }
        focus() { document.activeElement = this; }
        showModal() { this.open = true; }
        close() { this.open = false; this.listeners.close?.(); }
        remove() { this.removed = true; }
        querySelector(selector) { return walk(this).find(e => selector.includes('submit') ? e.type === 'submit' : e.tag === 'button'); }
    }
    const walk = root => [root, ...root.children.filter(c => c instanceof Element).flatMap(walk)];
    const $ = selector => {
        if (!elements.has(selector)) elements.set(selector, new Element('div'));
        return elements.get(selector);
    };
    document.body = new Element('body');
    const files = ['a', 'b'].map(key => ({ key, title: key, source: 'folders', kind: 'audio', category: 'music' }));
    const group = { key: 'g', title: 'Album', source: 'folders', playlist: { folder: 'album' }, group: { stable: true, id: 'g', role: 'set', division: 'music' } };
    const second = { ...group, key: 'g2', title: 'Second album', group: { ...group.group, id: 'g2' } };
    let revision = 1, stale = false;
    const api = { groupEditChoices: async () => ({ revision, canUndo: true, groups: [group, second].map(i => ({ id: i.key, name: i.title, role: 'set', division: 'music' })) }),
        editGroups: async edit => { calls.push(edit); if (stale) { stale = false; revision++; throw new Error('Stale organization revision. Refresh and try again.'); } },
        undoOrganization: async () => calls.push('undo') };
    const basket = { sel: Sel.empty(), items: new Map() };
    const context = { $, document, api, Sel, basket, state: { site: 'folders', kind: 'music', items: [...files, group, second] },
        h: (tag, attrs, ...children) => new Element(tag, attrs, children), icon: () => null,
        itemByKey: key => [...files, group, second].find(i => i.key === key), basketItems: () => [...basket.items.values()],
        setBasket: sel => { basket.sel = sel; basket.items = new Map(sel.keys.map(k => [k, files.find(i => i.key === k)])); },
        clearBasket: () => { basket.sel = Sel.empty(); basket.items.clear(); },
        toast: (...args) => calls.push(args), listView: null, listStack: [], refreshOrganizationActions() {}, clearOrganizationChanges() {},
        runSearch: async () => calls.push('search'), reopenAlbum: async () => calls.push('reopen'),
        leavePlaylistView() {}, paintLibView() {}, organizeFolders() {}, orgDivision: item => item.category, CSS: { escape: key => key } };
    const source = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    vm.createContext(context);
    vm.runInContext(source.slice(source.indexOf('    // ---------- picked group cards'), source.indexOf('    // Seeks the card')), context);
    const run = code => vm.runInContext(code, context);
    const button = label => walk($('#manualOrganization')).find(e => e.tag === 'button' && e.children.includes(label));
    const dialog = () => document.body.children.filter(e => e.tag === 'dialog' && !e.removed).at(-1);
    return { $, context, calls, files, group, run, button, dialog, walk, document, listeners, stale: () => { stale = true; } };
}

test('ordinary organization controls create, move, rename and undo without context menus', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.run("toggleOrganizationItem('a'); toggleOrganizationItem('b')");
    assert.equal(f.button('Create group').disabled, false);
    await f.button('Create group').onclick();
    let dlg = f.dialog();
    f.walk(dlg).find(e => e.attrs['aria-label'] === 'Group name').value = 'New album';
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    assert.deepEqual(Array.from(f.calls[0].keys), ['a', 'b']);
    assert.equal(f.calls[0].label, 'New album');
    f.run("toggleOrganizationItem('a')");
    await f.button('Move to group').onclick();
    dlg = f.dialog();
    f.walk(dlg).find(e => e.attrs['aria-label'] === 'Target group').value = 'g';
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    assert.equal(f.calls.find(c => c.action === 'move').targetId, 'g');
    f.run("clearOrganizationSelection(); toggleOrganizationItem('g')");
    await f.button('Rename').onclick();
    dlg = f.dialog();
    f.walk(dlg).find(e => e.attrs['aria-label'] === 'Group name').value = 'Renamed';
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    assert.equal(f.calls.find(c => c.action === 'rename').label, 'Renamed');
    await f.run('undoGroupEdit()');
    assert.ok(f.calls.includes('undo'));
});

test('mixed selection is explained, division navigation clears selections, Escape exits mode', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.run("toggleOrganizationItem('a'); toggleOrganizationItem('g')");
    assert.equal(f.button('Create group').disabled, true);
    assert.match(f.$('#manualOrganization').children.map(e => e.textContent).join(' '), /groups or files/);
    f.context.state.kind = 'video';
    f.run('syncOrganizeScope()');
    assert.equal(f.context.basket.sel.keys.length, 0);
    f.listeners.keydown({ key: 'Escape', preventDefault() {} });
    assert.equal(f.run('organizeMode'), false);
});

test('stale edit retains label, refreshes revision and requires another submit; opened group survives', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.run("toggleOrganizationItem('g')");
    await f.button('Rename').onclick();
    const dlg = f.dialog(), input = f.walk(dlg).find(e => e.attrs['aria-label'] === 'Group name');
    input.value = 'Keep this';
    const form = f.walk(dlg).find(e => e.tag === 'form');
    f.stale();
    await form.onsubmit({ preventDefault() {} });
    assert.equal(input.value, 'Keep this');
    assert.equal(f.calls.filter(c => c.action === 'rename').length, 1);
    f.context.listView = { item: f.group, saved: {} };
    await form.onsubmit({ preventDefault() {} });
    assert.equal(f.calls.filter(c => c.action === 'rename').at(-1).expectedRevision, 2);
    assert.ok(f.calls.includes('reopen'));
    assert.equal(f.context.listView.item.key, 'g');
    assert.equal(f.context.listView.saved.organizationDirty, true);
    assert.equal(f.run('groupSel.has("g")'), true, 'valid selection survives refresh');
});

test('selected groups explicitly merge into one selected target, and Cancel restores focus', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.run("toggleOrganizationItem('g'); toggleOrganizationItem('g2')");
    assert.equal(f.button('Merge').disabled, false);
    const opener = f.button('Merge'); opener.focus();
    await opener.onclick();
    let dlg = f.dialog();
    f.walk(dlg).find(e => e.children.includes('Cancel')).onclick();
    assert.equal(f.document.activeElement, opener);
    assert.equal(f.calls.length, 0);
    await opener.onclick(); dlg = f.dialog();
    f.walk(dlg).find(e => e.attrs['aria-label'] === 'Target group').value = 'g';
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    assert.deepEqual(Array.from(f.calls[0].keys), ['g2']);
    assert.equal(f.calls[0].targetId, 'g');
});

test('stale section name survives refreshing destinations without an automatic retry', async () => {
    const f = fixture();
    f.context.listView = { item: { ...f.group, group: { ...f.group.group, revision: 1 } }, saved: {}, sections: [] };
    let attempts = 0;
    f.context.api.editSections = async edit => { f.calls.push(edit); if (!attempts++) throw new Error('Stale organization revision'); };
    f.context.api.openPlaylist = async () => ({ group: { ...f.group, group: { ...f.group.group, revision: 2 } }, sections: [{ id: 's', label: 'New destination' }] });
    f.run("openSectionDialog('create')");
    const dlg = f.dialog(), name = f.walk(dlg).find(e => e.attrs['aria-label'] === 'Section name');
    name.value = 'Kept section';
    const form = f.walk(dlg).find(e => e.tag === 'form');
    await form.onsubmit({ preventDefault() {} });
    assert.equal(name.value, 'Kept section');
    assert.equal(attempts, 1);
    await form.onsubmit({ preventDefault() {} });
    assert.equal(f.calls.filter(c => c.action === 'create').at(-1).expectedRevision, 2);
});

test('keyboard Remove sends no targetId, the same payload as a drag to the root', async () => {
    const f = fixture();
    await f.run('setOrganizeMode(true)');
    f.run("toggleOrganizationItem('a'); toggleOrganizationItem('b')");
    await f.button('Remove from group').onclick();
    const dlg = f.dialog();
    await f.walk(dlg).find(e => e.tag === 'form').onsubmit({ preventDefault() {} });
    const remove = f.calls.find(c => c.action === 'remove');
    assert.deepEqual(Array.from(remove.keys), ['a', 'b']);
    assert.equal('targetId' in remove, false);
    assert.equal(remove.expectedRevision, 1);
});
