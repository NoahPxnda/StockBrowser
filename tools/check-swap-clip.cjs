// Swap clip on sample data (hidden, muted window): the switch off and on, the button, its menu and the message.
// Run: npx electron tools/check-swap-clip.cjs [--shots <folder>]
const path = require('path');
const fs = require('fs');
const assert = require('assert/strict');
const { app, BrowserWindow } = require('electron');
const shots = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : '';

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1100, height: 760, useContentSize: true });
    const page = win.webContents;
    page.setAudioMuted(true);
    win.setMenu(null);
    const run = code => page.executeJavaScript(code);
    const sleep = ms => new Promise(done => setTimeout(done, ms));
    const until = async code => {
        for (const end = Date.now() + 8000; !(await run(code));) {
            if (Date.now() > end) assert.fail('timed out: ' + code);
            await sleep(50);
        }
    };
    page.debugger.attach();
    const mouse = (type, { x, y }, button = 'left') => page.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button, buttons: type === 'mouseReleased' ? 0 : button === 'left' ? 1 : 2, clickCount: 1 });
    const middle = selector => run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    const hover = async selector => { await mouse('mouseMoved', await middle(selector)); await sleep(200); };
    const click = async (selector, button = 'left') => {
        const at = await middle(selector);
        await mouse('mouseMoved', at);
        await mouse('mousePressed', at, button);
        await mouse('mouseReleased', at, button);
        await sleep(200);
    };
    const shot = async name => {
        if (!shots) return;
        for (let i = 0; i < 2; i++) { await sleep(350); fs.writeFileSync(path.join(shots, name + '.png'), (await page.capturePage()).toPNG()); }
    };
    const open = async (query, theme) => {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'browse', ...query } });
        await until(`!!document.querySelector('.card .badge.dur')`);
        if (theme === 'light') await run(`document.documentElement.dataset.theme = 'light'; 0`);
        await sleep(500);
    };
    const first = '.vcard';
    const swapButton = `${first} [data-act=swap]`;
    const toasts = `[...document.querySelectorAll('.toast')].map(t => ({ text: t.querySelector('span').textContent, buttons: [...t.querySelectorAll('button')].map(b => b.textContent) }))`;
    const menuEntry = `(() => { const b = [...document.querySelectorAll('#cardMenu .mi')].find(m => m.textContent === 'Swap clip'); return b ? { disabled: b.disabled, title: b.title } : null; })()`;
    let failed = false;
    try {
        await open({});
        await hover(first);
        assert.equal(await run(`document.querySelectorAll('[data-act=swap], .short').length`), 0, 'switch off: nothing changed');
        assert.equal(await run(`document.querySelector('#swapSel').hidden`), true);
        await click(first, 'right');
        assert.equal(await run(menuEntry), null, 'switch off: no menu entry');

        // Sample lengths differ, so the spot is made longer than all of them: every video length turns yellow.
        await open({ swap: 'one' });
        await until(`!document.querySelector('#swapSel').hidden`);
        const lengths = await run(`[...document.querySelectorAll('.vcard .badge.dur')].map(b => [b.textContent, b.classList.contains('short')])`);
        const seconds = text => text.split(':').reduce((sum, n) => sum * 60 + parseFloat(n), 0);
        for (const [text, short] of lengths) assert.equal(short, seconds(text) < 3.95, `${text} against a 4 s spot`);

        for (const theme of ['dark', 'light']) {
            await open({ swap: 'one' }, theme);
            await until(`!document.querySelector('#swapSel').hidden`);
            assert.equal(await run(`document.querySelector('#swapSel').textContent`), 'Selected in Resolve: Ocean waves, 4.0 s');
            await hover(first);
            await until(`!!document.querySelector('${swapButton}')`);
            assert.deepEqual(await run(`[...document.querySelector('${first} .hovacts').children].map(b => b.dataset.act)`), ['swap', 'add', 'import']);
            await shot(`card-${theme}`);
            await click(swapButton, 'right');
            assert.deepEqual(await run(`[...document.querySelectorAll('#cardMenu.swap-menu .mi')].map(b => b.getAttribute('aria-label'))`), ['Swap only the sound', 'Swap only the picture']);
            await shot(`menu-${theme}`);
            await run(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); 0`);
            await click(swapButton);
            await until(`document.querySelectorAll('.toast button').length === 2`);
            const [message] = await run(toasts);
            assert.match(message.text, /^Swapped “Ocean waves” for “.+”\. Random part, 3\.2–7\.2 s of the file\. The old sound stayed\./);
            assert.deepEqual(message.buttons, ['Remove old sound', 'Swap back']);
            await shot(`message-${theme}`);
            await run(`[...document.querySelectorAll('.toast button')].find(b => b.textContent === 'Remove old sound').click(); 0`);
            await until(`[...document.querySelectorAll('.toast span')].some(s => s.textContent === 'Old sound removed.')`);
            await run(`[...document.querySelectorAll('.toast button')].find(b => b.textContent === 'Swap back').click(); 0`);
            await until(`[...document.querySelectorAll('.toast span')].some(s => s.textContent === 'Swapped back.')`);

        }

        // Music rows (inside an album) get the same button.
        for (const theme of ['dark', 'light']) {
            await open({ swap: 'one' }, theme);
            await run(`document.querySelector('#scopeTabs [data-scope=folders]').click(); 0`);
            await run(`document.querySelector('#kindChips [data-kind=music]').click(); 0`);
            await until(`!!document.querySelector('.card.is-album')`);
            await run(`document.querySelector('.card.is-album').click(); 0`);
            await until(`!!document.querySelector('.card.strk')`);
            await hover('.card.strk');
            await until(`!!document.querySelector('.card.strk .ha [data-act=swap]')`);
            await shot(`row-${theme}`);
        }

        await open({ swap: 'several' });
        await hover(first);
        await until(`!!document.querySelector('${swapButton}')`);
        assert.deepEqual(await run(`(() => { const b = document.querySelector('${swapButton}'); return [b.getAttribute('aria-disabled'), b.title]; })()`), ['true', 'Select one clip to swap']);
        await click(swapButton);
        assert.equal(await run(`document.querySelectorAll('.toast').length`), 0, 'a grey button does nothing');

        await open({ swap: 'none' });
        await hover(first);
        assert.equal(await run(`document.querySelector('${swapButton}')`), null);
        await click(first, 'right');
        assert.deepEqual(await run(menuEntry), { disabled: true, title: 'Select a clip on the Resolve timeline first' });
        console.log('swap clip: ok');
    } catch (e) { failed = true; console.error(e); }
    app.exit(failed ? 1 : 0);
});
