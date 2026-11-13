const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const root = path.join(__dirname, '../plugin');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const dlg = html.slice(html.indexOf('<dialog id="settings"'), html.indexOf('</dialog>', html.indexOf('<dialog id="settings"')) + 9);
const count = (s, re) => (s.match(re) || []).length;

test('Chunk 38: the settings dialog is well formed and its footer is outside every page', () => {
    assert.strictEqual(count(dlg, /<div[\s>]/g), count(dlg, /<\/div>/g), 'div open/close');
    assert.strictEqual(count(dlg, /<section[\s>]/g), count(dlg, /<\/section>/g), 'section open/close');
    assert.strictEqual(count(dlg, /<details[\s>]/g), count(dlg, /<\/details>/g), 'details open/close');
    const lastPageEnd = dlg.lastIndexOf('</div>', dlg.indexOf('<footer>'));
    assert.ok(lastPageEnd > dlg.lastIndexOf('data-page='), 'footer comes after the last page');
    // Nothing between the last page and the footer except the closing wrappers.
    assert.match(dlg.slice(dlg.lastIndexOf('data-page='), dlg.indexOf('<footer>')), /^[\s\S]*<\/div>\s*<\/div>\s*<\/div>\s*$/);
});

test('Chunk 38: eight tabs, eight pages, same order', () => {
    const tabs = [...dlg.matchAll(/data-tab="([^"]+)"/g)].map(m => m[1]);
    const pages = [...dlg.matchAll(/data-page="([^"]+)"/g)].map(m => m[1]);
    assert.deepStrictEqual(tabs, ['sites', 'downloads', 'library', 'resolve', 'sound', 'ai', 'appearance', 'general']);
    assert.deepStrictEqual(pages, tabs);
});

test('Chunk 38: every setting name from before is still in the dialog', () => {
    const names = ['aiBudgetK', 'aiEngine', 'aiExtraTags', 'aiProvider', 'aiTagDetail', 'aiTagMinFiles', 'aiTagFolders', 'aiTagging', 'albumTracks', 'cleanConverted',
        'convertAudio', 'convertVideo', 'devMode', 'embedCovers', 'ffmpegPath', 'freesoundClientId', 'hideHelp', 'hoverKey', 'hoverPreviews',
        'imageQuality', 'keyReminder', 'movePlayhead', 'musicLayout', 'normalizeSounds', 'onlineCovers', 'partOnlyDownload',
        'reuseAnyQuality', 'sa.lra', 'sa.lufs', 'sa.peak', 'sa.silenceDb', 'sa.silenceMin', 'sa.truePeak', 'skipSilence', 'soundQuality',
        'textureQuality', 'tvInfo', 'videoQuality', 'youtubeAudioFormat', 'youtubeMaxMinutes', 'youtubeMode', 'youtubePlaylists', 'ytdlpPath'];
    const missing = names.filter(n => !dlg.includes(` name="${n}"`));
    assert.deepStrictEqual(missing, []);
    // lastfmKey moved into the JS-built key rows (it shares their layout), so check the renderer keeps it.
    assert.ok(fs.readFileSync(path.join(root, 'js/settings.js'), 'utf8').includes("keySetting: 'lastfmKey'"), 'lastfmKey key row');
    for (const id of ['aiProviderRow', 'aiCost', 'aiAskBox', 'ytdlpUpdate', 'aiEngineHint', 'aiSpendNote', 'folderOrganize', 'saveDirs', 'poolBins']) {
        assert.ok(dlg.includes(`id="${id}"`), `#${id}`);
    }
});

test('Chunk 38: no old page names left in user-facing text', () => {
    const files = ['index.html', 'js/app.js', 'js/settings.js', 'core/ai.js'].map(f => fs.readFileSync(path.join(root, f), 'utf8'));
    for (const text of files) {
        assert.doesNotMatch(text, /Settings (→|->|>) (Your folders|AI tagging)/);
        assert.doesNotMatch(text, /under Your folders/);
        assert.doesNotMatch(text, /AI tagging\)/);
    }
});

test('Chunk 74: AI connections follow everyday features and Settings offers retries', () => {
    const ai = dlg.slice(dlg.indexOf('data-page="ai"'), dlg.indexOf('data-page="general"'));
    const positions = ['<h3>Tagging', '<h3>Library organization', '<h3>Ask AI', '<section class="ai-conn">'].map(text => ai.indexOf(text));
    assert.ok(positions.every((position, i) => position >= 0 && (!i || position > positions[i - 1])));
    assert.match(ai, /AI connections at the bottom/);
    assert.doesNotMatch(ai, /connections above/);
    assert.match(ai, /Rebuild AI organization reconsiders/i);
    assert.match(ai, /id="folderScope"/);
    assert.match(ai, /id="folderOrganize"/);
});

test('Chunk 94: welcome dialog has non-submitting controls, six dots and one panel per step', () => {
    const w = html.slice(html.indexOf('<dialog id="welcomeDlg"'), html.indexOf('<dialog id="orgDlg"'));
    assert.match(w, /aria-labelledby="welcomeTitle"/);
    for (const id of ['welcomeBack', 'welcomeSkip', 'welcomeNext', 'welcomeUndo']) assert.match(w, new RegExp('<button[^>]*type="button"[^>]*id="' + id + '"'));
    for (const id of ['welcome', 'searching', 'sites', 'credits', 'folders', 'grouping', 'organizing', 'organize', 'ai', 'covers', 'tagging', 'ready']) assert.match(w, new RegExp('id="welcomeStep-' + id + '"'));
    assert.equal(count(w.slice(w.indexOf('id="welcomeDots"'), w.indexOf('</div>', w.indexOf('id="welcomeDots"'))), /<i><\/i>/g), 6);
    assert.match(html, /id="welcomeReplay"/);
});


function mockSetup(search, stored = new Map()) {
    const context = vm.createContext({
        window: {}, location: { search }, URL: { createObjectURL: () => 'blob:mock' }, URLSearchParams, Blob,
        localStorage: { getItem: key => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value) },
        setTimeout: callback => callback(), console,
    });
    vm.runInContext(fs.readFileSync(path.join(root, 'js/mock-api.js'), 'utf8'), context);
    return context.window.stockAPI;
}

test('Chunk 74: mock fresh/existing fixtures persist setup and folder registration across reload', async () => {
    const stored = new Map();
    const fresh = mockSetup('?setup=fresh', stored);
    assert.strictEqual((await fresh.state()).settings.librarySetup, 'pending');
    assert.strictEqual((await fresh.state()).settings.localFolders.length, 0);
    await fresh.saveSettings({ librarySetup: 'skipped' });
    await fresh.addLocalFolder();
    await fresh.addLocalFolder();
    const reloaded = (await mockSetup('?setup=fresh', stored).state()).settings;
    assert.strictEqual(reloaded.librarySetup, 'skipped');
    assert.strictEqual(reloaded.localFolders.length, 1);
    const existing = (await mockSetup('?setup=existing', stored).state()).settings;
    assert.strictEqual(existing.librarySetup, 'legacy');
    assert.strictEqual(existing.localFolders.length, 3);
    assert.strictEqual((await mockSetup('', stored).state()).settings.librarySetup, 'legacy');
});

test('Chunk 74: mock cancellation and failures leave setup retryable', async () => {
    const picker = mockSetup('?setup=fresh&setupPicker=cancel');
    assert.strictEqual((await picker.addLocalFolder()).librarySetup, 'pending');
    assert.strictEqual((await picker.state()).settings.localFolders.length, 0);
    const failed = mockSetup('?setup=fresh&setupReview=failed');
    await assert.rejects(failed.organizePreview({ mode: 'organize', scope: 'all' }), /Mock organization failed/);
    const cancelled = mockSetup('?setup=fresh&setupReview=cancelled');
    await assert.rejects(cancelled.organizePreview({ mode: 'organize', scope: 'all' }), /cancelled/);
    const saveFailed = mockSetup('?setup=fresh&setupSave=completed-failed');
    await saveFailed.saveSettings({ librarySetup: 'offered' });
    await assert.rejects(saveFailed.saveSettings({ librarySetup: 'completed' }), /Mock setup save failed/);
    assert.strictEqual((await saveFailed.state()).settings.librarySetup, 'offered');
});

test('Chunk 74: mock supplies recording status needed to open Settings', async () => {
    const status = await mockSetup('?setup=existing').diagnosticsStatus();
    assert.strictEqual(status.storageError, false);
    assert.strictEqual(typeof status.dir, 'string');
});

test('Chunk 74: mock accepted review can persist completion and duplicate pickers stay deduplicated', async () => {
    const stored = new Map();
    const api = mockSetup('?setup=fresh&setupReview=success&setupPicker=duplicate', stored);
    await api.addLocalFolder();
    await api.addLocalFolder();
    assert.strictEqual((await api.state()).settings.localFolders.length, 1);
    const preview = await api.organizePreview({ mode: 'organize', scope: 'all' });
    assert.strictEqual((await api.organizeApply({ picks: preview.proposals })).changes, 1);
    await api.saveSettings({ librarySetup: 'completed' });
    assert.strictEqual((await mockSetup('?setup=fresh', stored).state()).settings.librarySetup, 'completed');
});

test('help visibility follows saved developer override, default and independent Hide help', () => {
    const source = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const classes = new Set(); let syncs = 0;
    const context = vm.createContext({ state: { settings: {} },
        document: { documentElement: { classList: { toggle: (name, on) => on ? classes.add(name) : classes.delete(name) } } },
        window: { StockHelp: { sync: () => syncs++ } } });
    vm.runInContext(source.match(/    function devOn\(\) \{[^\n]+/)[0], context);
    const settingsSource = fs.readFileSync(path.join(root, 'js/settings.js'), 'utf8');
    vm.runInContext(settingsSource.slice(settingsSource.indexOf('    function paintHelp()'), settingsSource.indexOf('    // Live zoom factor')), context);
    for (const devDefault of [false, true]) for (const devMode of [undefined, false, true]) for (const hideHelp of [false, true]) {
        context.state.devDefault = devDefault;
        context.state.settings = { devMode, hideHelp };
        vm.runInContext('paintHelp()', context);
        assert.strictEqual(classes.has('dev-mode'), devMode ?? devDefault);
        assert.strictEqual(classes.has('hide-help'), hideHelp);
    }
    assert.strictEqual(syncs, 12, 'every saved visibility change synchronizes the current tooltip');
});

test('initial help paint sees developer default before any developer marker is exposed', async () => {
    const source = fs.readFileSync(path.join(root, 'js/app.js'), 'utf8');
    const start = source.indexOf('            const s = await api.state();', source.indexOf('    async function init()'));
    const end = source.indexOf('            for (const src', start);
    let firstPaint;
    const state = { settings: {} };
    const context = vm.createContext({ state, api: { state: async () => ({ settings: {}, sources: [], devDefault: true }) },
        paintAppearance: () => {}, paintHelp: () => { firstPaint = state.settings.devMode ?? !!state.devDefault; } });
    await vm.runInContext('(async () => {' + source.slice(start, end) + '})()', context);
    assert.strictEqual(firstPaint, true);
});

test('touched screens retain essential consent, costs and undo text with Hide help', () => {
    assert.match(html, /<span class="set-note" id="aiEngineHint">/);
    assert.match(html, /<p class="set-note">[^<]*AI is optional[^<]*Settings → AI/);
    assert.match(html, /<p class="set-note">[^<]*Cloud AI[^<]*charg/);
    assert.match(html, /<p class="set-note">[^<]*0 means no limit/);
    assert.match(html, /aria-label="Help: Library organization"/);
    assert.match(html, /direct confirmation/);
});

test('Chunk 84: Library page has three sections, an exclusion picker, and Backup buttons exist', () => {
    const lib = dlg.slice(dlg.indexOf('data-page="library"'), dlg.indexOf('data-page="resolve"'));
    assert.strictEqual(count(lib, /<section>/g), 4, 'folders, do not include, online lookups, already downloaded');
    for (const id of ['excludePick', 'setupExport', 'setupImport']) assert.ok(dlg.includes(`id="${id}"`), id);
});
