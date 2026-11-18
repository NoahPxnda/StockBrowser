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
            Object.assign(this, attrs); this.textContent = attrs.text || ''; this.value = attrs.value == null ? '' : String(attrs.value);
            this.append(...children);
            if (attrs.onclick) this.listeners.click = attrs.onclick;
        }
        append(...children) { this.children.push(...children.filter(c => c != null)); }
        prepend(...children) { this.children.unshift(...children); }
        replaceChildren(...children) { this.children = []; this.append(...children); }
        insertBefore(child, next) { this.children.splice(this.children.indexOf(next), 0, child); }
        addEventListener(name, fn) { this.listeners[name] = fn; }
        async emit(name) { return (this.listeners[name] || this['on' + name])?.({ preventDefault() {} }); }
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
    const timers = new Set();
    const context = { $, h, document, api, StockNeedsLook: require('../plugin/core/needslook'), devOn: () => true, state: { site: 'folders', kind },
        setupUI: { progress: value => calls.push(['setup-progress', value]) },
        setInterval(fn) { timers.add(fn); return fn; }, clearInterval(fn) { timers.delete(fn); },
        openOrganizationSetup() {}, localStorage: { getItem: () => null, setItem() {} }, toast() {}, runSearch() {}, undoGroupEdit() {} };
    vm.runInNewContext(source.slice(source.indexOf('    // Session-only organization feedback'), source.indexOf('    function cardFor')), context);
    context.refreshManualView = async () => { calls.push(['refresh-view']); };
    vm.runInNewContext(source.slice(source.indexOf('    // Album decisions render inside'), source.indexOf('    // Metadata and older video-kind')), context);
    const surface = () => ({ body: $('#orgBody'), accept: $('#orgAccept'), reject: $('#orgReject'), extra: [], close: () => calls.push(['close-review']) });
    return { $, calls, descendants, context, timers, surface };
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve; const promise = new Promise(yes => { resolve = yes; }); return { promise, resolve }; };

const albumPlan = () => ({ id: 'album-plan', proposals: [{ id: 'unit', type: 'album-review', name: 'Source collection', searchState: 'completed',
    files: Array.from({ length: 21 }, (_, i) => ({ key: 'a' + i, name: 'Track ' + (i + 1) + '.mp3' })), unmeasured: [], decisions: [],
    resets: [{ token: 'reset-identity', label: 'albumIdentity' }], rejections: [{ token: 'reject-image', label: 'Reject this image' }],
    candidates: [1, 2].map(n => ({ token: 'edition-' + n, source: 'musicbrainz', title: 'Recognized Album', date: '200' + n, country: 'JP', releaseId: 'release-' + n,
        supported: Array.from({ length: 16 }, (_, i) => ({ key: 'a' + i, name: 'Track ' + (i + 1) + '.mp3' })),
        unsupported: Array.from({ length: 5 }, (_, i) => ({ key: 'a' + (i + 16), name: 'Track ' + (i + 17) + '.mp3' })), missingEvidence: [], credits: [], artworkState: 'completed',
        artwork: [{ token: 'picture-' + n, releaseId: 'release-' + n, imageId: '42', thumb: 'data:image/png;base64,fixture', types: ['Blu-ray'], comment: 'Packaging', rejected: false }] })) }] });

test('album dialog starts with no edition, fields or artwork selected and emits exact split payload', async () => {
    const f = fixture(), plan = albumPlan();
    f.context.renderAlbumReview(plan, { scope: 'music' }, f.surface());
    let nodes = f.descendants(f.$('#orgBody'));
    assert.ok(nodes.filter(n => n.type === 'radio').every(n => !n.checked));
    assert.equal(f.$('#orgAccept').disabled, true);
    await nodes.find(n => n.type === 'radio' && n.value === 'edition-2').emit('change');
    nodes = f.descendants(f.$('#orgBody'));
    assert.ok(nodes.find(n => n.textContent === 'Exact affected files (16)'));
    assert.ok(nodes.find(n => n.textContent === 'Unsupported / kept in source collection (5)'));
    const identity = nodes.find(n => n.attrs['aria-label'] === 'Source collection · identity');
    identity.checked = true; await identity.emit('change');
    const split = nodes.find(n => n.tag === 'label' && n.children.includes('Split the entire supported subset into a new album; keep leftovers here')).children[0];
    split.checked = true; await split.emit('change');
    await f.$('#orgAccept').emit('click');
    assert.deepEqual(JSON.parse(JSON.stringify(f.calls.find(c => c[0] === 'apply')[1])), { id: 'album-plan', picks: [{ id: 'unit', action: 'accept', candidateToken: 'edition-2', split: true, fields: ['identity'] }] });
});

test('album artwork confirmation is bound to a displayed image and resets on image or edition change', async () => {
    const f = fixture(), plan = albumPlan();
    f.context.renderAlbumReview(plan, { scope: 'music' }, f.surface());
    let nodes = f.descendants(f.$('#orgBody'));
    await nodes.find(n => n.type === 'radio').emit('change');
    nodes = f.descendants(f.$('#orgBody'));
    const picture = nodes.find(n => n.attrs['aria-label'] === 'Source collection · picture');
    picture.value = 'picture-1'; await picture.emit('change');
    nodes = f.descendants(f.$('#orgBody'));
    const label = nodes.find(n => n.tag === 'label' && n.children.includes('I viewed this exact picture and confirm it is suitable album art'));
    const confirmation = label.children[0];
    assert.equal(confirmation.checked, false);
    assert.equal(confirmation.disabled, true);
    await nodes.find(n => n.tag === 'img').emit('load');
    assert.equal(confirmation.disabled, false);
    confirmation.checked = true;
    await nodes.find(n => n.type === 'radio' && n.value === 'edition-2').emit('change');
    assert.equal(confirmation.checked, false);
});

test('explicit rejection and reset use distinct actions and confirmation', async () => {
    const f = fixture(), plan = albumPlan();
    f.context.renderAlbumReview(plan, { scope: 'music' }, f.surface());
    let nodes = f.descendants(f.$('#orgBody'));
    const rejection = nodes.find(n => n.attrs['aria-label'] === 'Source collection · rejection');
    rejection.value = 'reject-image'; await rejection.emit('change');
    await nodes.find(n => n.textContent === 'Save rejection').emit('click');
    assert.equal(f.calls.find(c => c[0] === 'apply')[1].picks[0].action, 'reject');
    const reset = fixture(); reset.context.renderAlbumReview(plan, { scope: 'music' }, reset.surface());
    nodes = reset.descendants(reset.$('#orgBody'));
    const button = nodes.find(n => n.textContent === 'Reset selected personal album decisions');
    const checkbox = nodes.find(n => n.tag === 'label' && n.children.includes('albumIdentity')).children[0];
    checkbox.checked = true; await checkbox.emit('change'); assert.equal(button.disabled, true);
    const confirm = nodes.find(n => n.tag === 'label' && n.children.some(c => typeof c === 'string' && c.startsWith('Confirm selected scope.'))).children[0];
    confirm.checked = true; await confirm.emit('change'); assert.equal(button.disabled, false);
    await button.emit('click');
    assert.deepEqual(JSON.parse(JSON.stringify(reset.calls.find(c => c[0] === 'apply')[1].picks[0])), { id: 'unit', action: 'reset-decisions', resetTokens: ['reset-identity'], confirmReset: true });
});

test('incomplete album search is separate from empty completed search and retryable apply failure keeps selections', async () => {
    const f = fixture({ organizeApply: async () => { throw Error('protected placement'); } });
    const plan = albumPlan(); plan.proposals[0].searchState = 'incomplete'; plan.proposals[0].rejections = [];
    f.context.renderAlbumReview(plan, { scope: 'music' }, f.surface());
    let nodes = f.descendants(f.$('#orgBody'));
    assert.ok(nodes.find(n => n.textContent.includes('Incomplete / not analyzed')));
    assert.ok(!nodes.find(n => n.textContent === 'Save rejection'));
    await nodes.find(n => n.type === 'radio').emit('change');
    nodes = f.descendants(f.$('#orgBody'));
    const box = nodes.find(n => n.attrs['aria-label'] === 'Source collection · identity'); box.checked = true; await box.emit('change');
    await f.$('#orgAccept').emit('click');
    assert.ok(f.descendants(f.$('#orgBody')).find(n => n.textContent === 'Nothing saved: protected placement'));
    assert.equal(box.checked, true);
});


test('mock organizer fixtures provide deterministic capped, partial, and failed diagnostics', async () => {
    const mock = scenario => {
        const context = { window: {}, location: { search: '?organizer=' + scenario }, URLSearchParams,
            URL: { createObjectURL: () => 'blob:fixture' }, Blob, localStorage: { getItem: () => null, setItem() {} }, setTimeout: fn => fn() };
        vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../plugin/js/mock-api.js'), 'utf8'), context);
        return context.window.stockAPI;
    };
    const api = mock('partial'), events = [];
    api.onOrganizeProgress(p => events.push(p));
    const trial = await api.organizePreview({ scope: 'music', experiment: { batchSize: 20, maxBatches: 1, globalReview: false } });
    assert.equal(trial.coverage.processedFiles, 20);
    assert.equal(trial.coverage.partialReason, 'batch-cap');
    const partial = await api.organizePreview({ scope: 'music' });
    assert.equal(partial.coverage.partialReason, 'unreadable-responses');
    assert.equal(partial.coverage.failedBatches, 2);
    assert.equal(events[0].phaseName, 'preparation');
    assert.equal(events.at(-1).phaseName, 'validation');
    assert.equal((await api.organizeLog()).filter(r => r.why === 'unreadable').length, 2);
    await assert.rejects(mock('failed').organizePreview({ scope: 'music' }), /two consecutive/);
});


test('accepted organization markers appear only for accepted results and survive rerenders', () => {
    const f = fixture();
    const changed = item => {
        const classes = new Set(), labels = [];
        const card = { classList: { add: c => classes.add(c) }, querySelector: () => ({ append: e => labels.push(e.textContent) }) };
        f.context.paintOrganizationChange(card, item);
        return { classes, labels };
    };
    assert.deepEqual(changed({ key: 'track' }).labels, []);
    f.context.acceptOrganizationResult({ changes: 1, affectedAssetKeys: ['track'], affectedGroupIds: ['album'] });
    assert.deepEqual(changed({ key: 'track' }).labels, ['Changed this session']);
    assert.equal(changed({ group: { id: 'album' } }).classes.has('organization-changed'), true);
    assert.deepEqual(changed({ key: 'unchanged' }).labels, []);
    assert.deepEqual(changed({ key: 'track' }).labels, ['Changed this session'], 'rerender retains marker');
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

test('Needs a look pill count matches flagged groups, Looks right clears the badge, manual groups never get one', () => {
    const NL = require('../plugin/core/needslook');
    const { LibraryOrganization } = require('../plugin/core/libraryorganization');
    const folders = require('../plugin/core/sources/folders');
    const { tempDir } = require('./helpers');
    const dir = tempDir(), root = path.join(dir, 'music');
    const album = (title, evidence) => {
        const full = path.join(root, title, 'a.mp3');
        fs.mkdirSync(path.dirname(full), { recursive: true }); fs.writeFileSync(full, title);
        const file = { path: full, top: root, root, name: 'a.mp3', rel: `${title}/a.mp3`, kind: 'audio' };
        return { type: 'album', title, artist: 'A', kind: 'audio', dir: path.dirname(full), top: root, files: [file], evidence };
    };
    const groups = [album('One', { level: 'medium', reasons: ['folder-name'] }), album('Two', { level: 'medium', reasons: ['single-file'] }), album('Three', { level: 'high', reasons: ['album-tag'] })];
    const values = { localFolders: [root], folderTypes: { [root]: 'music' }, groupOverrides: {}, coverOverrides: {} };
    const settings = { get: k => values[k], update: p => Object.assign(values, p) };
    const org = new LibraryOrganization({ file: path.join(dir, 'organization.json'), downloads: () => [] });
    const refresh = () => org.refresh(groups.flatMap(g => g.files), settings, groups, f => folders.asset(f, 'music'));
    const flagged = () => refresh().groups.filter(g => g.needsLook);
    const h = (tag, attrs, ...kids) => ({ tag, ...attrs, kids });
    refresh();
    assert.equal(NL.count(org.overview(), 'music'), 2);
    assert.equal(flagged().length, NL.count(org.overview(), 'music'));
    const [one, two] = flagged();
    assert.match(NL.badge(h, one).title, /folder name/i);
    assert.equal(NL.badge(h, refresh().groups.find(g => !g.needsLook)), null);
    org.confirm(one.id, org.doc.revision);
    assert.equal(NL.badge(h, refresh().groups.find(g => g.id === one.id)), null);
    assert.equal(NL.count(org.overview(), 'music'), 1);
    org.change(s => { s.groups.find(g => g.id === two.id).label = { value: 'Mine', origin: 'manual' }; });
    assert.equal(NL.badge(h, refresh().groups.find(g => g.id === two.id)), null);
    assert.equal(NL.count(org.overview(), 'music'), 0);
    assert.equal(NL.count(org.overview(), 'video'), 0);
});
