// Ctrl+1-4 (Scopes) and Alt+1-7 (Media types) with real key presses, on the mock library (hidden, muted window).
// Run: npx electron tools/check-switch-keys.cjs
const path = require('path');
const assert = require('assert/strict');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true });
    const page = win.webContents;
    page.setAudioMuted(true);
    win.setMenu(null);
    const run = code => page.executeJavaScript(code);
    const until = async (code, want) => {
        const end = Date.now() + 5000;
        for (;;) {
            const got = await run(code);
            if (got === want) return;
            if (Date.now() > end) assert.equal(got, want, code);
            await new Promise(done => setTimeout(done, 50));
        }
    };
    // DevTools key input: sendInputEvent delivers Alt+number without the key's name.
    page.debugger.attach();
    const press = async (key, modifier) => {
        const event = { key, code: 'Digit' + key, windowsVirtualKeyCode: key.charCodeAt(0), modifiers: { alt: 1, control: 2 }[modifier] || 0 };
        await page.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', ...event, ...(modifier ? {} : { text: key }) });
        await page.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
        await new Promise(done => setTimeout(done, 500));
    };
    const SCOPE = `document.querySelector('#scopeTabs .on')?.dataset.scope`;
    const KIND = `document.querySelector('#kindChips [aria-checked="true"]:not([hidden])')?.dataset.kind`;
    let failed = false;
    try {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'galleries' } });
        await until(`!!window.stockAPI && !!document.querySelector('#scopeTabs .on')`, true);
        page.focus();
        await run(`document.querySelectorAll('dialog[open]').forEach(d => d.close()); document.activeElement?.blur(); 0`);
        for (const [key, scope] of [['2', 'folders'], ['3', 'disk'], ['4', 'collections'], ['1', 'online']]) { await press(key, 'control'); await until(SCOPE, scope); }

        const kinds = await run(`[...document.querySelector('#kindChips').querySelectorAll('button')].filter(b => b.dataset.kind !== 'all' && b.getClientRects().length).map(b => b.dataset.kind)`);
        for (let i = kinds.length; i > 0; i--) { await press(String(i), 'alt'); await until(KIND, kinds[i - 1]); }

        // Typing: the search text stays as it is, and a plain number is only text.
        await run(`document.querySelector('#q').focus(); document.querySelector('#q').value = 'sea'; 0`);
        await press('2', 'alt'); await until(KIND, kinds[1]);
        assert.equal(await run(`document.querySelector('#q').value`), 'sea');
        await press('1'); await until(KIND, kinds[1]);
        assert.equal((await run(`document.querySelector('#q').value`)).length, 4);
        await run(`document.activeElement.blur(); 0`);

        // In Folders and Collections "All" has no number; the same key again goes back to it.
        await press('4', 'control'); await until(SCOPE, 'collections');
        await press('1', 'alt'); await until(KIND, 'video');
        await press('1', 'alt'); await until(KIND, 'all');

        // Tooltips name the keys.
        assert.match(await run(`document.querySelector('#scopeTabs [data-scope="folders"]').title`), /\(Ctrl\+2\)$/);
        assert.match(await run(`document.querySelector('#kindChips [data-kind="video"]').title`), /\(Alt\+1\)$/);

        // An open dialog keeps the page behind it.
        await run(`document.querySelector('#settingsBtn').click(); 0`);
        await until(`!!document.querySelector('dialog[open]')`, true);
        await press('1', 'control'); await until(SCOPE, 'collections');
        await run(`document.querySelectorAll('dialog[open]').forEach(d => d.close()); 0`);

        // Edit library has its own type tabs, and no Scopes.
        await press('2', 'control'); await until(SCOPE, 'folders');
        await run(`document.querySelector('#editLibraryBtn').click(); 0`);
        await until(`document.body.classList.contains('editing')`, true);
        for (const n of [2, 1]) {
            await press(String(n), 'alt');
            await until(`[...document.querySelectorAll('#editKinds button')].findIndex(b => b.classList.contains('on')) + 1`, n);
        }
        await press('1', 'control'); await until(SCOPE, 'folders');
        console.log('Switch keys: all checks passed');
    } catch (e) { failed = true; console.error(e); }
    app.exit(failed ? 1 : 0);
});
