const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir } = require('./helpers');
const { findUninstaller, uninstallMessage } = require('../plugin/core/uninstall');

test('Chunk 149: the installed uninstaller is found; dev and portable copies have none', () => {
    const installed = tempDir();
    fs.writeFileSync(path.join(installed, 'unins000.exe'), '');
    fs.writeFileSync(path.join(installed, 'unins000.dat'), '');
    assert.equal(findUninstaller(installed), path.join(installed, 'unins000.exe'));
    const dev = tempDir();
    fs.writeFileSync(path.join(dev, 'unins000.dat'), '');
    assert.equal(findUninstaller(dev), null);
    assert.equal(findUninstaller(path.join(dev, 'missing')), null);
});

test('Chunk 149: uninstalling removes only the panel folder, never settings, history or the library', () => {
    const iss = fs.readFileSync(path.join(__dirname, '../installer/StockBrowser.iss'), 'utf8');
    const removes = iss.slice(iss.indexOf('[UninstallDelete]'), iss.indexOf('[Code]')).split(/\r?\n/).filter(l => /^Type:/.test(l));
    assert.deepEqual(removes, ['Type: filesandordirs; Name: "{app}"']);
    const plugin = path.resolve(__dirname, '../plugin');
    const settingsFile = require('../plugin/core/settings').defaultSettingsPath();
    assert.ok(!path.resolve(settingsFile).startsWith(plugin + path.sep), 'settings live outside the panel folder');
    const text = uninstallMessage({ libraryDir: 'D:/Stock Library', dataDir: 'C:/Users/x/AppData/Roaming/StockBrowser' });
    assert.ok(text.includes('D:/Stock Library'));
    assert.ok(text.includes('AppData/Roaming/StockBrowser'));
    assert.match(text, /kept/i);
});

test('uninstall asks for unsaved changes first and starts the uninstaller only once the panel really quits', async () => {
    const main = fs.readFileSync(path.join(__dirname, '../plugin/main.js'), 'utf8').replace(/\r\n/g, '\n');
    const code = main.slice(main.indexOf("ipcMain.handle('stock:uninstall'"), main.indexOf("ipcMain.handle('stock:copyText'"));
    let uninstall, dirty = true, asked = 0;
    const started = [], quitting = [];
    require('node:vm').runInNewContext(code, {
        ipcMain: { handle: (_, fn) => { uninstall = fn; } }, wrap: fn => fn, __dirname: 'x', path, mainWindow: null,
        uninstall: { findUninstaller: () => 'unins000.exe', uninstallMessage: () => '' },
        editDraft: { draft: () => ({ dirty: () => dirty }) },
        dialog: { showMessageBox: async () => { asked++; return { response: 0 }; } },
        settings: { get: () => '', file: 'settings.json' }, devlog: { info() {} },
        app: { once: (event, fn) => { if (event === 'will-quit') quitting.push(fn); }, quit() {} },
        setTimeout() {},
        require: () => ({ spawn: exe => { started.push(exe); return { unref() {} }; } }),
    });
    await assert.rejects(uninstall(), /Save or discard/);
    assert.equal(asked, 0);
    dirty = false;
    assert.equal(await uninstall(), true);
    assert.deepEqual(started, []);
    quitting.forEach(fn => fn());
    assert.deepEqual(started, ['unins000.exe']);
});
