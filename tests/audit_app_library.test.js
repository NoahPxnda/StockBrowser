// Fixes from the bug audit of the app process, the library and the settings.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { tempDir, tempSettings, fakeFetch } = require('./helpers');
const { Library } = require('../plugin/core/library');
const { Settings, isSecret } = require('../plugin/core/settings');

const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8').replace(/\r\n/g, '\n');
const cut = (from, to) => {
    const a = main.indexOf(from), b = main.indexOf(to, a);
    assert.ok(a >= 0 && b > a, `not found: ${from} .. ${to}`);
    return main.slice(a, b);
};

test('a 401 names Freesound only for a Freesound download, and always carries the status', async () => {
    const fetch401 = async () => ({ ok: false, status: 401 });
    const lib = new Library(tempSettings(), fetch401);
    const dest = path.join(tempDir(), 'a.bin');
    await assert.rejects(lib.download('https://example.test/paid', dest, {}), e => e.status === 401 && !/Freesound/.test(e.message));
    await assert.rejects(lib.download('https://freesound.org/apiv2/sounds/1/download/', dest, { Authorization: 'Bearer x' }),
        e => e.status === 401 && /Freesound login expired/.test(e.message));
});

test('Delete trashes converted copies too, never a file another entry uses', async () => {
    const lib = new Library(tempSettings(), fakeFetch({}));
    fs.mkdirSync(lib.root, { recursive: true });
    const put = name => { const f = path.join(lib.root, name); fs.writeFileSync(f, 'x'); return f; };
    const clip = put('a.webm'), converted = put('a_resolve.mp4'), shared = put('shared.wav');
    lib.mutate(idx => {
        idx.items['a:video:1'] = { asset: { key: 'a:video:1' }, files: { hd: { file: 'a.webm' } }, derived: { 'hd:compat': { file: 'a_resolve.mp4' }, 'hd:x': { file: 'shared.wav' } } };
        idx.items['a:video:2'] = { asset: { key: 'a:video:2' }, files: { hd: { file: 'shared.wav' } } };
    });
    const trashed = [];
    await lib.discard(['a:video:1'], { trash: true, trashItem: async f => { trashed.push(f); fs.rmSync(f); } });
    assert.deepEqual(trashed.sort(), [clip, converted].sort());
    assert.ok(fs.existsSync(shared));
});

test('a damaged settings file is reported with the name it was kept as', () => {
    const file = path.join(tempDir(), 'settings.json');
    fs.writeFileSync(file, '{ not json');
    const damaged = new Settings(file).damaged;
    assert.match(path.basename(damaged), /^settings\.json\.bad-\d+$/);
    assert.ok(fs.existsSync(damaged));
    assert.equal(new Settings(path.join(tempDir(), 'none.json')).damaged, undefined);
    const { createNoticeQueue } = require('../plugin/core/noticequeue');
    const q = createNoticeQueue();
    q.set('settings', { title: 'damaged' });
    assert.equal(q.current().id, 'settings');
});

test('the hover preview key is not a secret, API keys are', () => {
    assert.equal(isSecret('hoverKey'), false);
    assert.equal(isSecret('pixabayKey'), true);
    const { buildSetup } = require('../plugin/core/setupfile');
    const settings = tempSettings({ hoverKey: 'q', pixabayKey: 'secret' });
    const text = JSON.stringify(buildSetup(settings.all(), { keys: false }));
    assert.ok(text.includes('"hoverKey":"q"'));
    assert.ok(!text.includes('secret'));
});

test('credits list a Library YouTube clip once and count the other clips right', async () => {
    let credits;
    const files = ['C:/lib/a.mp4', 'C:/old/b.mp4', 'C:/other.mp4'];
    vm.runInNewContext(cut("ipcMain.handle('stock:timelineCredits'", "ipcMain.handle('stock:checkUpdate'"), {
        ipcMain: { handle(_, fn) { credits = fn; } }, wrap: fn => fn, path,
        bridge: { timelineFiles: async () => ({ timeline: 't', files }) },
        library: { creditAssets: () => [{ asset: { title: 'Named clip', source: 'youtube' }, onTimeline: true, paths: [path.normalize('C:/Lib/a.mp4')] }] },
        SOURCES: {}, usageText: () => '',
        ytEarlier: new Map([['idA', [{ path: files[0] }]], ['idB', [{ path: files[1] }]]]),
    });
    const r = await credits();
    assert.deepEqual(Array.from(r.list, c => c.title).sort(), ['Named clip', 'YouTube video idB']);
    assert.equal(r.otherClips, 1);
});

test('creditAssets names the files each entry covers', () => {
    const lib = new Library(tempSettings(), fakeFetch({}));
    fs.mkdirSync(lib.root, { recursive: true });
    fs.writeFileSync(path.join(lib.root, 'a.mp4'), 'x');
    lib.mutate(idx => { idx.items['a:video:1'] = { asset: { key: 'a:video:1' }, files: { hd: { file: 'a.mp4' } } }; });
    assert.deepEqual(lib.creditAssets([])[0].paths, [path.join(lib.root, 'a.mp4')]);
});

test('a Freesound login that cannot be renewed is said; never having logged in is not', async () => {
    const run = async (validToken, quality) => {
        const context = {
            fullAsset: async () => ({ key: 'freesound:1', source: 'freesound', kind: 'audio', variants: [] }),
            withCategory: a => a, settings: { get: k => (k === 'soundQuality' ? 'original' : false) },
            freesoundAuth: { validToken }, fetch: null, SOURCES: {}, progressSender: () => () => {},
            library: { ensure: async () => ({ path: 'a.mp3', quality, reused: false }), flushRecords() {} },
            throwIfCancelled() {}, COMPAT_EXT: /\.webm$/, normalizer: {}, mainWindow: null,
        };
        vm.runInNewContext(`${cut('async function ensureFile', 'const playlistFolders')}; this.ensureFile = ensureFile;`, context);
        return (await context.ensureFile('freesound:1')).loginNote;
    };
    assert.match(await run(async () => { throw new Error('invalid_grant'); }, 'hq-mp3'), /Freesound login could not be renewed/);
    assert.equal(await run(async () => null, 'hq-mp3'), undefined);
    assert.equal(await run(async () => { throw new Error('offline'); }, 'original'), undefined);
});
