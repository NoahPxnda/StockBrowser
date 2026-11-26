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
    const settingsFile = require('../plugin/core/settings').settingsFile?.() || path.join(process.env.APPDATA || '', 'StockBrowser', 'settings.json');
    assert.ok(!path.resolve(settingsFile).startsWith(plugin + path.sep), 'settings live outside the panel folder');
    const text = uninstallMessage({ libraryDir: 'D:/Stock Library', dataDir: 'C:/Users/x/AppData/Roaming/StockBrowser' });
    assert.ok(text.includes('D:/Stock Library'));
    assert.ok(text.includes('AppData/Roaming/StockBrowser'));
    assert.match(text, /kept/i);
});
