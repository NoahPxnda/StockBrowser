const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const O = require('../plugin/core/convertopts');

test('defaults: only the fields a profile uses, Original size and rate', () => {
    assert.deepEqual(O.normalize('mp4'), { res: 'orig', fps: 0, crf: 18 });
    assert.deepEqual(O.normalize('dnxhr', undefined), { res: 'orig', fps: 0 });
    assert.deepEqual(O.normalize('wav', {}), { rate: 48000, bits: 24 });
});

test('supplied settings are kept; a field the profile does not have is rejected', () => {
    assert.deepEqual(O.normalize('mp4', { res: '720', fps: 30, crf: 23 }), { res: '720', fps: 30, crf: 23 });
    assert.deepEqual(O.normalize('wav', { rate: 96000, bits: 16 }), { rate: 96000, bits: 16 });
    assert.throws(() => O.normalize('dnxhr', { crf: 16 }), /crf/);
    assert.throws(() => O.normalize('wav', { res: '720' }), /res/);
});

test('malformed settings are rejected, never passed on', () => {
    assert.throws(() => O.normalize('mp4', { crf: 5 }), /crf/);
    assert.throws(() => O.normalize('mp4', { res: '4k' }), /res/);
    assert.throws(() => O.normalize('mp4', { fps: '30; rm' }), /fps/);
    assert.throws(() => O.normalize('wav', { bits: 32 }), /bits/);
    assert.throws(() => O.normalize('mp4', 'fast'), /settings/);
    assert.throws(() => O.normalize('nope', {}), /profile/);
});

test('dialog: the form shows only the fields of the chosen format; audio-only offers only WAV', () => {
    assert.deepEqual(O.fieldsFor('mp4'), ['res', 'fps', 'crf']);
    assert.deepEqual(O.fieldsFor('prores'), ['res', 'fps']);
    assert.deepEqual(O.fieldsFor('wav'), ['rate', 'bits']);
    assert.deepEqual(O.formatsFor('audio').map(f => f[0]), ['wav']);
    assert.deepEqual(O.formatsFor('video').map(f => f[0]), ['dnxhr', 'prores', 'mp4']);
});

test('dialog markup: the convert dialog, Cancel does nothing', () => {
    const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
    const app = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    assert.match(html, /<dialog id="convertDlg"/);
    assert.match(html, /core\/convertopts\.js/);
    // submit is the only place the dialog calls the API
    const dlg = app.slice(app.indexOf('function openConvertDialog'), app.indexOf('function openAddMenu'));
    assert.equal((dlg.match(/doAction\(/g) || []).length, 1);
    assert.match(html, /id="convertGo">Convert and add</);
});

test('dialog labels: segments drop the bracketed detail', () => {
    assert.equal(O.shortLabel('1080p (no upscaling)'), '1080p');
    assert.equal(O.shortLabel('Standard (CRF 18)'), 'Standard');
    assert.equal(O.shortLabel('DNxHR HQ (.mov)'), 'DNxHR HQ');
    assert.equal(O.shortLabel('48 kHz'), '48 kHz');
});

test('opening Convert to pauses the player and silences card previews before showing the dialog', () => {
    const app = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const open = app.slice(app.indexOf('function openConvertDialog'), app.indexOf('dlg.showModal()', app.indexOf('function openConvertDialog')));
    assert.match(open, /stopHover\(\)/);
    assert.match(open, /player\.pausePlayback\(\)/);
});

test('dialog output line follows the Save next to the original switch', () => {
    assert.equal(O.outputLine({ saveTo: 'library', title: 'Neon street', format: 'mp4' }), 'Converted / Neon street.mp4');
    assert.equal(O.outputLine({ saveTo: 'beside', title: 'Neon street', format: 'prores', folder: 'Rain' }), 'Rain / Neon street.mov');
    assert.equal(O.outputLine({ saveTo: 'beside', title: 'Whoosh', format: 'wav' }), 'Next to the original / Whoosh.wav');
});

test('Convert to stages destination until submit and discards edits on Cancel or Escape', async () => {
    const app = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const source = app.slice(app.indexOf('function canConvert('), app.indexOf('function openAddMenu('));
    const saved = { convertSaveTo: 'library' };
    const state = { settings: { ...saved } };
    const events = [];
    const dialog = { showModal() { this.open = true; }, close() { this.open = false; } };
    const controls = { '#convertDlg': dialog, '#convertBody': { replaceChildren(...rows) { this.rows = rows; } },
        '#convertGo': {}, '#convertCancel': {}, '#convertForm': {}, '#convertKind': {} };
    const h = (tag, props, ...children) => ({ ...props, children: children.filter(Boolean) });
    const api = { async saveSettings(patch) {
        events.push('save');
        await Promise.resolve();
        Object.assign(saved, patch);
    } };
    const noop = () => {};
    const open = require('node:vm').runInNewContext(source + '\nopenConvertDialog', {
        StockConvertOpts: O, state, api, h, $: id => controls[id], SITE_LABEL: {}, hasSound: () => true,
        document: { getElementById: () => null }, icon: noop, stopHover: noop, player: { pausePlayback: noop },
        doAction: (action, key, opts) => events.push([action, key, saved.convertSaveTo, opts.convert, opts.convertOptions.crf]),
        toast: message => events.push(message),
    });
    function find(predicate, nodes = controls['#convertBody'].rows) {
        for (const node of nodes) {
            const match = predicate(node) ? node : find(predicate, node.children);
            if (match) return match;
        }
    }
    const toggle = () => find(n => n.role === 'switch');
    const submit = () => controls['#convertForm'].onsubmit({ preventDefault: noop });
    const edit = () => {
        open({ kind: 'video', title: 'Rain', key: 'clip' }, () => ({}));
        assert.equal(toggle()['aria-checked'], 'false');
        assert.equal(find(n => n['data-value'] === 'dnxhr')['aria-checked'], 'true');
        toggle().onclick();
        find(n => n['data-value'] === 'mp4').onclick();
        find(n => n['data-value'] === '23').onclick();
        assert.equal(toggle()['aria-checked'], 'true');
        assert.ok(find(n => n.text === 'Next to the original / Rain.mp4'));
        assert.equal(state.settings.convertSaveTo, 'library');
    };
    edit();
    controls['#convertCancel'].onclick();
    assert.equal(dialog.open, false);
    edit();
    dialog.oncancel?.({ preventDefault: noop });
    dialog.close(); // Native Escape closes a dialog without submitting its form.
    await Promise.resolve();
    assert.deepEqual(events, []);
    assert.equal(saved.convertSaveTo, 'library');
    edit();
    await submit();
    assert.deepEqual(events, ['save', ['add', 'clip', 'beside', 'mp4', 23]]);
    assert.equal(state.settings.convertSaveTo, 'beside');

    open({ kind: 'audio', title: 'Sound' }, () => ({}));
    assert.equal(toggle()['aria-checked'], 'true');
    toggle().onclick();
    api.saveSettings = async () => { throw new Error('Save failed'); };
    await submit();
    assert.equal(state.settings.convertSaveTo, 'beside');
    assert.deepEqual(events.slice(2), ['Save failed']);
});
