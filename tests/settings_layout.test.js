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

test('Chunk 38: seven tabs, seven pages, same order', () => {
    const tabs = [...dlg.matchAll(/data-tab="([^"]+)"/g)].map(m => m[1]);
    const pages = [...dlg.matchAll(/data-page="([^"]+)"/g)].map(m => m[1]);
    assert.deepStrictEqual(tabs, ['sites', 'downloads', 'library', 'resolve', 'sound', 'ai', 'general']);
    assert.deepStrictEqual(pages, tabs);
});

test('Chunk 38: every setting name from before is still in the dialog', () => {
    const names = ['aiBudgetK', 'aiEngine', 'aiExtraTags', 'aiProvider', 'aiTagDetail', 'aiTagFolders', 'aiTagging', 'albumTracks', 'cleanConverted',
        'convertAudio', 'convertVideo', 'devMode', 'embedCovers', 'ffmpegPath', 'freesoundClientId', 'hideHelp', 'hoverKey', 'hoverPreviews',
        'imageQuality', 'keyReminder', 'lastfmKey', 'movePlayhead', 'musicLayout', 'normalizeSounds', 'onlineCovers', 'partOnlyDownload',
        'reuseAnyQuality', 'sa.lra', 'sa.lufs', 'sa.peak', 'sa.silenceDb', 'sa.silenceMin', 'sa.truePeak', 'skipSilence', 'soundQuality',
        'textureQuality', 'tvInfo', 'videoQuality', 'youtubeAudioFormat', 'youtubeMaxMinutes', 'youtubeMode', 'youtubePlaylists', 'ytdlpPath'];
    const missing = names.filter(n => !dlg.includes(` name="${n}"`));
    assert.deepStrictEqual(missing, []);
    for (const id of ['aiProviderRow', 'aiCost', 'aiAskBox', 'ytdlpUpdate', 'aiEngineHint', 'aiSpendNote', 'folderOrganize', 'saveDirs', 'poolBins']) {
        assert.ok(dlg.includes(`id="${id}"`), `#${id}`);
    }
});

test('Chunk 38: no old page names left in user-facing text', () => {
    const files = ['index.html', 'js/app.js', 'core/ai.js'].map(f => fs.readFileSync(path.join(root, f), 'utf8'));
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
    assert.match(ai, /retry or rebuild/i);
    assert.match(ai, /id="folderScope"/);
    assert.match(ai, /id="folderOrganize"/);
});

test('Chunk 74: optional library setup has labelled, non-submitting controls', () => {
    const setup = html.slice(html.indexOf('<dialog id="librarySetupDlg"'), html.indexOf('<dialog id="orgDlg"'));
    assert.match(setup, /class="settings org-dlg" aria-labelledby="librarySetupTitle"/);
    assert.match(setup, /id="librarySetupTitle"/);
    assert.match(setup, /id="librarySetupFolders"/);
    for (const id of ['librarySetupAdd', 'librarySetupReview', 'librarySetupSkip', 'librarySetupClose']) {
        assert.match(setup, new RegExp(`<button[^>]*type="button"[^>]*id="${id}"`));
    }
    assert.match(setup, /files stay in place/i);
    assert.match(setup, /AI is optional/);
    assert.match(setup, /Settings → AI/);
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
