const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { tempDir } = require('./helpers');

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
    assert.equal(count(dlg, /<main[\s>]/g), 10);
    assert.equal(count(dlg, /<\/main>/g), 10);
    assert.doesNotMatch(dlg, /class="(?:set-row|set-page|set-body|site-row|keyrow|ai-card)\b/);
    assert.match(html, /href="css\/settings.css"/);
});

test('Settings sections do not reuse the media card class (it brings a grab cursor and blocks text selection)', () => {
    const js = fs.readFileSync(path.join(root, 'js/settings.js'), 'utf8');
    for (const source of [dlg, js]) assert.doesNotMatch(source, /class="(?:[^"]* )?card(?: [^"]*)?"/);
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'css/settings.css'), 'utf8'), /\.card(?![\w-])/);
});

test('Search results stack the location under the setting name, and site descriptions wrap instead of being cut', () => {
    const js = fs.readFileSync(path.join(root, 'js/settings.js'), 'utf8');
    const css = fs.readFileSync(path.join(root, 'css/settings.css'), 'utf8');
    assert.match(js, /h\('button', \{ type: 'button', class: 'result', role: 'option'/);
    assert.match(css, /\.settings-matches \.result \{[^}]*flex-direction:\s*column/);
    const rules = [...css.matchAll(/^#settings[^{,]*\.provider-description \{([^}]*)\}/gm)];
    assert.ok(rules.length);
    for (const [, body] of rules) assert.doesNotMatch(body, /nowrap|ellipsis/);
});

test('Ten destinations (Appearance hidden behind a developer switch), Organization page removed', () => {
    const tabs = [...dlg.matchAll(/data-tab="([^"]+)"/g)].map(m => m[1]);
    const pages = [...dlg.matchAll(/data-page="([^"]+)"/g)].map(m => m[1]);
    assert.deepStrictEqual(tabs, ['general', 'sites', 'search', 'browsing', 'downloads', 'places', 'library', 'shortcuts', 'developer', 'appearance']);
    assert.deepStrictEqual([...pages].sort(), [...tabs].sort());
});

test('Chunk 144: existing controls have their inventoried destinations', () => {
    const pages = Object.fromEntries([...dlg.matchAll(/data-page="([^"]+)"([\s\S]*?)(?=data-page=|<footer>)/g)].map(m => [m[1], m[2]]));
    const expected = {
        general: ['uiScale', 'hideHelp', 'updateChecks'],
        browsing: ['hoverKey', 'hoverPreviews', 'gifAutoplay', 'textureTab', 'illustrationTab', 'musicCoverTitles', 'showUngroupedBelow', 'autoLoadMore', 'levelPreviews', 'compressVolume', 'skipSilence', 'sa.silenceDb', 'sa.silenceMin'],
        sites: ['freesoundClientId', 'shutterstockSubscription', 'shutterstockSandbox'],
        downloads: ['videoQuality', 'imageQuality', 'textureQuality', 'soundQuality', 'copySiteTags', 'youtubeMode', 'ytdlpCookies', 'ytdlpPath', 'normalizeSounds', 'sa.lufs', 'sa.truePeak', 'sa.lra', 'sa.peak', 'convertVideo', 'convertAudio', 'convertSaveTo', 'cleanConverted', 'ffmpegPath'],
        library: ['onlineCovers'],
        places: ['movePlayhead', 'creditsStyle', 'openWithResolve', 'quitWithResolve'],
        appearance: ['accent', 'panelTone', 'tagsOnCards', 'showUngroupedPanel', 'musicLayout', 'albumTracks', 'playheadStyle'],
        developer: ['devMode', 'showAppearancePage'],
    };
    for (const [page, names] of Object.entries(expected)) for (const name of names) {
        assert.ok(pages[page].includes(`name="${name}"`), `${page}/${name}`);
        assert.equal(count(dlg, new RegExp(`name="${name.replace('.', '\\.')}"`, 'g')), 1, `${name} has one owner`);
    }
    const ids = {
        places: ['libraryStorage', 'saveDirs', 'binsProject', 'binsProjectText', 'binsCurrent', 'poolBins'],
        library: ['folderList', 'freesoundNote', 'folderRescan', 'folderAdd', 'excludeList', 'excludeInput', 'excludeAdd', 'excludePick', 'healthOpen', 'dupOpen'],
        developer: ['devRecording', 'devLogOpen', 'devReportOpen', 'folderSiteToggle', 'knownList', 'knownAdd', 'devResetOpen'],
    };
    for (const [page, list] of Object.entries(ids)) for (const id of list) {
        assert.ok(pages[page].includes(`id="${id}"`), `${page}/#${id}`);
        assert.equal(count(dlg, new RegExp(`id="${id}"`, 'g')), 1, `#${id} once`);
    }
    assert.match(pages.shortcuts, /id="shortcutList"/);
});

test('Chunk 38: every setting name from before is still in the dialog', () => {
    const names = ['tagsOnCards', 'copySiteTags', 'albumTracks', 'cleanConverted',
        'convertAudio', 'convertSaveTo', 'convertVideo', 'devMode', 'embedCovers', 'ffmpegPath', 'freesoundClientId', 'hideHelp', 'hoverKey', 'hoverPreviews',
        'imageQuality', 'keyReminder', 'movePlayhead', 'musicLayout', 'normalizeSounds', 'onlineCovers', 'partOnlyDownload',
        'reuseAnyQuality', 'shortAudioSoundSeconds', 'sa.lra', 'sa.lufs', 'sa.peak', 'sa.silenceDb', 'sa.silenceMin', 'sa.truePeak', 'skipSilence', 'openWithResolve', 'quitWithResolve', 'creditsStyle', 'showAppearancePage', 'soundQuality',
        'textureQuality', 'videoQuality', 'youtubeAudioFormat', 'youtubeMaxMinutes', 'youtubeMode', 'youtubePlaylists', 'ytdlpCookies', 'ytdlpPath'];
    const missing = names.filter(n => !dlg.includes(` name="${n}"`));
    assert.deepStrictEqual(missing, []);
    assert.deepStrictEqual(names.filter(n => dlg.split(` name="${n}"`).length !== 2), [], 'each setting has exactly one control');
    for (const id of ['ytdlpUpdate', 'saveDirs', 'poolBins']) {
        assert.ok(dlg.includes(`id="${id}"`), `#${id}`);
    }
});

test('Chunk 38: no old page names left in user-facing text', () => {
    const files = ['index.html', 'js/app.js', 'js/settings.js'].map(f => fs.readFileSync(path.join(root, f), 'utf8'));
    for (const text of files) {
        assert.doesNotMatch(text, /Settings (→|->|>) (Your folders|AI tagging)/);
        assert.doesNotMatch(text, /under Your folders/);
        assert.doesNotMatch(text, /AI tagging\)/);
    }
    const core = fs.readdirSync(path.join(root, 'core')).filter(f => f.endsWith('.js')).map(f => 'core/' + f);
    for (const file of ['index.html', 'js/app.js', 'js/settings.js', ...core]) {
        const text = fs.readFileSync(path.join(root, file), 'utf8');
        assert.doesNotMatch(text, /Settings (→|->|>) (AI(?! and tagging)|Resolve\b)/, file);
        assert.doesNotMatch(text, /Sites (and|&) [Kk]eys (→|->|>) AI/, file);
    }
});

test('chunk 248: retired page names open the page that now holds their content', () => {
    const src = fs.readFileSync(path.join(root, 'js/settings.js'), 'utf8');
    const alias = vm.runInNewContext('(' + src.match(/const SET_PAGE_ALIAS = (\{[^}]*\})/)[1] + ')');
    assert.deepStrictEqual({ ...alias }, { files: 'places', resolve: 'places', folders: 'library', youtube: 'downloads', sound: 'browsing' });
});

test('automatic organisation is vaulted: no AI page and no control for its settings', () => {
    assert.ok(!dlg.includes('data-page="organization"') && !dlg.includes('data-page="ai"'));
    for (const name of ['autoFileNew', 'tvInfo', 'albumOnlineMatching', 'aiTagging', 'aiEngine', 'aiProvider']) assert.ok(!dlg.includes(`name="${name}"`), name);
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

test('Chunk 74: mock supplies recording status needed to open Settings', async () => {
    const status = await mockSetup('').diagnosticsStatus();
    assert.strictEqual(status.storageError, false);
    assert.strictEqual(typeof status.dir, 'string');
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

test('chunk 248: the redrawn pages use the prototype cards, and Backup buttons exist', () => {
    const cards = {
        places: ['Folders on your computer', 'Bins in DaVinci Resolve', 'In Resolve'],
        library: ['Folders in your Library', 'Album covers', 'Maintenance'],
        developer: ['Diagnostics', 'Hidden features', 'Already downloaded', 'Reset'],
    };
    for (const [name, heads] of Object.entries(cards)) {
        const start = dlg.indexOf(`<main data-page="${name}" class="redrawn"`);
        assert.ok(start >= 0, name);
        const page = dlg.slice(start, dlg.indexOf('</main>', start));
        assert.match(page, /<p class="page-sub">/, name);
        assert.deepStrictEqual([...page.matchAll(/<h3>([^<]+?)(?: <span|<\/h3>)/g)].map(m => m[1]), heads, name);
    }
    for (const id of ['excludePick', 'setupExport', 'setupImport']) assert.ok(dlg.includes(`id="${id}"`), id);
});

test('chunk 209: editView and editContents fall back to defaults', () => {
    const os = require('os');
    const { Settings, DEFAULTS } = require('../plugin/core/settings');
    assert.strictEqual(DEFAULTS.editView, 'grid');
    assert.deepStrictEqual(DEFAULTS.editContents, {});
    const file = path.join(tempDir('sb209-'), 'settings.json');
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
    for (const tab of ['general', 'sites', 'search']) assert.doesNotMatch(nav, new RegExp(`data-tab="${tab}"[^>]*\bhidden\b`));
    const src = fs.readFileSync(path.join(root, 'js/settings.js'), 'utf8');
    assert.match(src, /name === 'appearance' && !state\.settings\.showAppearancePage/, 'a hidden Appearance page cannot be opened');
    assert.match(src, /appearance\.hidden = !state\.settings\.showAppearancePage/, 'the nav link follows the switch');
});

test('chunk 247: General holds the app rows and Browsing the look and preview rows', () => {
    const page = (a, b) => dlg.slice(dlg.indexOf(`<main data-page="${a}"`), dlg.indexOf(`<main data-page="${b}"`));
    const general = page('general', 'sites'), browsing = page('browsing', 'downloads'), downloads = page('downloads', 'places');
    for (const id of ['setupExport', 'setupImport', 'versionText', 'updateCheck', 'updateState', 'helpBtn', 'uninstallBtn']) {
        assert.ok(general.includes(`id="${id}"`), id);
        assert.equal(count(dlg, new RegExp(`id="${id}"`, 'g')), 1, `${id} once`);
    }
    for (const name of ['textureTab', 'illustrationTab', 'musicCoverTitles']) assert.ok(browsing.includes(`data-seg="${name}"`), name);
    assert.match(browsing, /<details[^>]*id="silenceSettings"[\s\S]*?name="sa\.silenceDb"/);
    for (const id of ['ytdlpState', 'ytdlpUpdate', 'ffmpegState', 'soundReset']) assert.ok(downloads.includes(`id="${id}"`), id);
    assert.match(downloads, /id="ytdlpInstall"[^\n]*id="ytdlpUpdate"[^\n]*id="ytdlpState"/);
    assert.match(downloads, /id="ffmpegInstall"[^\n]*id="ffmpegState"/);
    assert.match(general, /<h3>About and updates<\/h3>/);
    assert.match(downloads, /<h3>Processing<\/h3>/);
});

test('chunk 247: grouped navigation, page dropdown groups and the retired Sound page', () => {
    const nav = dlg.slice(dlg.indexOf('id="setTabs"'), dlg.indexOf('</nav>'));
    assert.deepStrictEqual([...nav.matchAll(/<h2>([^<]+)<\/h2>/g)].map(m => m[1]), ['Finding media', 'Your files', 'Controls']);
    assert.deepStrictEqual([...dlg.matchAll(/<optgroup label="([^"]+)"/g)].map(m => m[1]), ['Finding media', 'Your files', 'Controls']);
    assert.match(fs.readFileSync(path.join(root, 'js/settings.js'), 'utf8'), /sound: 'browsing'/);
});
