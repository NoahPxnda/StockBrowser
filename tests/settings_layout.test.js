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
    const lastPageEnd = dlg.lastIndexOf('</main>', dlg.indexOf('<footer>'));
    assert.ok(lastPageEnd > dlg.lastIndexOf('data-page='), 'footer comes after the last page');
    // Nothing between the last page and the footer except the closing wrappers.
    assert.match(dlg.slice(dlg.lastIndexOf('data-page='), dlg.indexOf('<footer>')), /^[\s\S]*<\/main>\s*<\/div>\s*<\/div>\s*$/);
    assert.equal(count(dlg, /<main[\s>]/g), 11);
    assert.equal(count(dlg, /<\/main>/g), 11);
    assert.doesNotMatch(dlg, /class="(?:set-row|set-page|set-body|site-row|keyrow|ai-card)\b/);
    assert.match(html, /href="css\/settings.css"/);
});

test('Eleven destinations (Appearance hidden behind a developer switch), Organization page removed', () => {
    const tabs = [...dlg.matchAll(/data-tab="([^"]+)"/g)].map(m => m[1]);
    const pages = [...dlg.matchAll(/data-page="([^"]+)"/g)].map(m => m[1]);
    assert.deepStrictEqual(tabs, ['general', 'sites', 'search', 'browsing', 'downloads', 'library', 'resolve', 'ai', 'shortcuts', 'developer', 'appearance']);
    assert.deepStrictEqual([...pages].sort(), [...tabs].sort());
});

test('Chunk 144: existing controls have their inventoried destinations', () => {
    const pages = Object.fromEntries([...dlg.matchAll(/data-page="([^"]+)"([\s\S]*?)(?=data-page=|<footer>)/g)].map(m => [m[1], m[2]]));
    const expected = {
        general: ['uiScale', 'hideHelp', 'updateChecks'],
        browsing: ['hoverKey', 'hoverPreviews', 'gifAutoplay', 'textureTab', 'illustrationTab', 'musicCoverTitles', 'showUngroupedBelow', 'levelPreviews', 'compressVolume', 'skipSilence', 'sa.silenceDb', 'sa.silenceMin'],
        sites: ['freesoundClientId', 'shutterstockSubscription', 'shutterstockSandbox'],
        ai: ['aiProvider', 'aiBudgetK'],
        downloads: ['videoQuality', 'imageQuality', 'textureQuality', 'soundQuality', 'youtubeMode', 'ytdlpPath', 'normalizeSounds', 'sa.lufs', 'sa.truePeak', 'sa.lra', 'sa.peak', 'convertVideo', 'convertAudio', 'convertSaveTo', 'cleanConverted', 'ffmpegPath'],
        library: ['tvInfo', 'onlineCovers', 'albumOnlineMatching', 'aiTagging', 'aiEngine', 'aiTagDetail', 'aiTagMinFiles', 'aiTagFolders', 'aiExtraTags', 'autoFileNew'],
        resolve: ['movePlayhead', 'creditsStyle', 'openWithResolve', 'quitWithResolve'],
        appearance: ['accent', 'panelTone', 'tagsOnCards', 'showUngroupedPanel', 'musicLayout', 'albumTracks', 'playheadStyle'],
        developer: ['devMode'],
    };
    for (const [page, names] of Object.entries(expected)) for (const name of names) {
        assert.ok(pages[page].includes(`name="${name}"`), `${page}/${name}`);
        assert.equal(count(dlg, new RegExp(`name="${name.replace('.', '\\.')}"`, 'g')), 1, `${name} has one owner`);
    }
    assert.match(pages.downloads, /id="saveDirs"/);
    assert.match(pages.downloads, /id="knownList"/);
    assert.match(pages.resolve, /id="poolBins"/);
    assert.match(pages.library, /id="healthOpen"/);
    assert.match(pages.shortcuts, /id="shortcutList"/);
});

test('Chunk 38: every setting name from before is still in the dialog', () => {
    const names = ['tagsOnCards', 'aiBudgetK', 'aiEngine', 'aiExtraTags', 'aiProvider', 'aiTagDetail', 'aiTagMinFiles', 'aiTagFolders', 'aiTagging', 'albumTracks', 'cleanConverted',
        'convertAudio', 'convertSaveTo', 'convertVideo', 'devMode', 'embedCovers', 'ffmpegPath', 'freesoundClientId', 'hideHelp', 'hoverKey', 'hoverPreviews',
        'imageQuality', 'keyReminder', 'movePlayhead', 'musicLayout', 'normalizeSounds', 'onlineCovers', 'partOnlyDownload',
        'reuseAnyQuality', 'shortAudioSoundSeconds', 'sa.lra', 'sa.lufs', 'sa.peak', 'sa.silenceDb', 'sa.silenceMin', 'sa.truePeak', 'skipSilence', 'soundQuality',
        'textureQuality', 'tvInfo', 'videoQuality', 'youtubeAudioFormat', 'youtubeMaxMinutes', 'youtubeMode', 'youtubePlaylists', 'ytdlpPath'];
    const missing = names.filter(n => !dlg.includes(` name="${n}"`));
    assert.deepStrictEqual(missing, []);
    // lastfmKey moved into the JS-built key rows (it shares their layout), so check the renderer keeps it.
    assert.ok(fs.readFileSync(path.join(root, 'js/settings.js'), 'utf8').includes("keySetting: 'lastfmKey'"), 'lastfmKey key row');
    for (const id of ['aiProviderRow', 'aiCost', 'ytdlpUpdate', 'aiEngineHint', 'aiSpendNote', 'folderOrganize', 'saveDirs', 'poolBins']) {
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

test('Chunk 144: AI setup and tagging keep their own destinations and actions', () => {
    const sites = dlg.slice(dlg.indexOf('data-page="ai"'), dlg.indexOf('data-page="developer"'));
    const org = dlg.slice(dlg.indexOf('data-page="library"'), dlg.indexOf('data-page="resolve"'));
    assert.ok(!dlg.includes('data-page="organization"'));
    for (const id of ['aiConnList', 'aiProvider', 'aiSpendNote']) assert.ok(sites.includes(`id="${id}"`), id);
    for (const id of ['folderOrganize', 'aiCost', 'aiPause', 'aiRetagAll']) assert.ok(org.includes(`id="${id}"`), id);
    for (const id of ['folderOrganizeAdvanced', 'folderUndoOrganize']) assert.ok(!dlg.includes(`id="${id}"`), id);
    assert.match(org, /name="aiTagFolders"/);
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

test('174: browser fixture accepts per-pool guide choices and retains a recoverable start', async () => {
    const api = mockSetup('');
    const initial = await api.librarySetupInfo();
    assert.ok(initial.roots.length > 0);
    const selected = { mode: 'guided', pools: { image: { roots: [initial.roots[0].id], jobs: ['tags'], future: false, organisation: {}, tagging: {} } } };
    const info = await api.librarySetupInfo(selected);
    const run = await api.librarySetupStart({ ...selected, authorization: info.authorization });
    assert.equal(run.choices.mode, 'guided');
    assert.deepEqual(JSON.parse(JSON.stringify(run.divisions)), ['image']);
    assert.equal(run.job, 'tags');
    assert.equal((await api.librarySetupPause()).state, 'paused');
});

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
    const start = source.indexOf('            const [s, collections] = await Promise.all', source.indexOf('    async function init()'));
    const end = source.indexOf('            for (const src', start);
    let firstPaint;
    const state = { settings: {} };
    const context = vm.createContext({ state, api: { state: async () => ({ settings: {}, sources: [], devDefault: true }), collections: async () => [] },
        paintAppearance: () => {}, startupMark: () => {}, paintHelp: () => { firstPaint = state.settings.devMode ?? !!state.devDefault; } });
    await vm.runInContext('(async () => {' + source.slice(start, end) + '})()', context);
    assert.strictEqual(firstPaint, true);
});

test('touched screens retain essential consent, costs and undo text with Hide help', () => {
    assert.match(html, /id="aiEngineHint"/);
    assert.match(html, /<p[^>]*>[^<]*Cloud AI[^<]*cost money/);
    assert.match(html, /<p[^>]*>[^<]*0 means no limit/);
    assert.match(html, /aria-label="Help: Library organization"/);
});

test('Chunk 84: Library page has eight sections, an exclusion picker, and Backup buttons exist', () => {
    const lib = dlg.slice(dlg.indexOf('data-page="library"'), dlg.indexOf('data-page="resolve"'));
    assert.strictEqual(count(lib, /<section class="group">/g), 8, 'storage, folders, excluded folders, online lookups, library tools, library setup, tagging, AI assistance');
    for (const id of ['excludePick', 'setupExport', 'setupImport']) assert.ok(dlg.includes(`id="${id}"`), id);
});

test('chunk 209: editView and editContents fall back to defaults', () => {
    const os = require('os');
    const { Settings, DEFAULTS } = require('../plugin/core/settings');
    assert.strictEqual(DEFAULTS.editView, 'grid');
    assert.deepStrictEqual(DEFAULTS.editContents, {});
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sb209-')), 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ editView: 'bogus', editContents: { music: 'names', video: 'huge', sfx: 3 } }));
    const s = new Settings(file);
    assert.strictEqual(s.get('editView'), 'grid');
    assert.deepStrictEqual(s.get('editContents'), { music: 'names' });
    s.update({ editView: 'row', editContents: 'x' });
    assert.strictEqual(s.get('editView'), 'row');
    assert.deepStrictEqual(s.get('editContents'), {});
    s.update({ editView: 'nope', editContents: { video: 'thumbs' } });
    assert.strictEqual(s.get('editView'), 'grid');
    assert.deepStrictEqual(s.get('editContents'), { video: 'thumbs' });
});

test('chunk 219: Appearance link is hidden until the developer switch, and the nav order is fixed', () => {
    const nav = dlg.slice(dlg.indexOf('id="setTabs"'), dlg.indexOf('</nav>'));
    assert.match(nav, /<button[^>]*data-tab="appearance"[^>]*\bhidden\b|<button[^>]*\bhidden\b[^>]*data-tab="appearance"/);
    for (const tab of ['general', 'sites', 'search', 'ai']) assert.doesNotMatch(nav, new RegExp(`data-tab="${tab}"[^>]*\bhidden\b`));
    const src = fs.readFileSync(path.join(root, 'js/settings.js'), 'utf8');
    assert.match(src, /name === 'appearance' && !state\.settings\.showAppearancePage/, 'a hidden Appearance page cannot be opened');
    assert.match(src, /appearance\.hidden = !state\.settings\.showAppearancePage/, 'the nav link follows the switch');
});

test('chunk 247: General holds the app rows and Browsing the look and preview rows', () => {
    const page = (a, b) => dlg.slice(dlg.indexOf(`<main data-page="${a}"`), dlg.indexOf(`<main data-page="${b}"`));
    const general = page('general', 'sites'), browsing = page('browsing', 'downloads'), downloads = page('downloads', 'library');
    for (const id of ['setupExport', 'setupImport', 'versionText', 'updateCheck', 'updateState', 'helpBtn', 'uninstallBtn']) {
        assert.ok(general.includes(`id="${id}"`), id);
        assert.equal(count(dlg, new RegExp(`id="${id}"`, 'g')), 1, `${id} once`);
    }
    for (const name of ['textureTab', 'illustrationTab', 'musicCoverTitles']) assert.ok(browsing.includes(`data-seg="${name}"`), name);
    assert.match(browsing, /<details[^>]*id="silenceSettings"[\s\S]*?name="sa\.silenceDb"/);
    for (const id of ['saveDirs', 'knownList', 'ytdlpState', 'ytdlpUpdate', 'ffmpegState', 'soundReset']) assert.ok(downloads.includes(`id="${id}"`), id);
    assert.match(general, /<h3>About and updates<\/h3>/);
    assert.match(downloads, /<h3>Processing<\/h3>/);
});

test('chunk 247: grouped navigation, page dropdown groups and the retired Sound page', () => {
    const nav = dlg.slice(dlg.indexOf('id="setTabs"'), dlg.indexOf('</nav>'));
    assert.deepStrictEqual([...nav.matchAll(/<h2>([^<]+)<\/h2>/g)].map(m => m[1]), ['Finding media', 'Your files', 'Controls']);
    assert.deepStrictEqual([...dlg.matchAll(/<optgroup label="([^"]+)"/g)].map(m => m[1]), ['Finding media', 'Your files', 'Controls']);
    assert.match(fs.readFileSync(path.join(root, 'js/settings.js'), 'utf8'), /sound: 'browsing'/);
});
