const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('the library folder picker accepts nested roots in either order and rejects duplicate paths', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    const start = source.indexOf('    const addFolderTo =');
    const code = source.slice(start, source.indexOf('    // { folder: number', start));
    const parent = path.resolve('A'), child = path.join(parent, 'B');
    for (const order of [[parent, child], [child, parent]]) {
        const values = {}, handlers = new Map();
        let selected;
        vm.runInNewContext(code, {
            ipcMain: { handle: (name, fn) => handlers.set(name, fn) }, wrap: fn => fn, mainWindow: null, path, within: require('../plugin/core/diskview').within,
            settings: { get: key => values[key], update: patch => Object.assign(values, patch), all: () => values },
            dialog: { showOpenDialog: async () => ({ filePaths: selected }) },
            folderSource: { rescan() {} }, youtube: { rescanExisting() {} },
        });
        const add = handlers.get('stock:addLocalFolder');
        for (const folder of order) { selected = [folder]; await add(); }
        assert.deepEqual([...values.localFolders], order);
        selected = [child.toUpperCase() + path.sep];
        assert.match((await add()).folderNote, /already in the list/);
        selected = [parent, child];
        assert.match((await handlers.get('stock:addKnownFolder')()).folderNote, /already included/);
        assert.deepEqual([...values.youtubeFolders], [parent]);
    }
});

test('Settings folder buttons open only registered folders, and never create arbitrary paths', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    const start = source.indexOf("ipcMain.handle('stock:openLibraryFolder'");
    const code = source.slice(start, source.indexOf('\n    }));', start) + '\n    }));'.length);
    const values = { libraryDir: 'C:/fixture/index', localFolders: ['D:/fixture/media'], youtubeFolders: ['E:/fixture/downloads'], scanExclude: ['Samples', '*backup*', 'D:/fixture/excluded'], linkedPaths: ['F:/fixture/linked', 'F:/fixture/one.wav'] };
    let handler; const opened = [], created = [], shown = [];
    // The folder check itself is tested with real folders in data_safety.test.js; here only the allowlist.
    vm.runInNewContext(code, { ipcMain: { handle: (_name, fn) => { handler = fn; } }, wrap: fn => fn, folderToOpen: async folder => folder,
        settings: { get: key => values[key] }, fs: { mkdirSync: folder => created.push(folder), promises: { stat: async p => ({ isFile: () => p.endsWith('.wav') }) } }, path,
        shell: { openPath: async folder => { opened.push(folder); return ''; }, showItemInFolder: file => shown.push(file) } });
    for (const folder of [values.localFolders[0], values.youtubeFolders[0], values.scanExclude[2]]) await handler(folder);
    assert.deepEqual(opened, ['D:/fixture/media', 'E:/fixture/downloads', 'D:/fixture/excluded']);
    assert.deepEqual(created, []);
    // A linked folder opens; a linked single file is shown in its folder, never run.
    await handler(values.linkedPaths[1]);
    assert.deepEqual(shown, [values.linkedPaths[1]]); assert.equal(opened.length, 3);
    await handler(values.linkedPaths[0]);
    assert.equal(opened.at(-1), values.linkedPaths[0]);
    for (const folder of ['C:/unregistered', 'Samples', '*backup*', {}, []]) await assert.rejects(async () => handler(folder), /registered folder/i);
    await handler();
    assert.equal(opened.at(-1), values.libraryDir);
    assert.deepEqual(created, [values.libraryDir]);
});
