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

function libraryRemove(settings) {
    const folderSource = require('../plugin/core/sources/folders');
    const library = new Library(settings);
    let remove;
    vm.runInNewContext(cut("ipcMain.handle('stock:libraryRemove'", "ipcMain.handle('stock:downloadPlaylist'"), {
        ipcMain: { handle: (_, fn) => { remove = fn; } },
        wrap: fn => fn,
        folderSource, settings, library, fs, path,
        shell: { trashItem: async file => fs.unlinkSync(file) },
        devlog: { info() {} },
    });
    folderSource.rescan();
    return { remove, library, files: () => folderSource.libraryFiles(settings), key: folderSource.fileKey };
}

test('Remove refuses a linked child still listed from Your folders', async () => {
    const own = tempDir(), linked = path.join(own, 'subfolder');
    const clip = path.join(linked, 'clip.mp4');
    fs.mkdirSync(linked);
    fs.writeFileSync(clip, 'media');
    const settings = tempSettings({ localFolders: [own], linkedPaths: [linked] });
    const { remove, files, key } = libraryRemove(settings);
    const [item] = await files();
    const result = await remove({ keys: [key(item)] });
    assert.equal(result.removed, 0);
    assert.match(result.failed[0].error, /Your folders/);
    assert.equal(key((await files())[0]), key(item));
    assert.deepEqual(settings.get('linkSkip'), []);
});

test('a hidden scan of the same download does not block Delete', async () => {
    const folders = require('../plugin/core/sources/folders');
    const own = tempDir(), clip = path.join(own, 'download.mp4');
    fs.writeFileSync(clip, 'media');
    const { library, remove, files, key } = libraryRemove(tempSettings({ localFolders: [own] }));
    const [item] = await files();
    library.mutate(index => { index.items.download = { asset: { key: 'download' }, files: { hd: { file: clip } } }; });
    folders.setOrganization({ twins: () => new Set([key(item)]) });
    try {
        const result = await remove({ keys: ['download'], trash: true });
        assert.equal(result.removed, 1);
        assert.ok(!fs.existsSync(clip));
    } finally { folders.setOrganization(null); }
});

test('Delete only trashes verified scanned notes without another media file', async () => {
    const { writeSidecar, sidecarText, usageText } = require('../plugin/core/usage');
    const own = tempDir();
    const put = name => { const f = path.join(own, name); fs.writeFileSync(f, 'media'); return f; };
    const verified = put('verified.mp4'), clean = put('clean.mp4'), shared = put('shared.mp4');
    const unlisted = put('shared.webm'), legacy = put('legacy.mp4'), edited = put('edited.mp4');
    const asset = { source: 'pexels', author: 'A', kind: 'video' };
    const verifiedNote = writeSidecar(verified, asset), sharedNote = writeSidecar(shared, asset);
    const editedNote = writeSidecar(edited, asset);
    const generated = fs.readFileSync(editedNote, 'utf8');
    fs.writeFileSync(editedNote, 'My notes\r\n' + generated);
    const userNote = put('clean.txt'), legacyNote = put('legacy.txt');
    fs.writeFileSync(legacyNote, sidecarText(asset, usageText(asset)));
    const settings = tempSettings({ linkedPaths: [own], linkSkip: [unlisted.toLowerCase()] });
    const { remove, files, key } = libraryRemove(settings);
    const items = await files();
    assert.equal(items.length, 5);
    const result = await remove({ keys: items.map(key), trash: true });
    assert.equal(result.removed, 5);
    assert.equal(result.failed.length, 0);
    for (const f of [verified, clean, shared, legacy, edited, verifiedNote]) assert.ok(!fs.existsSync(f), f);
    for (const f of [userNote, legacyNote, editedNote, sharedNote, unlisted]) assert.ok(fs.existsSync(f), f);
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
