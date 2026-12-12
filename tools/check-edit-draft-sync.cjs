// Real renderer and disposable mock draft: first groups, history, rename, save and discard.
// Run: npx electron tools/check-edit-draft-sync.cjs
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'stock-edit-draft-sync-')));
app.commandLine.appendSwitch('remote-debugging-port', '19847');
app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800 });
    const page = win.webContents, q = JSON.stringify;
    page.setAudioMuted(true);
    page.setBackgroundThrottling(false);
    const run = code => page.executeJavaScript(code);
    const until = code => run(`new Promise((resolve, reject) => { const end = Date.now() + 7000; const poll = () => { const value = (${code}); if (value) resolve(value); else if (Date.now() > end) reject(new Error('timeout: ' + ${q(code)})); else setTimeout(poll, 30); }; poll(); })`);
    const click = selector => run(`document.querySelector(${q(selector)}).click(); 0`);
    const editing = `document.body.classList.contains('editing')`;
    const treeNames = `Array.from(document.querySelectorAll('#treeBody .loose-node .nm'), e => e.textContent)`;
    const gridNames = `Array.from(document.querySelectorAll('#grid .card .t, #grid .card .title'), e => e.textContent)`;
    const agree = async names => {
        await until(`JSON.stringify(${treeNames}) === ${q(JSON.stringify(names))} && JSON.stringify(${gridNames}) === ${q(JSON.stringify(names))}`);
        assert.equal(await run(`document.querySelector('#empty').hidden`), names.length > 0, 'empty message follows groups');
    };
    const nameInput = async (selector, name) => {
        await until(`document.querySelector(${q(selector)})`);
        await run(`{ const input = document.querySelector(${q(selector)}); input.value = ${q(name)}; input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); } 0`);
    };
    const menu = async (selector, prefix) => {
        await run(`document.querySelector(${q(selector)}).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 500, clientY: 300 })); 0`);
        const button = `[...document.querySelectorAll('#cardMenu [role=menuitem]')].find(e => e.textContent.startsWith(${q(prefix)}))`;
        await until(button);
        await run(`${button}.click(); 0`);
    };
    try {
        const files = ['image', 'video'].flatMap(division => [1, 2].map(n => ({ key: `folders:${division}:${n}`, title: `${division} ${n}`, source: 'folders', kind: division, division, category: division, downloaded: 'on disk', groupId: null })));
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { orgFixture: 'repair' } });
        page.debugger.attach('1.3');
        await page.debugger.sendCommand('Page.enable');
        await page.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: `
            sessionStorage.setItem('stock-corrections-fixture', ${q(JSON.stringify({ revision: 1, groups: [], sections: [], files }))});
            window.draftSaves = 0; window.librarySearches = 0;
            Object.defineProperty(window, 'stockAPI', { configurable: true, set(api) {
                // Mock group cards omit the shared card schema's string tags and group label.
                const search = api.search; api.search = async options => { if (options.site === 'folders') window.librarySearches++; const result = await search(options); return { ...result, items: result.items.map(i => i.group ? { ...i, tags: '', group: { ...i.group, album: i.title } } : i) }; };
                const save = api.draftSave; api.draftSave = (...args) => { window.draftSaves++; return save(...args); };
                Object.defineProperty(window, 'stockAPI', { value: api, writable: true, configurable: true });
            } });` });
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { orgFixture: 'repair' } });
        await until(`document.querySelector('#scopeTabs [data-scope="folders"]')`);
        await click('#scopeTabs [data-scope="folders"]');
        await until(`!document.querySelector('#editLibraryBtn').hidden`);
        await click('#editLibraryBtn');
        await until(editing);
        for (const kind of ['image', 'video']) {
            await click(`#editKinds [data-kind="${kind}"]`);
            await until(`document.querySelector('#ungroupedList .titem') && !document.querySelector('#empty').hidden`);
            await agree([]);
            const saves = await run('window.draftSaves');
            const searches = await run('window.librarySearches');
            await menu('#ungroupedList .titem', kind === 'image' ? 'New gallery' : 'New series');
            await nameInput('#grid input.ren', 'First group');
            await agree(['First group']);
            await until(`!document.querySelector('#editUndo').disabled`);
            await click('#editUndo');
            await agree([]);
            await until(`!document.querySelector('#editRedo').disabled`);
            await click('#editRedo');
            await agree(['First group']);
            await menu('#grid .card', 'Rename');
            await nameInput('#grid input.ren', 'Renamed group');
            await agree(['Renamed group']);
            await click('#editUndo');
            await agree(['First group']);
            await click('#editRedo');
            await agree(['Renamed group']);
            assert.equal(await run('window.draftSaves'), saves, 'local edits and history never save');
            assert.equal(await run('window.librarySearches'), searches, 'local edits and history never reload the library');
            await click('#editFinish');
            await until(`!${editing}`);
            await run('new Promise(resolve => setTimeout(resolve, 500))');
            assert.equal(await run('window.draftSaves'), saves + 1, 'Done saves once');
            await click('#editLibraryBtn');
            await until(editing);
            await agree(['Renamed group']);
            await menu('#grid .card', 'Rename');
            await nameInput('#grid input.ren', 'Discard this');
            await agree(['Discard this']);
            await run(`document.activeElement.blur(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 0`);
            if (!await run(`!!document.querySelector('dialog[open]')`)) await run(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); 0`);
            await until(`[...document.querySelectorAll('dialog[open] button')].find(e => e.textContent === 'Discard')`);
            await run(`[...document.querySelectorAll('dialog[open] button')].find(e => e.textContent === 'Discard').click(); 0`);
            await until(`!${editing}`);
            await run('new Promise(resolve => setTimeout(resolve, 500))');
            await click('#editLibraryBtn');
            await until(editing);
            await agree(['Renamed group']);
            assert.equal(await run('window.draftSaves'), saves + 1, 'discard never saves');
            console.log(`${kind}: first group, undo, redo, rename, Done, reopen and discard OK`);
        }
        app.exit(0);
    } catch (error) {
        console.error(error.stack);
        console.error(await run(`JSON.stringify({ tree: ${treeNames}, grid: ${gridNames}, toasts: document.querySelector('#toasts').textContent, empty: document.querySelector('#empty').textContent })`).catch(e => e.message));
        app.exit(1);
    }
});
