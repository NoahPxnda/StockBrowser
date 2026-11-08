const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../plugin/js/app.js'), 'utf8');

function fixture(saved = 'pending') {
    const document = { activeElement: null };
    class Element {
        constructor(tag, attrs = {}, children = []) {
            this.tag = tag; this.children = children.flat().filter(Boolean); this.listeners = {}; this.style = {};
            Object.assign(this, attrs); this.textContent = attrs.text || ''; this.value = attrs.value || '';
        }
        append(...children) { this.children.push(...children.filter(Boolean)); }
        prepend(...children) { this.children.unshift(...children); }
        replaceChildren(...children) { this.children = []; this.append(...children); }
        insertBefore(child, next) { this.children.splice(this.children.indexOf(next), 0, child); }
        addEventListener(name, fn) { this.listeners[name] = fn; }
        emit(name) { return (this.listeners[name] || this['on' + name])?.({ preventDefault() {} }); }
        showModal() { this.open = true; }
        close() { this.open = false; return this.emit('close'); }
        focus() { document.activeElement = this; }
    }
    const elements = new Map();
    const $ = id => { if (!elements.has(id)) elements.set(id, new Element('div')); return elements.get(id); };
    const calls = [];
    const state = { settings: { librarySetup: saved, localFolders: [] }, site: 'folders' };
    let persisted = saved, failSave = '', failApply = false, failPreview = false, picker = null;
    const api = {
        saveSettings: async patch => { calls.push(['save', patch.librarySetup]); if (patch.librarySetup === failSave) throw Error('disk full'); persisted = patch.librarySetup; return { ...state.settings, ...patch }; },
        addLocalFolder: async () => { calls.push(['picker']); return { ...state.settings, localFolders: picker ? [picker] : state.settings.localFolders }; },
        organizeInfo: async () => ({ rules: {} }), onOrganizeProgress() {}, organizeCancel: async () => {},
        organizePreview: async () => { calls.push(['preview']); if (failPreview) throw Error('preview failed'); return { id: 'p', proposals: [{ id: 'one', name: 'Album', status: 'changed' }] }; },
        organizeApply: async () => { calls.push(['apply']); if (failApply) throw Error('apply failed'); return { changes: 1 }; },
        groupEditChoices: async () => ({ canUndo: true }),
    };
    const context = { $, document, state, api, h: (tag, attrs, ...children) => new Element(tag, attrs, children),
        toast: (...args) => calls.push(['toast', ...args]), paintFolders() {}, syncControls() {}, runSearch() {}, undoGroupEdit() {},
        localStorage: { getItem: () => null, setItem() {} } };
    vm.createContext(context);
    vm.runInContext(source.slice(source.indexOf('    async function addFolder()'), source.indexOf('    async function setFolderType')), context);
    vm.runInContext(source.slice(source.indexOf('    // Optional first-use library setup.'), source.indexOf('    // Cover editor:')), context);
    return { $, state, calls, context, saved: () => persisted, failSave: value => failSave = value,
        failApply: value => failApply = value, failPreview: value => failPreview = value, picker: value => picker = value,
        offer: () => vm.runInContext('offerLibrarySetup()', context) };
}

test('fresh setup offers once, picker cancellation stays open, registration requires no AI, Skip survives restart', async () => {
    const f = fixture();
    await f.offer();
    assert.equal(f.saved(), 'offered');
    assert.equal(f.$('#librarySetupDlg').open, true);
    assert.equal(f.calls.filter(c => c[0] === 'preview').length, 0);
    await f.$('#librarySetupAdd').emit('click');
    assert.equal(f.$('#librarySetupDlg').open, true);
    f.picker('D:/Sample music');
    await f.$('#librarySetupAdd').emit('click');
    assert.deepEqual(f.state.settings.localFolders, ['D:/Sample music']);
    assert.equal(f.$('#librarySetupFolders').children.length, 1);
    await f.$('#librarySetupSkip').emit('click');
    assert.equal(f.saved(), 'skipped');
    const restart = fixture(f.saved());
    await restart.offer();
    assert.ok(!restart.$('#librarySetupDlg').open);
});

test('Escape dismisses setup and restores focus; failed preview does not complete setup', async () => {
    const f = fixture();
    const opener = f.$('#opener'); opener.focus();
    await f.offer();
    await f.$('#librarySetupDlg').emit('cancel');
    assert.equal(f.saved(), 'skipped');
    assert.equal(f.context.document.activeElement, opener);
    const failed = fixture(); await failed.offer(); failed.failPreview(true);
    await failed.$('#librarySetupReview').emit('click');
    await failed.$('#orgAccept').onclick();
    assert.equal(failed.saved(), 'offered');
    assert.equal(failed.calls.filter(c => c[0] === 'apply').length, 0);
});

test('old installations and offered state suppress setup; persistence failure prevents opening', async () => {
    for (const saved of ['legacy', 'offered', 'completed', 'skipped']) {
        const f = fixture(saved); await f.offer(); assert.ok(!f.$('#librarySetupDlg').open);
    }
    const f = fixture(); f.failSave('offered'); await f.offer();
    assert.ok(!f.$('#librarySetupDlg').open);
    assert.equal(f.saved(), 'pending');
});

test('setup review completes only after accepted organization; completion save failure retains undo', async () => {
    for (const failure of ['', 'apply', 'completion']) {
        const f = fixture(); await f.offer();
        await f.$('#librarySetupReview').emit('click');
        assert.ok(!f.$('#librarySetupDlg').open);
        assert.equal(f.saved(), 'offered');
        if (failure === 'apply') f.failApply(true);
        if (failure === 'completion') f.failSave('completed');
        await f.$('#orgAccept').onclick();
        await f.$('#orgAccept').onclick();
        assert.equal(f.saved(), failure ? 'offered' : 'completed');
        if (failure === 'completion') {
            assert.ok(f.calls.some(c => c[0] === 'toast' && /saved.*setup|setup.*saved/i.test(c[1])));
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(f.$('#organizationUndo').disabled, false);
        }
    }
});

test('abandoned setup review remains offered and Settings retry does not complete it', async () => {
    const f = fixture(); await f.offer(); await f.$('#librarySetupReview').emit('click');
    await f.$('#orgCancel').emit('click');
    assert.equal(f.saved(), 'offered');
    await f.$('#folderOrganize').emit('click');
    f.$('#folderScope').value = 'all';
    // Reopen to pick the explicit Settings scope.
    await f.$('#folderOrganize').emit('click');
    await f.$('#orgAccept').onclick(); await f.$('#orgAccept').onclick();
    assert.equal(f.saved(), 'offered');
});
