// Saved searches on the mock library (hidden, muted window): the search box's dropdown and star.
// Run: npx electron tools/check-saved-searches.cjs [folder to put screenshots in]
const path = require('path');
const fs = require('fs');
const assert = require('assert/strict');
const { app, BrowserWindow } = require('electron');

const shots = process.argv.slice(2).find(a => !a.startsWith('-') && !a.endsWith('.cjs'));

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true });
    const page = win.webContents;
    page.setAudioMuted(true);
    win.setMenu(null);
    const run = code => page.executeJavaScript(code);
    const sleep = ms => new Promise(done => setTimeout(done, ms));
    const until = async code => {
        const end = Date.now() + 8000;
        while (!(await run(code))) {
            if (Date.now() > end) assert.fail('timed out: ' + code);
            await sleep(50);
        }
    };
    page.debugger.attach();
    const mouse = (type, x, y) => page.debugger.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
    const click = async selector => {
        const r = await run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
        await mouse('mousePressed', r.x, r.y);
        await mouse('mouseReleased', r.x, r.y);
        await sleep(150);
    };
    const key = async (k, code = k) => {
        const text = k === 'Enter' ? '\r' : undefined;
        const windowsVirtualKeyCode = { Enter: 13, Escape: 27, ArrowDown: 40 }[k];
        await page.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, text, windowsVirtualKeyCode });
        await page.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode });
        await sleep(150);
    };
    const type = async text => { await page.debugger.sendCommand('Input.insertText', { text }); await sleep(150); };
    const open = async () => {
        await run(`document.querySelector('#q').blur(); 0`);
        await sleep(100);
        await click('#q');
        await until(`!document.querySelector('#savedList').hidden`);
    };
    const clearBox = async () => { await run(`document.querySelector('#q').focus(); document.querySelector('#qClear').click(); 0`); await sleep(500); };
    const names = () => run(`[...document.querySelectorAll('#savedList .mi.sv .name')].map(e => e.textContent)`);
    const recents = () => run(`[...document.querySelectorAll('#savedList .mi:not(.sv) .name')].map(e => e.textContent)`);
    const hidden = selector => run(`document.querySelector(${JSON.stringify(selector)}).hidden`);
    const search = async q => { await clearBox(); await type(q); await key('Enter'); await sleep(500); };
    const row = n => `#savedList .mi.sv:nth-of-type(${n})`;
    const rowBox = name => run(`(() => { const r = [...document.querySelectorAll('#savedList .mi.sv')].find(e => e.querySelector('.name').textContent === ${JSON.stringify(name)}).getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height / 2 }; })()`);
    const act = (name, title) => run(`[...document.querySelectorAll('#savedList .mi.sv')].find(e => e.querySelector('.name').textContent === ${JSON.stringify(name)}).querySelector('[title=${title}]').click(); 0`);
    const where = () => run(`({ scope: document.querySelector('#scopeTabs button.on').dataset.scope, kind: document.querySelector('#kindChips button[aria-checked="true"]').dataset.kind, q: document.querySelector('#q').value,
        filters: document.querySelector('#filtersCount').hidden ? 0 : Number(document.querySelector('#filtersCount').textContent) })`);
    let failed = false;
    try {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'browse' } });
        await until(`!!document.querySelector('.card')`);
        await sleep(500);

        await open();
        assert.match(await run(`document.querySelector('#savedList .none').textContent`), /No saved searches yet/);
        assert.equal(await hidden('#qStar'), true, 'nothing to save on an empty search');

        await search('drone');
        assert.equal(await hidden('#savedList'), true, 'Enter closes the list');
        assert.equal(await hidden('#qStar'), false);
        await click('#qStar');
        assert.equal(await run(`document.querySelector('#qStar').classList.contains('on')`), true, 'the star fills');
        await open();
        assert.deepEqual(await names(), ['drone'], 'saved');
        assert.deepEqual(await recents(), ['drone'], 'the search shows under Recent');

        await search('whoosh');
        await click('#qStar');
        await search('rain');
        await click('#qStar');
        await clearBox();
        await type('who');
        assert.deepEqual([await names(), await recents()], [['whoosh'], ['whoosh']], 'typing narrows');
        await type(' /');
        assert.equal(await hidden('#savedList'), true, '/ hides the list');
        assert.equal(await hidden('#slashList'), false, 'for the filter list');
        assert.equal(await run(`document.querySelector('#q').getAttribute('aria-expanded')`), 'true');
        await key('Escape');

        // A Library search with 4K, run from Online.
        await clearBox();
        await run(`document.querySelector('button[data-scope="folders"]').click(); 0`);
        await sleep(1200);
        await run(`document.querySelector('#filtersBtn').click(); 0`);
        await run(`document.querySelector('#filtersPanel [data-key="minQuality"][data-value="4k"]').click(); 0`);
        await sleep(500);
        await run(`document.querySelector('#filtersBtn').click(); 0`);
        await click('#qStar');
        const library = await where();
        await run(`document.querySelector('button[data-scope="online"]').click(); 0`);
        await sleep(1200);
        await run(`document.querySelector('#kindChips button[data-kind="image"]').click(); 0`);
        await sleep(1200);
        const run4k = async () => {
            await open();
            await click(row(5)); // headings come first among the list's divs
            await sleep(1500);
            assert.deepEqual(await where(), library);
        };
        await open();
        assert.equal(await run(`document.querySelector(${JSON.stringify(row(5))}).querySelector('.name').textContent`), 'Video · 4K');
        await run(`document.querySelector('#q').blur(); 0`);
        await run4k();
        await open();
        await act('drone', 'Rename');
        await sleep(100);
        await type('My drone');
        await key('Enter');
        assert.ok((await names()).includes('My drone'), 'Enter keeps the new name');
        await act('My drone', 'Rename');
        await sleep(100);
        await type('nope');
        await key('Escape');
        assert.ok((await names()).includes('My drone'), 'Esc cancels');
        assert.equal(await hidden('#savedList'), false);

        const before = await names();
        await act('whoosh', 'Delete');
        assert.deepEqual(await names(), before.filter(n => n !== 'whoosh'));
        await click('#toasts .toast button');
        assert.deepEqual(await names(), before, 'Undo puts it back in its place');
        assert.equal(await hidden('#savedList'), false, 'Undo keeps the list open');

        const from = await rowBox(before[2]), to = await rowBox(before[0]);
        await mouse('mousePressed', from.x, from.y);
        await mouse('mouseMoved', to.x, to.y - 8);
        await mouse('mouseReleased', to.x, to.y - 8);
        await sleep(300);
        const moved = [before[2], before[0], before[1], ...before.slice(3)];
        assert.deepEqual(await names(), moved, 'dragging changes the order');
        await open();
        assert.deepEqual(await names(), moved, 'and it stays');

        if (shots) {
            await run(`document.querySelector('#toasts').replaceChildren(); 0`);
            fs.writeFileSync(path.join(shots, 'saved-1280.png'), (await page.capturePage()).toPNG());
            win.setContentSize(700, 800);
            await sleep(600);
            await open();
            fs.writeFileSync(path.join(shots, 'saved-700.png'), (await page.capturePage()).toPNG());
            win.setContentSize(1280, 800);
            await sleep(600);
        }

        // A restart with search defaults of the user's own: the saved values still win.
        const stored = {
            searchDefaults: { version: 1, common: { minQuality: '720p', sort: 'latest' }, media: {}, sites: {}, siteMedia: {} },
            savedSearches: [{ id: 'x', name: 'Night', q: 'night', site: 'all', kind: 'video', path: '', filters: { minQuality: '4k' } }],
            recentSearches: ['night'],
        };
        await page.debugger.sendCommand('Page.enable');
        await page.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(window, 'stockAPI', { configurable: true, get() {}, set(api) {
            const state = api.state, search = api.search;
            api.state = async () => { const s = await state(); return { ...s, settings: { ...s.settings, ...${JSON.stringify(stored)} } }; };
            api.search = params => { window.searched = params; return search(params); };
            Object.defineProperty(window, 'stockAPI', { configurable: true, writable: true, value: api });
        } });` });
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'browse' } });
        await until(`!!document.querySelector('.card')`);
        await sleep(500);
        await open();
        assert.deepEqual([await names(), await recents()], [['Night'], ['night']], 'saved and recent searches load with the settings');
        await run(`window.searched = null; 0`);
        await click('#savedList .mi.sv');
        await until(`window.searched?.query === 'night'`);
        assert.deepEqual(await run(`[window.searched.filters.minQuality, window.searched.sort]`), ['4k', 'popular']);

        await run(`document.querySelector('#q').blur(); document.querySelector('button[data-scope="collections"]').click(); 0`);
        await sleep(1200);
        assert.equal(await hidden('#qStar'), true, 'no star in Collections');
        await click('#q');
        assert.equal(await hidden('#savedList'), true, 'and no list');
        console.log('Saved searches: all checks passed');
    } catch (e) { failed = true; console.error(e); }
    app.exit(failed ? 1 : 0);
});
