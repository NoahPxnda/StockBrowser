const test = require('node:test');
const { fakeApi } = require('./helpers');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require('node:path').join(__dirname, '../plugin/js/app.js'), 'utf8');
const settingsSource = fs.readFileSync(require('node:path').join(__dirname, '../plugin/js/settings.js'), 'utf8');
const Welcome = require('../plugin/js/welcome.js');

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
        select() {}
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
        onAutoFiled() {}, organizeApply: async () => { calls.push(['apply']); if (failApply) throw Error('apply failed'); return { changes: 1 }; },
        groupEditChoices: async () => ({ canUndo: true }), toolStatus: async () => ({}),
        organizationOverview: async () => ({ revision: 'r1', canUndo: true, organized: 2, ungrouped: 0, divisions: { video: [], music: [{ key: 'g1', id: 'g1', name: 'Album', folder: '~/Music', files: [{ key: 'a', name: 'a.mp3' }], more: 0 }, { key: 'g2', id: 'g2', name: 'Other', folder: '', files: [{ key: 'b', name: 'b.mp3' }], more: 0 }], sfx: [] } }),
        editGroups: async e => { calls.push(['edit', e.action, e.keys[0], e.targetId || e.label]); }, undoOrganization: async rev => { calls.push(['undo', rev]); },
    };
    const context = { $, document, Welcome, paintWelcomeSites() {}, paintWelcomeChips() {}, paintWelcomeChoice() {}, paintWelcomeAi() {}, paintWelcomeLastfm() {}, paintWelcomeTagging() {}, runWelcomeTagDemo() {}, ui: { welcomeChoice: 'folders', welcomeTools: {}, aiPending: false, aiSwapped: false }, AiTagger: { settingsChanged() {} }, runWelcomeDemo() {}, stopWelcomeDemo() {}, state, api, h: (tag, attrs, ...children) => new Element(tag, attrs, children),
        toast: (...args) => calls.push(['toast', ...args]), goScope() {}, paintFolders() {}, syncControls() {}, runSearch() {}, undoGroupEdit() {},
        localStorage: { getItem: () => null, setItem() {} } };
    vm.createContext(context);
    vm.runInContext(settingsSource.slice(settingsSource.indexOf('    async function addFolder()'), settingsSource.indexOf('    async function setFolderType')), context);
    vm.runInContext(source.slice(source.indexOf('    // Welcome flow: shown once'), source.indexOf('    // Metadata and older video-kind')), context);
    return { $, state, calls, context, saved: () => persisted, failSave: value => failSave = value,
        failApply: value => failApply = value, failPreview: value => failPreview = value, picker: value => picker = value,
        offer: () => vm.runInContext('offerWelcome()', context), replay: () => vm.runInContext('openWelcome(true)', context),
        choose: value => vm.runInContext(`ui.welcomeChoice = '${value}'`, context),
        next: async n => { for (let i = 0; i < n; i++) await $('#welcomeNext').emit('click'); } };
}

test('fresh setup offers once, picker cancellation stays open, registration requires no AI, Skip survives restart', async () => {
    const f = fixture();
    await f.offer();
    assert.equal(f.saved(), 'offered');
    assert.equal(f.$('#welcomeDlg').open, true);
    assert.equal(f.calls.filter(c => c[0] === 'preview').length, 0);
    await f.$('#welcomeAddFolder').emit('click');
    assert.equal(f.$('#welcomeDlg').open, true);
    f.picker('D:/Sample music');
    await f.$('#welcomeAddFolder').emit('click');
    assert.deepEqual(f.state.settings.localFolders, ['D:/Sample music']);
    assert.equal(f.$('#welcomeFolders').children.length, 1);
    await f.$('#welcomeSkip').emit('click');
    assert.equal(f.saved(), 'skipped');
    const restart = fixture(f.saved());
    await restart.offer();
    assert.ok(!restart.$('#welcomeDlg').open);
});

test('Escape dismisses setup and restores focus; failed preview does not complete setup', async () => {
    const f = fixture();
    const opener = f.$('#opener'); opener.focus();
    await f.offer();
    await f.$('#welcomeDlg').emit('cancel');
    assert.equal(f.saved(), 'skipped');
    assert.equal(f.context.document.activeElement, opener);
    const failed = fixture(); await failed.offer(); failed.failPreview(true);
    failed.choose('ai'); await failed.next(10);
    assert.equal(failed.saved(), 'offered');
    assert.equal(failed.calls.filter(c => c[0] === 'apply').length, 0);
});

test('old installations and offered state suppress setup; persistence failure prevents opening', async () => {
    for (const saved of ['legacy', 'offered', 'completed', 'skipped']) {
        const f = fixture(saved); await f.offer(); assert.ok(!f.$('#welcomeDlg').open);
    }
    const f = fixture(); f.failSave('offered'); await f.offer();
    assert.ok(!f.$('#welcomeDlg').open);
    assert.equal(f.saved(), 'pending');
});

test('setup review completes only after accepted organization; completion save failure retains undo', async () => {
    for (const failure of ['', 'apply', 'completion']) {
        const f = fixture(); await f.offer();
        f.choose('ai'); await f.next(10);
        assert.equal(f.$('#welcomeNext').textContent, 'Accept (1)');
        assert.equal(f.saved(), 'offered');
        if (failure === 'apply') f.failApply(true);
        if (failure === 'completion') f.failSave('completed');
        await f.next(1);
        assert.equal(f.saved(), failure === 'completion' || failure === 'apply' ? 'offered' : 'completed');
        if (failure === 'completion') {
            assert.ok(f.calls.some(c => c[0] === 'toast' && /saved.*setup|setup.*saved/i.test(c[1])));
            await new Promise(resolve => setImmediate(resolve));
            assert.equal(f.$('#organizationUndo').disabled, false);
        }
    }
});

test('abandoned setup review remains offered and Settings retry does not complete it', async () => {
    const f = fixture(); await f.offer(); f.choose('ai'); await f.next(9);
    await f.$('#welcomeBack').emit('click');
    assert.equal(f.saved(), 'offered');
    await f.$('#folderOrganize').emit('click');
    f.$('#folderScope').value = 'all';
    // Reopen to pick the explicit Settings scope.
    await f.$('#folderOrganize').emit('click');
    await f.$('#orgAccept').onclick(); await f.$('#orgAccept').onclick();
    assert.equal(f.saved(), 'offered');
});

test('finishing the last step saves completed once and closes; Back never goes below the first step', async () => {
    const f = fixture(); await f.offer();
    await f.$('#welcomeBack').emit('click');
    await f.next(11); // the folders path skips the AI step
    assert.equal(f.$('#welcomeDlg').open, true);
    assert.equal(f.saved(), 'offered');
    await f.next(1);
    assert.equal(f.saved(), 'completed');
    assert.ok(!f.$('#welcomeDlg').open);
});

test('completion save failure still closes the flow and tells the user', async () => {
    const f = fixture(); await f.offer(); f.failSave('completed');
    await f.next(Welcome.STEPS.length);
    assert.ok(!f.$('#welcomeDlg').open);
    assert.equal(f.saved(), 'offered');
    assert.ok(f.calls.some(c => c[0] === 'toast' && /could not save/i.test(c[1])));
});

test('replay opens for any saved state, saves no librarySetup, and still lets folders be added', async () => {
    for (const saved of ['completed', 'skipped', 'legacy']) {
        const f = fixture(saved); await f.replay();
        assert.equal(f.$('#welcomeDlg').open, true);
        f.picker('D:/Replay'); await f.$('#welcomeAddFolder').emit('click');
        assert.deepEqual(f.state.settings.localFolders, ['D:/Replay']);
        await f.$('#welcomeSkip').emit('click');
        assert.ok(!f.$('#welcomeDlg').open);
        await f.replay(); await f.next(Welcome.STEPS.length);
        assert.ok(!f.$('#welcomeDlg').open);
        assert.equal(f.calls.filter(c => c[0] === 'save').length, 0);
        assert.equal(f.saved(), saved);
    }
});

test('first organization: AI runs preview, accepts, edits and undoes; folders skip the run; replay changes nothing', async () => {
    const ai = fixture(); await ai.offer(); ai.choose('ai'); await ai.next(9);
    assert.equal(ai.$('#welcomeNext').textContent, 'Start organizing');
    assert.equal(ai.calls.filter(c => c[0] === 'preview').length, 0);
    await ai.next(1);
    assert.equal(ai.calls.filter(c => c[0] === 'preview').length, 1);
    assert.equal(ai.$('#welcomeNext').textContent, 'Accept (1)');
    await ai.next(1);
    assert.deepEqual(ai.calls.filter(c => c[0] === 'apply').length, 1);
    assert.equal(ai.saved(), 'completed');
    assert.equal(ai.$('#welcomeNext').textContent, 'Continue');
    assert.equal(ai.$('#welcomeMiniGroups').children.length, 2);
    // rename and move are real group edits
    ai.$('#welcomeMiniGroups').children[0].children[0].children[1].onclick({ stopPropagation() {} });
    const input = ai.$('#welcomeMiniGroups').children[0].children[0].children[0];
    input.value = 'Renamed'; await input.listeners.keydown({ key: 'Enter' });
    assert.deepEqual(ai.calls.find(c => c[0] === 'edit'), ['edit', 'rename', 'g1', 'Renamed']);
    const chip = ai.$('#welcomeMiniGroups').children[0].children.at(-1).children[0];
    await chip.onclick({ stopPropagation() {} });
    await ai.$('#welcomeMiniGroups').children[1].emit('click');
    assert.deepEqual(ai.calls.filter(c => c[0] === 'edit').at(-1), ['edit', 'move', 'a', 'g2']);
    await ai.$('#welcomeUndo').emit('click');
    assert.deepEqual(ai.calls.find(c => c[0] === 'undo'), ['undo', 'r1']);

    const folders = fixture(); await folders.offer(); folders.choose('folders'); await folders.next(8);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(folders.$('#welcomeNext').textContent, 'Continue');
    assert.equal(folders.calls.filter(c => c[0] === 'preview').length, 0);
    assert.equal(folders.$('#welcomeMiniGroups').children.length, 2);

    const replay = fixture('completed'); await replay.replay(); replay.choose('ai'); await replay.next(9);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(replay.$('#welcomeNext').textContent, 'Continue');
    assert.equal(replay.calls.filter(c => ['preview', 'apply', 'edit', 'save'].includes(c[0])).length, 0);
});
