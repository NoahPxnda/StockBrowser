const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('Settings folder buttons open only registered folders, and never create arbitrary paths', async () => {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8');
    const start = source.indexOf("ipcMain.handle('stock:openLibraryFolder'");
    const code = source.slice(start, source.indexOf('\n    }));', start) + '\n    }));'.length);
    const values = { libraryDir: 'C:/fixture/index', localFolders: ['D:/fixture/media'], youtubeFolders: ['E:/fixture/downloads'], scanExclude: ['Samples', '*backup*', 'D:/fixture/excluded'] };
    let handler; const opened = [], created = [];
    // The folder check itself is tested with real folders in data_safety.test.js; here only the allowlist.
    vm.runInNewContext(code, { ipcMain: { handle: (_name, fn) => { handler = fn; } }, wrap: fn => fn, folderToOpen: async folder => folder,
        settings: { get: key => values[key] }, fs: { mkdirSync: folder => created.push(folder) }, path,
        shell: { openPath: async folder => { opened.push(folder); return ''; } } });
    for (const folder of [values.localFolders[0], values.youtubeFolders[0], values.scanExclude[2]]) await handler(folder);
    assert.deepEqual(opened, ['D:/fixture/media', 'E:/fixture/downloads', 'D:/fixture/excluded']);
    assert.deepEqual(created, []);
    for (const folder of ['C:/unregistered', 'Samples', '*backup*', {}, []]) await assert.rejects(async () => handler(folder), /registered folder/i);
    await handler();
    assert.equal(opened.at(-1), values.libraryDir);
    assert.deepEqual(created, [values.libraryDir]);
});
