const test = require('node:test');
const assert = require('node:assert');
const { buildSetup, readSetup, LOCAL_ONLY } = require('../plugin/core/setupfile');
const { DEFAULTS } = require('../plugin/core/settings');

const all = () => ({ ...DEFAULTS, coverrKey: 'P', freesoundToken: { access_token: 'x' }, freesoundClientId: 'c',
    shutterstockSubscription: 's', klipyCustomer: 'anon', ytdlpCookies: 'firefox', localFolders: ['D:/A'], scanExclude: ['Samples'] });
const SECRETS = ['coverrKey', 'freesoundToken', 'freesoundClientId', 'shutterstockSubscription'];

test('Chunk 84: export without keys drops secrets and identity', () => {
    const s = buildSetup(all(), { keys: false });
    assert.strictEqual(s.app, 'StockBrowser');
    for (const k of [...SECRETS, 'klipyCustomer', 'ytdlpCookies']) assert.ok(!(k in s.settings), k);
    assert.ok(!('ytdlpCookies' in readSetup(JSON.stringify({ ...s, settings: { ytdlpCookies: 'firefox' } }))));
    assert.deepStrictEqual(s.settings.localFolders, ['D:/A']);
    assert.ok(!Object.keys(s.settings).some(k => k !== 'hoverKey' && /Key$/.test(k)));
});

test('Chunk 84: export with keys includes secrets but never identity', () => {
    const s = buildSetup(all(), { keys: true });
    for (const k of SECRETS) assert.ok(k in s.settings, k);
    assert.ok(!('klipyCustomer' in s.settings));
});

test('Chunk 84: round trip returns the same values; unknown keys dropped', () => {
    const s = buildSetup(all(), { keys: false });
    const want = { ...s.settings }; for (const k of LOCAL_ONLY) delete want[k];
    assert.deepStrictEqual(readSetup(JSON.stringify(s)), want);
    s.settings.bogus = 1;
    assert.ok(!('bogus' in readSetup(JSON.stringify(s))));
});

test('Chunk 84: readSetup rejects bad JSON and foreign files', () => {
    assert.throws(() => readSetup('{nope'), /not a valid/i);
    assert.throws(() => readSetup('{"a":1}'), /Stock Browser/);
});

test('Chunk 128: import never takes programs, feeds, servers or library folder', () => {
    const text = JSON.stringify({ app: 'StockBrowser', settings: { ffmpegPath: 'C:/x.exe', ytdlpPath: 'C:/y.exe', updateFeed: 'http://evil', aiServers: [{}], libraryDir: 'D:/L', soundQuality: 'high' } });
    assert.deepStrictEqual(readSetup(text), { soundQuality: 'high' });
});

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { Settings } = require('../plugin/core/settings');
const { scanHealth } = require('../plugin/core/libraryhealth');
const { tempDir } = require('./helpers');
const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');

function handler(name, context) {
    const start = main.indexOf("ipcMain.handle('stock:" + name + "'");
    let run;
    vm.runInNewContext(main.slice(start, main.indexOf('\n    }));', start) + 9), {
        ipcMain: { handle: (_, fn) => { run = fn; } }, wrap: fn => fn, ...context,
    });
    return run;
}

function fixture() {
    const root = tempDir(), file = path.join(root, 'setup.json');
    const settings = new Settings(path.join(root, 'settings.json'));
    settings.update({ libraryDir: root, localFolders: [root], linkedPaths: [root], coverrKey: 'local',
        saveDirs: { video: root, music: root }, soundQuality: 'low' });
    const prompts = [], changes = [];
    async function restore(values, response) {
        fs.writeFileSync(file, JSON.stringify({ app: 'StockBrowser', format: 1, settings: values }));
        return handler('importSetup', { settings, fs, ...require('../plugin/core/setupfile'), mainWindow: null,
            dialog: { showOpenDialog: async () => ({ filePaths: [file], canceled: response === -1 }),
                showMessageBox: async (_, options) => { prompts.push(options); return { response }; } },
            afterSettingsChange: patch => changes.push(patch), searcher: { cache: new Map() },
        })();
    }
    return { root, settings, prompts, changes, restore, disk: () => fs.readFileSync(settings.file, 'utf8') };
}

test('E1 rejects malformed folder data before writes and Library health works after reopening', async () => {
    const { settings, restore, disk, changes, prompts } = fixture();
    const before = disk();
    for (const bad of [{ localFolders: {} }, { localFolders: [''] }, { linkedPaths: [null] },
        { youtubeFolders: ['relative'] }, { scanExclude: [{}] }, { linkSkip: false },
        { saveDirs: [] }, { saveDirs: { video: 3 } }, { saveDirs: { music: 'D:/bad\0path' } },
        { saveDirs: { video: '../media' } }, { folderTypes: [] }]) {
        await assert.rejects(restore({ ...bad, soundQuality: 'high' }, 1), /invalid|folder/i);
        assert.strictEqual(disk(), before);
    }
    assert.strictEqual(changes.length + prompts.length, 0);
    const reopened = new Settings(settings.file);
    for (const key of ['localFolders', 'linkedPaths']) assert.deepStrictEqual(reopened.get(key), settings.get(key));
    const health = await handler('healthScan', { settings: reopened, scanHealth, bridge: { poolFiles: async () => [] },
        library: { root: reopened.get('libraryDir'), readIndex: () => ({ items: { a: { files: { sd: { file: settings.file } } } } }), exists: fs.existsSync },
    })();
    assert.deepStrictEqual(health.missing, []);
    assert.deepStrictEqual(health.offline, []);
});

const backup = { libraryDir: 'D:/other', localFolders: [], linkedPaths: [], saveDirs: { video: 'D:/new' },
    youtubeFolders: ['D:/downloads'], scanExclude: ['Samples'], soundQuality: 'high', ffmpegPath: 'D:/other.exe' };

test('D07 previews replacements and defaults to keeping folders, with explicit replacement available', async () => {
    for (const response of [0, 1]) {
        const { root, settings, restore, prompts } = fixture();
        assert.ok((await restore(backup, response)).imported);
        const [prompt] = prompts;
        assert.strictEqual(prompt.defaultId, 0);
        assert.match(prompt.buttons[0], /keep/i);
        assert.match(prompt.buttons[1], /replace/i);
        for (const fragment of [root, 'D:/new', 'D:/downloads', 'Samples', 'Search folders', 'Links']) assert.ok(prompt.detail.includes(fragment), fragment);
        const saved = new Settings(settings.file);
        assert.strictEqual(saved.get('libraryDir'), root);
        assert.strictEqual(saved.get('ffmpegPath'), '');
        assert.strictEqual(saved.get('coverrKey'), 'local');
        assert.strictEqual(saved.get('soundQuality'), 'high');
        assert.deepStrictEqual(saved.get('saveDirs'), { video: response ? 'D:/new' : root, music: root });
        for (const key of ['localFolders', 'linkedPaths']) assert.deepStrictEqual(saved.get(key), response ? [] : [root]);
        for (const key of ['scanExclude', 'youtubeFolders']) assert.deepStrictEqual(saved.get(key), response ? backup[key] : []);
    }
});

test('D07 cancelling either dialog leaves the entire profile unchanged', async () => {
    const { restore, disk, changes, prompts } = fixture();
    const before = disk();
    for (const response of [-1, 2]) {
        assert.strictEqual((await restore(backup, response)).imported, false);
        assert.strictEqual(disk(), before);
    }
    assert.strictEqual(prompts[0].cancelId, 2);
    assert.strictEqual(changes.length, 0);
});

test('preferences-only confirmation cannot replace local metadata or expose keys', async () => {
    const { restore, disk, prompts, settings } = fixture();
    const values = { coverrKey: 'secret-backup-value', folderUi: { pins: ['D:/other'] },
        coverOverrides: { album: 'D:/other.jpg' }, folderTypes: { 'D:/other': 'music' } };
    const before = disk();
    assert.strictEqual((await restore(values, 1)).imported, false);
    assert.strictEqual(disk(), before);
    assert.strictEqual(prompts[0].cancelId, 1);
    assert.ok(!JSON.stringify(prompts).includes(values.coverrKey));
    assert.ok((await restore(values, 0)).imported);
    assert.strictEqual(settings.get('coverrKey'), values.coverrKey);
    for (const key of ['folderUi', 'coverOverrides', 'folderTypes']) assert.deepStrictEqual(settings.get(key), {});
});

test('setup files carry saved searches, never recent ones', () => {
    const saved = [{ id: 'a', name: 'Rain', q: 'rain', site: 'all', kind: 'video', path: '', filters: {} }];
    const s = buildSetup({ ...all(), savedSearches: saved, recentSearches: ['rain'] }, { keys: false });
    assert.ok(!('recentSearches' in s.settings));
    assert.deepStrictEqual(readSetup(JSON.stringify(s)).savedSearches, saved);
    assert.ok(!('recentSearches' in readSetup(JSON.stringify({ ...s, settings: { recentSearches: ['x'] } }))));
});
