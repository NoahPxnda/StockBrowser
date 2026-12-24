const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { Library, SAVE_DIRS, saveGroup } = require('../plugin/core/library');
const { Settings } = require('../plugin/core/settings');
const { downloadPlaylist } = require('../plugin/core/playlist');
const { buildSetup, readSetup } = require('../plugin/core/setupfile');
const { tempSettings, tempDir, fakeFetch } = require('./helpers');

function asset(id, extra = {}) {
    return { key: `fixture:${id}`, source: 'fixture', id, title: 'Sample', kind: 'video',
        variants: [{ quality: 'original', url: 'https://example.test/file', ext: 'mp4' }], ...extra };
}

test('seven explicit destinations receive files directly, including both GIF representations and audio-only video', async () => {
    const root = tempDir();
    const dirs = Object.fromEntries(['video', 'music', 'sfx', 'image', 'texture', 'illustration', 'gif'].map(group => [group, path.join(root, group)]));
    const settings = tempSettings({ saveDirs: dirs });
    const lib = new Library(settings, fakeFetch({ 'https://example.test/file': Buffer.from('media') }));
    const cases = [
        ['video', {}], ['music', { kind: 'audio', category: 'music' }], ['sfx', { kind: 'audio' }],
        ['image', { kind: 'image' }], ['illustration', { kind: 'image', illustration: true }],
        ['texture', { kind: 'image', texture: true }], ['gif', { gif: true }],
        ['gif', { kind: 'image', gif: true, variants: [{ quality: 'original', url: 'https://example.test/file', ext: 'gif' }] }],
        ['music', { audioOnly: true, category: 'music' }], ['sfx', { audioOnly: true }],
    ];
    for (const [i, [group, extra]] of cases.entries()) {
        const result = await lib.ensure(asset(String(i), extra));
        assert.equal(path.dirname(result.path), dirs[group]);
        assert.equal(fs.readFileSync(result.path, 'utf8'), 'media');
    }
});

test('legacy four-key routes keep wrappers and inherited texture/GIF defaults without rewriting settings', () => {
    const settings = tempSettings({ saveDirs: { video: 'V:/OldVideo', music: '', sfx: '', image: 'I:/OldImages' } });
    const before = fs.readFileSync(settings.file, 'utf8');
    const restarted = new Settings(settings.file);
    const lib = new Library(restarted);
    assert.equal(lib.saveDir(asset('texture', { kind: 'image', texture: true })), path.join('I:/OldImages', 'Textures'));
    assert.equal(lib.downloadDir(asset('texture', { kind: 'image', texture: true })), path.join('I:/OldImages', 'Textures', 'fixture'));
    assert.equal(lib.downloadDir(asset('gif', { gif: true })), path.join('V:/OldVideo', 'fixture'));
    assert.equal(lib.downloadDir(asset('sticker', { kind: 'image', gif: true })), path.join('I:/OldImages', 'fixture'));
    assert.equal(lib.downloadDir(asset('audio', { kind: 'audio' })), path.join(settings.get('libraryDir'), 'Sound Effects', 'fixture'));
    assert.equal(fs.readFileSync(settings.file, 'utf8'), before);
    assert.deepEqual(restarted.get('saveDirs'), settings.get('saveDirs'));
});

test('playlist downloads omit the playlist wrapper only for an explicit destination', async () => {
    const direct = path.join(tempDir(), 'music');
    const settings = tempSettings({ saveDirs: { music: direct } });
    const library = new Library(settings);
    const pl = { key: 'youtube:playlist:PL1', id: 'PL1', source: 'youtube', kind: 'audio', category: 'music' };
    const deps = { library,
        ytdlp: { playlist: async () => ({ title: 'Collection', entries: [{ id: 'abc', title: 'Track', url: 'https://example.test/abc' }] }),
            download: async (_url, stem) => { fs.writeFileSync(stem + '.mp3', 'audio'); return stem + '.mp3'; } },
        variantFor: () => ({ quality: 'audio', ext: 'mp3', downloader: 'ytdlp', opts: { mode: 'audio' } }) };
    const result = await downloadPlaylist(pl, {}, deps);
    assert.equal(result.failed.length, 0);
    assert.equal(result.folder, direct);
    assert.equal(path.dirname(library.status(['youtube:audio:abc'])['youtube:audio:abc'].path), direct);
});

test('changed destinations reuse the indexed original and derived copies after restart', async () => {
    const settings = tempSettings();
    const fetchFn = fakeFetch({ 'https://example.test/file': Buffer.from('original') });
    const lib = new Library(settings, fetchFn);
    const item = asset('reuse');
    const first = await lib.ensure(item);
    const derived = await lib.ensureDerived(item.key, first, 'compat', async (_input, output) => { fs.writeFileSync(output, 'converted'); });
    const refs = JSON.stringify(lib.readIndex().items[item.key].files);
    settings.update({ saveDirs: { video: path.join(tempDir(), 'new-video') } });
    const restarted = new Library(new Settings(settings.file), fetchFn);
    const reused = await restarted.ensure(item);
    assert.equal(reused.path, first.path);
    assert.equal(reused.reused, true);
    assert.equal(fetchFn.calls.length, 1);
    assert.equal(fs.readFileSync(first.path, 'utf8'), 'original');
    assert.equal(fs.readFileSync(derived.path, 'utf8'), 'converted');
    assert.equal(JSON.stringify(restarted.readIndex().items[item.key].files), refs);
});

test('direct destinations preserve unrelated files on filename collisions', async () => {
    const dir = tempDir();
    const lib = new Library(tempSettings({ saveDirs: { video: dir } }), fakeFetch({ 'https://example.test/file': Buffer.from('new') }));
    const target = path.join(dir, 'Sample_collision_original.mp4');
    fs.writeFileSync(target, 'keep');
    const result = await lib.ensure(asset('collision'));
    assert.notEqual(result.path, target);
    assert.equal(fs.readFileSync(target, 'utf8'), 'keep');
    assert.equal(fs.readFileSync(result.path, 'utf8'), 'new');
});

test('unwritable destinations and failed downloads leave index and existing media intact', async () => {
    const settings = tempSettings();
    const lib = new Library(settings, fakeFetch({ 'https://example.test/file': Buffer.from('saved') }));
    const saved = await lib.ensure(asset('saved'));
    const index = fs.readFileSync(lib.indexFile, 'utf8');
    const blocked = path.join(tempDir(), 'file-not-folder');
    fs.writeFileSync(blocked, 'keep');
    settings.update({ saveDirs: { video: path.join(blocked, 'child') } });
    await assert.rejects(lib.ensure(asset('blocked')));
    assert.equal(fs.readFileSync(blocked, 'utf8'), 'keep');
    const output = path.join(tempDir(), 'output');
    settings.update({ saveDirs: { video: output } });
    lib.fetchFn = fakeFetch({});
    await assert.rejects(lib.ensure(asset('http-error')), /HTTP 404/);
    lib.fetchFn = fakeFetch({ 'https://example.test/file': Buffer.alloc(0) });
    await assert.rejects(lib.ensure(asset('empty')), /empty/);
    assert.equal(fs.readFileSync(lib.indexFile, 'utf8'), index);
    assert.equal(fs.readFileSync(saved.path, 'utf8'), 'saved');
    assert.deepEqual(fs.readdirSync(output), []);
});

test('picker accepts only six keys, cancellation does not save, and reset clears only one route', async () => {
    const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    const start = main.indexOf("ipcMain.handle('stock:chooseSaveDir'");
    const code = main.slice(start, main.indexOf('\n    }));', start) + '\n    }));'.length);
    const settings = tempSettings({ saveDirs: { video: 'V:/existing', texture: 'T:/textures', gif: 'G:/gifs' } });
    const library = new Library(settings);
    let handler;
    let pick = { canceled: true, filePaths: [] };
    let dialogs = 0;
    vm.runInNewContext(code, { ipcMain: { handle: (_name, fn) => { handler = fn; } }, wrap: fn => fn,
        settings, library, SAVE_DIRS, path, mainWindow: {}, dialog: { showOpenDialog: async () => { dialogs++; return pick; } } });
    const before = fs.readFileSync(settings.file, 'utf8');
    for (const invalid of ['__proto__', 'constructor', 'unknown', null, ['video']]) await assert.rejects(handler(invalid, true), /Unknown download destination/);
    assert.equal(dialogs, 0);
    await handler('texture', false);
    assert.equal(fs.readFileSync(settings.file, 'utf8'), before);
    pick = { canceled: false, filePaths: ['X:/new-gifs'] };
    await handler('gif', false);
    assert.equal(settings.get('saveDirs').gif, 'X:/new-gifs');
    await handler('texture', true);
    assert.deepEqual({ ...settings.get('saveDirs') }, { video: 'V:/existing', texture: '', gif: 'X:/new-gifs' });
    assert.deepEqual(readSetup(JSON.stringify(buildSetup(settings.all()))).saveDirs, { ...settings.get('saveDirs') });
});

test('six download routes still select only the five existing Resolve bin routes', async () => {
    const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    const start = main.indexOf('async function binFor(');
    const code = main.slice(start, main.indexOf('\n    }', start) + '\n    }'.length);
    const settings = tempSettings({ poolBins: { video: 'V', music: 'M', sfx: 'S', image: 'I', gif: 'G' } });
    const context = { settings, saveGroup, DEFAULT_BINS: {}, bridge: { status: async () => ({}) } };
    vm.createContext(context);
    vm.runInContext(code, context);
    const routes = [['I', { kind: 'image', texture: true }], ['G', { kind: 'video', gif: true }],
        ['G', { kind: 'image', gif: true }], ['V', { kind: 'video' }], ['M', { kind: 'audio', category: 'music' }], ['S', { kind: 'audio' }]];
    for (const [expected, item] of routes) assert.equal(await context.binFor(item), expected);
});

test('clip colors follow the same five routes as the bins', () => {
    const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    const start = main.indexOf('function colorFor(');
    const code = main.slice(start, main.indexOf('\n    }', start) + '\n    }'.length);
    const settings = tempSettings({ clipColors: { video: 'Teal', music: 'Yellow', image: 'Pink' } });
    const context = { settings, saveGroup };
    vm.createContext(context);
    vm.runInContext(code, context);
    const routes = [['Teal', { kind: 'video' }], ['Yellow', { kind: 'audio', category: 'music' }], ['Pink', { kind: 'image' }], ['Pink', { kind: 'image', texture: true }], ['', { kind: 'audio' }]];
    for (const [expected, item] of routes) assert.equal(context.colorFor(item), expected);
});
