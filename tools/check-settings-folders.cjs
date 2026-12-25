// Settings, Folders and bins: the Library index row shows its folder and follows a changed Library folder (hidden, muted window, mock data).
// Run: npx electron tools/check-settings-folders.cjs [--shots <folder>]
const path = require('path');
const fs = require('fs');
const assert = require('assert/strict');
const { app, BrowserWindow } = require('electron');
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : '';

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 820, useContentSize: true });
    const page = win.webContents;
    page.setAudioMuted(true);
    win.setMenu(null);
    const run = code => page.executeJavaScript(code);
    const until = async (code, want = true) => {
        for (const end = Date.now() + 5000; ;) {
            const got = await run(code);
            if (got === want) return;
            if (Date.now() > end) assert.equal(got, want, code);
            await new Promise(done => setTimeout(done, 50));
        }
    };
    const shown = `document.querySelector('[aria-label="Open the Library index folder"]').closest('.folder').querySelector('.folder-path').textContent`;
    let failed = false;
    try {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'browse' } });
        await until(`!!window.stockAPI && !!document.querySelector('#scopeTabs .on')`);
        await run(`document.querySelector('#settingsBtn').click(); 0`);
        await until(shown, 'C:\\Users\\you\\AppData\\Roaming\\StockBrowser\\libraries\\0d1738b8ec86');
        if (shots) {
            await run(`document.querySelector('[data-page="places"]')?.click(); document.querySelector('#indexPath').scrollIntoView({ block: 'center' }); 0`);
            for (let i = 0; i < 2; i++) { await new Promise(done => setTimeout(done, 350)); fs.writeFileSync(path.join(shots, 'folders.png'), (await page.capturePage()).toPNG()); }
        }

        await run(`(() => {
            const state = stockAPI.state;
            stockAPI.chooseLibraryDir = async () => ({ ...(await state()).settings, libraryDir: 'E:\\\\Other' });
            stockAPI.state = async () => ({ ...(await state()), indexFolder: 'other index' });
            document.querySelector('[aria-label="Change the Library folder"]').click();
        })()`);
        await until(shown, 'other index');
        console.log('settings folders: ok');
    } catch (e) { failed = true; console.error(e); }
    app.exit(failed ? 1 : 0);
});
