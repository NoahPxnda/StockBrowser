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
    const timers = new Set();
    const context = { $, h, document, api, devOn: () => true, state: { site: 'folders', kind },
        setInterval(fn) { timers.add(fn); return fn; }, clearInterval(fn) { timers.delete(fn); },
        openOrganizationSetup() {}, localStorage: { getItem: () => null, setItem() {} }, toast() {}, runSearch() {}, undoGroupEdit() {} };
    vm.runInNewContext(source.slice(source.indexOf('    // Session-only organization feedback'), source.indexOf('    function cardFor')), context);
    context.refreshManualView = async () => { calls.push(['refresh-view']); };
    vm.runInNewContext(source.slice(source.indexOf('    let orgBusy = false;'), source.indexOf('    // Metadata and older video-kind')), context);
    return { $, calls, scope, descendants, context, timers, reset: $('#organizationReset'), checkbox: () => descendants($('#orgBody')).find(e => e.tag === 'input' && e.type === 'checkbox') };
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
    f.context.renderOrgPlan(plan, 'enrich', { scope: 'music' });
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
    f.context.renderOrgPlan(plan, 'enrich', { scope: 'music' });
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

test('closing album review saves nothing; explicit rejection and reset use distinct actions and confirmation', async () => {
    const f = fixture(), plan = albumPlan();
    f.context.renderOrgPlan(plan, 'enrich', { scope: 'music' });
    await f.$('#orgCancel').emit('click');
    assert.equal(f.calls.filter(c => c[0] === 'apply').length, 0);
    f.context.renderOrgPlan(plan, 'enrich', { scope: 'music' });
    let nodes = f.descendants(f.$('#orgBody'));
    const rejection = nodes.find(n => n.attrs['aria-label'] === 'Source collection · rejection');
    rejection.value = 'reject-image'; await rejection.emit('change');
    await nodes.find(n => n.textContent === 'Save rejection').emit('click');
    assert.equal(f.calls.find(c => c[0] === 'apply')[1].picks[0].action, 'reject');
    const reset = fixture(); reset.context.renderOrgPlan(plan, 'enrich', { scope: 'music' });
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
    f.context.renderOrgPlan(plan, 'enrich', { scope: 'music' });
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

test('developer trial uses one experiment payload and regular reviews omit it', async () => {
    const f = fixture();
    await f.context.organizeFolders({ scope: 'music' });
    const nodes = f.descendants(f.$('#orgBody'));
    const experiment = nodes.find(e => e.tag === 'details' && e.class === 'org-experiments dev-only');
    assert.ok(experiment);
    assert.ok(!experiment.open, 'experiments start collapsed');
    const trial = nodes.find(e => e.textContent === 'Try 20 files');
    await trial.emit('click');
    await f.$('#orgAccept').emit('click');
    assert.deepEqual(JSON.parse(JSON.stringify(f.calls.find(c => c[0] === 'preview')[1].experiment)), { batchSize: 20, maxBatches: 1, globalReview: false });
    const regular = fixture();
    regular.context.devOn = () => false;
    await regular.context.organizeFolders({ scope: 'music' });
    assert.ok(regular.descendants(regular.$('#orgBody')).find(e => e.class === 'org-experiments dev-only').hidden);
    await regular.$('#orgAccept').emit('click');
    assert.equal(regular.calls.find(c => c[0] === 'preview')[1].experiment, undefined);
});

test('partial zero-suggestion coverage names failed and remaining files', () => {
    const f = fixture();
    const note = vm.runInNewContext('orgCoverage', f.context)({ completedBatches: 1, totalBatches: 5, processedFiles: 20, totalFiles: 100, remainingFiles: 80,
        failedFiles: 40, failedBatches: 2, unreadableStop: true, partialReason: 'unreadable-responses', globalReview: 'partial' });
    assert.match(note.textContent, /two consecutive unreadable/i);
    assert.match(note.textContent, /20 of 100 files/);
    assert.match(note.textContent, /80 files.*not reviewed/i);
    assert.match(note.textContent, /40.*failed/);
});

test('activity distinguishes response receipt and evidence-based failure categories', () => {
    const f = fixture();
    const logLine = vm.runInNewContext('orgLogLine', f.context);
    assert.match(logLine({ event: 'organize.batch', batch: 1, kind: 'music', ms: 10 }), /Response received/);
    for (const [reason, text] of [['empty-response', /empty response/], ['output-limit', /output limit reached/], ['refusal', /provider refusal/], ['invalid-format', /invalid response format.*unknown/]]) {
        assert.match(logLine({ event: 'organize.reply', batch: 1, why: 'unreadable', reason }), text);
    }
});

test('experiment input errors recover and setup organization keeps ordinary defaults', async () => {
    const f = fixture();
    await f.context.organizeFolders({ scope: 'music' });
    const size = f.descendants(f.$('#orgBody')).find(e => e.attrs['aria-label'] === 'Files per batch');
    size.value = '20.5'; await size.emit('input');
    assert.equal(f.$('#orgAccept').disabled, true);
    size.value = '40'; await size.emit('input');
    assert.equal(f.$('#orgAccept').disabled, false);
    await f.context.organizeFolders({ scope: 'music', setup: true });
    assert.ok(f.descendants(f.$('#orgBody')).find(e => e.class === 'org-experiments dev-only').hidden);
    await f.$('#orgAccept').emit('click');
    assert.equal(f.calls.find(c => c[0] === 'preview')[1].experiment, undefined);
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

test('review shows live inline logs, switches language without another request and stops polling after completion', async () => {
    let progress;
    const pending = deferred(), rows = [{ t: '2000-01-01T00:00:00Z', event: 'organize.reply', batch: 99, count: 9 }];
    const f = fixture({ onOrganizeProgress(fn) { progress = fn; }, organizeLog: async () => rows });
    await f.context.organizeFolders({ scope: 'music' });
    const run = f.context.orgStep('Reviewing organization…', () => pending.promise, () => {});
    progress({ label: 'Groups: music (batch 2 of 5)', step: 2, steps: 5 });
    rows.push({ t: new Date().toISOString(), event: 'organize.reply', batch: 2, why: 'parsed', count: 3 });
    await flush();
    for (const poll of f.timers) await poll();
    assert.equal(f.$('#orgActivity').hidden, false);
    assert.match(f.$('#orgActivityText').textContent, /Reviewing music groups.*batch 2 of 5/);
    assert.match(f.$('#orgActivityText').textContent, /Batch 2: read 3 suggestions/);
    assert.doesNotMatch(f.$('#orgActivityText').textContent, /(?:batch|Batch) 99/);
    f.$('#orgLogMode').value = 'raw';
    await f.$('#orgLogMode').emit('change');
    assert.match(f.$('#orgActivityText').textContent, /organize.reply  batch=2 why=parsed count=3/);
    pending.resolve({});
    await run;
    assert.equal(f.timers.size, 0);
    assert.match(f.$('#orgActivityText').textContent, /organize.reply/);
    await f.context.organizeFolders({ scope: 'music' });
    assert.equal(f.$('#orgActivity').hidden, true, 'a new setup hides the previous run');
});

test('regular users have no inline log, stop control or log polling', async () => {
    let reads = 0;
    const f = fixture({ organizeLog: async () => { reads++; return []; } });
    f.context.devOn = () => false;
    await f.context.organizeFolders({ scope: 'music' });
    const pending = deferred();
    const run = f.context.orgStep('Reviewing organization…', () => pending.promise, () => {}, true);
    assert.equal(f.$('#orgActivity').hidden, true);
    assert.equal(f.$('#orgStopHere').hidden, true);
    assert.equal(f.timers.size, 0);
    pending.resolve({});
    await run;
    assert.equal(reads, 0);
});

test('dev stop disables repeated clicks and leaves the review open; closing stops log polling', async () => {
    let stops = 0;
    const f = fixture({ organizeStopHere: async () => { stops++; return true; }, organizeLog: async () => [] });
    await f.context.organizeFolders({ scope: 'music' });
    const pending = deferred();
    const run = f.context.orgStep('Reviewing organization…', () => pending.promise, () => {}, true);
    const stop = f.$('#orgStopHere');
    assert.equal(stop.hidden, false);
    await Promise.all([stop.onclick(), stop.onclick()]);
    assert.equal(stops, 1);
    assert.equal(stop.disabled, true);
    assert.equal(f.$('#orgDlg').open, true);
    assert.match(f.$('#orgActivityText').textContent, /Stopping after the current batch/);
    await f.$('#orgCancel').emit('click');
    for (const poll of f.timers) await poll();
    assert.equal(f.timers.size, 0);
    pending.resolve({});
    await run;
});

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
    assert.match(source, /api\.organizePreview\(\{ mode: 'enrich', scope: selectedScope, \.\.\.\(options\.target/);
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
