const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('visible reset previews, cancels, restores focus and offers AI only after acceptance in the same scope', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    assert.match(html, /id="organizationActions"[^>]*aria-label="Library organization"/);
    assert.match(source, /\$\('#organizationActions'\).hidden = !\['folders', 'library'\].includes\(state.site\)/);
    const document = { activeElement: null };
    class Element {
        constructor(tag, attrs = {}, children = []) {
            this.tag = tag; this.attrs = attrs; this.children = []; this.listeners = {}; this.style = {}; this.checked = false;
            Object.assign(this, attrs); this.textContent = attrs.text || ''; this.value = attrs.value || '';
            this.append(...children);
            if (attrs.onclick) this.listeners.click = attrs.onclick;
        }
        append(...children) { this.children.push(...children.filter(c => c != null)); }
        prepend(...children) { this.children.unshift(...children); }
        replaceChildren(...children) { this.children = []; this.append(...children); }
        insertBefore(child, next) { this.children.splice(this.children.indexOf(next), 0, child); }
        addEventListener(name, fn) { this.listeners[name] = fn; }
        async emit(name) { return this.listeners[name]?.({ preventDefault() {} }); }
        focus() { document.activeElement = this; }
        showModal() { this.open = true; }
        close() { this.open = false; this.emit('close'); }
    }
    const elements = new Map();
    const $ = selector => {
        if (!elements.has(selector)) elements.set(selector, new Element('div'));
        return elements.get(selector);
    };
    const h = (tag, attrs, ...children) => new Element(tag, attrs, children.flat());
    const descendants = root => [root, ...root.children.filter(c => c instanceof Element).flatMap(descendants)];
    const scope = () => descendants($('#orgBody')).find(e => e.attrs['aria-label'] === 'Exact organization scope');
    const calls = [];
    let canUndo = false;
    const api = {
        organizeInfo: async () => ({ rules: {} }), onOrganizeProgress() {},
        organizePreview: async options => {
            calls.push(['preview', options]);
            return { id: 'review', proposals: [{ id: 'remove-scope', name: 'Reset organization', status: 'changed', before: [], after: [], evidence: ['a'] }] };
        },
        organizeApply: async options => { calls.push(['apply', options]); canUndo = true; return { changes: 1 }; },
        organizeCancel: async () => { calls.push(['cancel']); },
        groupEditChoices: async () => ({ canUndo }),
    };
    const context = { $, h, document, api, state: { site: 'folders', kind: 'music' },
        localStorage: { getItem: () => null, setItem() {} }, toast() {}, runSearch() {}, undoGroupEdit() {} };
    vm.runInNewContext(source.slice(source.indexOf('    let orgBusy = false;'), source.indexOf('    // Cover editor:')), context);
    const reset = $('#organizationReset');
    reset.focus();
    await reset.emit('click');
    assert.equal($('#orgTitle').textContent, 'Reset organization');
    assert.equal(scope().value, 'music');
    assert.equal(descendants($('#orgBody')).find(e => e.tag === 'input' && e.type === 'checkbox').checked, false);
    await $('#orgCancel').emit('click');
    assert.equal(document.activeElement, reset);
    assert.equal(calls.filter(c => c[0] !== 'cancel').length, 0);
    await reset.emit('click');
    await $('#orgAccept').onclick();
    assert.equal(calls.find(c => c[0] === 'preview')[1].includeProtected, false);
    assert.equal($('#orgAccept').textContent, 'Apply reset');
    await $('#orgCancel').emit('click');
    assert.equal(calls.filter(c => c[0] === 'apply').length, 0);
    await reset.emit('click');
    await $('#orgAccept').onclick();
    await $('#orgAccept').onclick();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.filter(c => c[0] === 'apply').length, 1);
    assert.ok(calls.filter(c => c[0] === 'preview').every(c => c[1].mode === 'remove'));
    assert.equal($('#organizationUndo').disabled, false);
    const followUp = descendants($('#orgBody')).find(e => e.textContent === 'Review with AI…');
    await followUp.emit('click');
    assert.equal(scope().value, 'music');
    assert.equal(descendants($('#orgBody')).find(e => e.attrs['aria-label'] === 'Organization action').value, 'organize');
    assert.equal(calls.filter(c => c[0] === 'preview').length, 2, 'follow-up opens a review; it does not call AI automatically');
});
