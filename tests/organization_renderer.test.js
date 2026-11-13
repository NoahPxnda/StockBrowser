const test = require('node:test');
const { fakeApi } = require('./helpers');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function fixture(overrides = {}, kind = 'music') {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    assert.match(html, /id="organizationActions"[^>]*aria-label="Library organization"/);
    assert.match(source, /\$\('#organizationActions'\)\.hidden = true/);
    assert.match(source, /id: 'organize-ai'/);
    const document = { activeElement: null, querySelectorAll: () => [] };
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
    const api = fakeApi({
        organizeInfo: async () => { calls.push(['info']); return { rules: {} }; }, onOrganizeProgress() {}, onAutoFiled() {}, organizationOverview: async () => null,
        organizePreview: async options => {
            calls.push(['preview', options]);
            return { id: 'review', proposals: [{ id: 'remove-scope', name: 'Reset organization', status: 'changed', before: [], after: [], evidence: ['a'] }] };
        },
        organizeApply: async options => { calls.push(['apply', options]); canUndo = true; return { changes: 1 }; },
        organizeCancel: async () => { calls.push(['cancel']); },
        groupEditChoices: async () => ({ canUndo }),
        ...overrides,
    });
    const context = { $, h, document, api, state: { site: 'folders', kind },
        localStorage: { getItem: () => null, setItem() {} }, toast() {}, runSearch() {}, undoGroupEdit() {} };
    vm.runInNewContext(source.slice(source.indexOf('    // Session-only organization feedback'), source.indexOf('    function cardFor')), context);
    context.refreshManualView = async () => { calls.push(['refresh-view']); };
    vm.runInNewContext(source.slice(source.indexOf('    let orgBusy = false;'), source.indexOf('    // Metadata and older video-kind')), context);
    return { $, calls, scope, descendants, context, reset: $('#organizationReset'), checkbox: () => descendants($('#orgBody')).find(e => e.tag === 'input' && e.type === 'checkbox') };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };

test('reset prepares directly, cancels without mutation and applies once before explicit same-scope AI follow-up', async () => {
    const { $, calls, scope, descendants, context, reset, checkbox } = fixture();
    reset.focus();
    await reset.emit('click');
    assert.equal($('#orgTitle').textContent, 'Reset organization');
    assert.equal(scope().value, 'music');
    assert.equal(checkbox().checked, false);
    assert.ok(descendants($('#orgBody')).some(e => e.attrs['aria-label'] === 'Help: Reset organization' && e.type === 'button'));
    assert.ok(descendants($('#orgBody')).some(e => e.attrs['aria-label'] === 'Developer note: Prepared reset' && e.type === 'button'));
    assert.match(descendants($('#orgBody')).map(e => e.textContent).join(' '), /Reset replaces the previous undo/);
    assert.equal($('#orgAccept').textContent, 'Reset organization');
    assert.equal(calls.filter(c => c[0] === 'preview').length, 1);
    assert.equal(calls.filter(c => c[0] === 'info').length, 0, 'reset does not load AI instructions');
    assert.equal(descendants($('#orgBody')).some(e => ['Proposed name', 'Refine preview', 'Organization action'].includes(e.attrs['aria-label'])), false);
    await $('#orgCancel').emit('click');
    assert.equal(context.document.activeElement, reset);
    assert.equal(calls.filter(c => c[0] === 'apply').length, 0);
    await reset.emit('click');
    await Promise.all([$('#orgAccept').onclick(), $('#orgAccept').onclick()]);
    await flush();
    assert.equal(calls.filter(c => c[0] === 'apply').length, 1);
    assert.deepEqual(JSON.parse(JSON.stringify(calls.find(c => c[0] === 'apply')[1])), { id: 'review', picks: [{ id: 'remove-scope' }] });
    assert.ok(calls.filter(c => c[0] === 'preview').every(c => c[1].mode === 'remove' && !c[1].includeProtected));
    assert.equal($('#organizationUndo').disabled, false);
    await descendants($('#orgBody')).find(e => e.textContent === 'Review organization…').emit('click');
    assert.equal(scope().value, 'music');
    assert.equal(descendants($('#orgBody')).find(e => e.attrs['aria-label'] === 'Organization action').value, 'organize');
    assert.ok(descendants($('#orgBody')).some(e => e.attrs['aria-label'] === 'Help: Organization review'));
    assert.match(descendants($('#orgBody')).map(e => e.textContent).join(' '), /Accepting changes replaces the previous undo/);
    assert.equal(calls.filter(c => c[0] === 'preview').length, 2, 'follow-up must not call AI automatically');
    await $('#orgAccept').onclick();
    assert.ok(descendants($('#orgBody')).some(e => e.attrs['aria-label'] === 'Proposed name'), 'AI retains proposal review');
});

test('missing scope needs explicit selection; Sound and protected inclusion prepare exact transactions', async () => {
    const f = fixture({}, 'all');
    await f.reset.emit('click');
    assert.equal(f.scope().value, '');
    assert.equal(f.$('#orgAccept').disabled, true);
    assert.equal(f.calls.length, 0);
    f.scope().value = 'all';
    await f.scope().emit('change');
    assert.equal(f.calls.at(-1)[1].scope, 'all');
    f.checkbox().checked = true;
    await f.checkbox().emit('change');
    assert.equal(f.calls.at(-1)[1].includeProtected, true);
    await f.$('#orgAccept').onclick();
    assert.equal(f.calls.filter(c => c[0] === 'apply').length, 1);
    const sound = fixture({}, 'audio');
    await sound.reset.emit('click');
    assert.equal(sound.calls[0][1].scope, 'sfx');
});

test('cancel and reopen discard late preparations without enabling or changing the new dialog', async () => {
    const pending = deferred(); let n = 0;
    const f = fixture({ organizePreview: () => ++n === 1 ? pending.promise : Promise.resolve({ id: 'new', proposals: [] }) });
    const opening = f.reset.emit('click');
    assert.equal(f.$('#orgAccept').disabled, true);
    assert.equal(f.scope().disabled, true);
    await f.$('#orgCancel').emit('click');
    await f.reset.emit('click');
    pending.resolve({ id: 'old', proposals: [{ id: 'remove-scope', status: 'changed' }] });
    await opening;
    assert.equal(f.$('#orgAccept').disabled, true, 'new no-op confirmation stays disabled');
    await f.$('#orgAccept').onclick();
    assert.equal(f.calls.filter(c => c[0] === 'apply').length, 0);
});

test('preparation failure offers retry; stale apply prepares fresh confirmation and requires another click', async () => {
    let preparations = 0, applies = 0; const ids = [];
    const f = fixture({
        organizePreview: async () => {
            if (++preparations === 1) throw Error('Inventory unavailable');
            return { id: 'review-' + preparations, proposals: [{ id: 'remove-scope', status: 'changed' }] };
        },
        organizeApply: async ({ id }) => { ids.push(id); applies++; if (applies === 1) throw Error('Organization inventory changed.'); return { changes: 1 }; },
    });
    await f.reset.emit('click');
    assert.equal(f.$('#orgAccept').disabled, true);
    await f.descendants(f.$('#orgBody')).find(e => e.textContent === 'Retry').emit('click');
    assert.equal(f.$('#orgAccept').disabled, false);
    await f.$('#orgAccept').onclick();
    assert.equal(applies, 1);
    assert.equal(preparations, 3);
    assert.equal(f.scope().value, 'music');
    assert.equal(f.$('#orgAccept').disabled, false);
    assert.match(f.descendants(f.$('#orgBody')).map(e => e.textContent).join(' '), /Nothing saved/);
    await f.$('#orgAccept').onclick();
    assert.equal(applies, 2);
    assert.deepEqual(ids, ['review-2', 'review-3']);
});

test('AI action selector enters direct reset and selected group follow-up retains captured evidence', async () => {
    const f = fixture();
    await f.context.organizeFolders({ scope: 'music', target: { groupId: 'album' } });
    const mode = f.descendants(f.$('#orgBody')).find(e => e.attrs['aria-label'] === 'Organization action');
    mode.value = 'remove';
    await mode.emit('change');
    assert.equal(f.scope().disabled, true);
    assert.equal(f.calls.at(-1)[1].target.groupId, 'album');
    await f.$('#orgAccept').onclick();
    await f.descendants(f.$('#orgBody')).find(e => e.textContent === 'Review organization…').emit('click');
    await f.$('#orgAccept').onclick();
    assert.deepEqual(Array.from(f.calls.at(-1)[1].target.assetKeys), ['a']);
});

test('apply locks cancellation and rejects rapid duplicate reset clicks', async () => {
    const pending = deferred(); let applies = 0;
    const f = fixture({ organizeApply: () => { applies++; return pending.promise; } });
    await f.reset.emit('click');
    const applying = f.$('#orgAccept').onclick();
    await f.$('#orgAccept').onclick();
    await f.$('#orgCancel').emit('click');
    let prevented = false;
    f.$('#orgDlg').listeners.cancel({ preventDefault() { prevented = true; } });
    assert.equal(applies, 1);
    assert.equal(prevented, true);
    assert.equal(f.$('#orgDlg').open, true);
    assert.equal(f.$('#orgCancel').disabled, true);
    pending.resolve({ changes: 1 });
    await applying;
    assert.equal(f.$('#orgCancel').disabled, false);
});

test('album details action is explicit: own mode, disclosure, no freeform refinement, setup untouched', () => {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    assert.match(source, /value: 'enrich', text: 'Review album details and covers'/);
    assert.match(source, /evaluates only Music albums/);
    assert.match(source, /api\.organizePreview\(\{ mode: 'enrich', scope: selectedScope \}\)/);
    assert.match(source, /mode === 'enrich' \? h\('p', \{ class: 'org-note', text: plan\.usage/, 'enrich review omits Refine');
    assert.doesNotMatch(source.match(/renderOrgPlan\(plan, 'enrich', \{[^}]*\}/)[0], /setup/);
});


test('accepted organization markers survive refresh and failed edits; reset clears after success only', async () => {
    const f = fixture({ organizeApply: async () => ({ changes: 1, affectedAssetKeys: ['track'], affectedGroupIds: ['album'] }) });
    const changed = item => {
        const classes = new Set(), labels = [];
        const card = { classList: { add: c => classes.add(c) }, querySelector: () => ({ append: e => labels.push(e.textContent) }) };
        f.context.paintOrganizationChange(card, item);
        return { classes, labels };
    };
    assert.deepEqual(changed({ key: 'track' }).labels, []);
    await f.context.organizeFolders({ scope: 'music' });
    await f.$('#orgAccept').onclick();
    assert.deepEqual(changed({ key: 'track' }).labels, [], 'preview never marks');
    await f.$('#orgAccept').onclick();
    assert.deepEqual(changed({ key: 'track' }).labels, ['Changed this session']);
    assert.equal(changed({ group: { id: 'album' } }).classes.has('organization-changed'), true);
    assert.deepEqual(changed({ key: 'unchanged' }).labels, []);
    assert.deepEqual(changed({ key: 'track' }).labels, ['Changed this session'], 'rerender retains marker');
    f.context.api.organizeApply = async () => { throw Error('failed'); };
    await f.reset.emit('click'); await f.$('#orgAccept').onclick();
    assert.deepEqual(changed({ key: 'track' }).labels, ['Changed this session']);
    f.context.api.organizeApply = async () => ({ changes: 1 });
    await f.$('#orgAccept').onclick();
    assert.deepEqual(changed({ key: 'track' }).labels, []);
    assert.equal(f.calls.some(c => c[0] === 'refresh-view'), true);
});


test('undo clears session feedback only after a successful mutation and a fresh renderer starts empty', async () => {
    const f = fixture({ groupEditChoices: async () => ({ canUndo: true, revision: 1 }), undoOrganization: async () => { throw Error('failed'); } });
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    f.context.clearOrganizationSelection = () => {};
    vm.runInNewContext(source.slice(source.indexOf('    async function undoGroupEdit()'), source.indexOf('    async function saveSectionEdit')), f.context);
    const labels = context => {
        const result = [];
        context.paintOrganizationChange({ classList: { add() {} }, querySelector: () => ({ append: e => result.push(e.textContent) }) }, { key: 'track' });
        return result;
    };
    f.context.acceptOrganizationResult({ affectedAssetKeys: ['track'] });
    f.context.acceptOrganizationResult({ affectedAssetKeys: ['other'] }, 'enrich');
    await f.context.undoGroupEdit();
    assert.deepEqual(labels(f.context), ['Changed this session']);
    assert.deepEqual(labels(fixture().context), []);
    f.context.api.undoOrganization = async () => {};
    await f.context.undoGroupEdit();
    assert.deepEqual(labels(f.context), []);
});
