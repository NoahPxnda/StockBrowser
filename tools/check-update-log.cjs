// The Update log window and What's new after an update, on mock data (hidden, muted window).
// Run: npx electron tools/check-update-log.cjs [--shots <folder>]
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
    const load = async query => {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'browse', ...query } });
        await until(`!!window.stockAPI && !!document.querySelector('#scopeTabs .on')`);
    };
    const shot = async name => {
        if (!shots) return;
        for (let i = 0; i < 2; i++) { await new Promise(done => setTimeout(done, 350)); fs.writeFileSync(path.join(shots, name), (await page.capturePage()).toPNG()); }
    };
    const openLog = async () => {
        await run(`document.querySelector('#settingsBtn').click(); document.querySelector('#updateLog').click(); 0`);
        await until(`!!document.querySelector('dialog.wn[open]')`);
    };
    const text = sel => run(`document.querySelector('${sel}')?.textContent`);
    let failed = false;
    try {
        // A version that is not installed comes first, highlighted and open.
        await load({});
        await openLog();
        assert.deepEqual(await run(`[...document.querySelectorAll('.wn .ul')].map(d => [d.querySelector('.v').textContent, d.classList.contains('new'), d.open, d.querySelector('.now')?.textContent || ''])`),
            [['1.2.0', true, true, 'Not installed'], ['1.1.0', false, false, 'Current'], ['1.0.0', false, false, '']]);
        await until(`document.querySelector('.wn .un img').naturalWidth > 0`);
        assert.equal(await run(`document.querySelector('.wn').textContent.includes('Install on Windows')`), false);
        assert.ok(await run(`document.querySelector('.wn').getBoundingClientRect().top >= 32`), 'below the title bar');
        await shot('new.png');
        await run(`document.querySelector('.wn .ul-h button').click(); 0`);
        await until(`document.querySelector('.wn .ul-h').textContent.startsWith('Updated to 1.2.0. Close this panel')`);
        await run(`document.querySelector('.wn .dlg-f button').click(); 0`);
        await until(`!document.querySelector('dialog.wn') && document.querySelector('#settings').open`);

        // Up to date, and without internet.
        await load({ updateLog: 'current' });
        await openLog();
        assert.equal(await text('.wn-sub'), 'You have the latest version, 1.1.0');
        assert.equal(await run(`document.querySelectorAll('.wn .new, .wn .ul-h').length`), 0);
        await load({ updateLog: 'offline' });
        await openLog();
        assert.equal(await text('.wn-sub'), 'You have 1.1.0');
        assert.match(await text('.wn-off'), /could not be loaded/);

        // The first start after an update shows the news by itself; All updates opens the log.
        await load({ news: '1' });
        await until(`!!document.querySelector('dialog.wn[open]')`);
        assert.match(await text('#wnTitle'), /^What.s new in Stock Browser 1\.1\.0$/);
        assert.match(await text('.wn-older'), /^1\.0\.0/);
        await shot('news.png');
        await run(`document.querySelector('.wn .dlg-f button').click(); 0`);
        await until(`document.querySelector('#wnTitle')?.textContent`, 'Update log');
        win.setContentSize(400, 700);
        await until(`innerWidth`, 400);
        assert.ok(await run(`document.querySelector('.wn').getBoundingClientRect().right <= innerWidth && document.querySelector('.wn-b').scrollWidth <= document.querySelector('.wn-b').clientWidth`), 'fits a narrow panel');
        await shot('narrow.png');

        // Otherwise nothing opens.
        await load({});
        await new Promise(done => setTimeout(done, 500));
        assert.equal(await run(`!!document.querySelector('dialog.wn')`), false);
        console.log('update log: ok');
    } catch (e) { failed = true; console.error(e); }
    app.exit(failed ? 1 : 0);
});
