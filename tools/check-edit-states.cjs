// Edit library in every state: empty, one item, thousands, loading, load error, save failure, long names,
// missing covers, narrow window; all four media types. Mock library, muted window.
// Run: npx electron tools/check-edit-states.cjs [--shots <dir>]   (--shots shows the window and saves one PNG per state)
const path = require('path');
const fs = require('fs');
const assert = require('assert/strict');
const { app, BrowserWindow } = require('electron');

const shotDir = process.argv.includes('--shots') ? process.argv[process.argv.indexOf('--shots') + 1] : null;
if (shotDir) fs.mkdirSync(shotDir, { recursive: true });

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: !!shotDir, focusable: !shotDir, width: 1280, height: 800, useContentSize: true });
    const page = win.webContents, errors = [];
    page.setAudioMuted(true);
    page.on('console-message', e => { if (e.level === 'error') errors.push(e.message + ' @' + e.lineNumber); });
    let step = 'start', failed = false;
    const q = JSON.stringify;
    const run = code => page.executeJavaScript(code).catch(e => { console.error('STEP', step, code.slice(0, 300)); throw e; });
    // Waits until the expression is truthy and returns it.
    const until = (code, ms = 8000) => run(`new Promise((done, fail) => { const end = Date.now() + ${ms}, poll = () => { const v = (${code}); if (v) done(v); else if (Date.now() > end) fail(new Error('timeout: ' + ${q(code.slice(0, 160))})); else setTimeout(poll, 40); }; poll(); })`);
    const settle = (ms = 400) => run(`new Promise(done => setTimeout(done, ${ms}))`);
    const click = selector => run(`document.querySelector(${q(selector)}).click(); 0`);
    const shot = async name => { if (!shotDir) return; await settle(); fs.writeFileSync(path.join(shotDir, name + '.png'), (await page.capturePage()).toPNG()); };
    const editing = `document.body.classList.contains('editing')`;
    // Reloads the panel in edit mode; `stubs` (statements using the window.stockAPI as `a`) apply, then edit mode is re-entered.
    const load = async (stubs = '') => {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'edit-preview' } });
        await until(`${editing} && document.querySelector('#treeBody .fr-node')`);
        await page.insertCSS('* { transition: none !important; animation: none !important; }');
        if (stubs) {
            await run(`(() => { const a = window.stockAPI; ${stubs} })()`);
            await click('#editFinish');
            await until(`!${editing}`);
            await click('#editLibraryBtn');
            await until(editing);
        }
    };
    const kind = async k => { await click(`button[role="tab"][data-kind="${k}"]`); await settle(); };
    const overflow = () => run(`(() => { const s = document.querySelector('#scroller'); return { x: s.scrollWidth - s.clientWidth, page: document.documentElement.scrollWidth - innerWidth }; })()`);
    const emptyText = () => run(`document.querySelector('#empty').hidden ? '' : document.querySelector('#empty').textContent`);
    const EMPTY = { video: 'No series yet', music: 'No albums yet', audio: 'No packs yet', image: 'No galleries yet' };
    const NONE = `a.search = async () => ({ items: [], hasMore: false, total: 0 }); a.organizationTree = async () => ({ revision: 1, franchises: [], loose: [] });
        a.organizationUngrouped = async () => ({ revision: 1, total: 0, matching: 0, items: [], hasMore: false, offset: 0, limit: 40 });`;
    // Wraps api.search so its items go through `fn` (source of items => items).
    const MAP = fn => `{ const search = a.search; a.search = async (...args) => { const r = await search(...args); return { ...r, items: (${fn})(r.items) }; }; }`;

    try {
        // ---- empty: every type names its own word ----
        step = 'empty';
        await load(NONE);
        for (const k of ['music', 'video', 'audio', 'image']) {
            step = 'empty ' + k;
            await kind(k);
            await until(`!document.querySelector('#empty').hidden`);
            const t = await emptyText();
            assert.ok(t.includes(EMPTY[k]), `${k}: "${t}" says ${EMPTY[k]}`);
            assert.ok(t.includes('Ungrouped is empty too'), `${k}: the tray is empty too`);
            assert.equal(await run(`document.querySelectorAll('#grid .card').length`), 0, `${k}: no cards`);
            if (k === 'music') await shot('empty');
        }

        // ---- loading: skeleton cards, no error, no empty text ----
        step = 'loading';
        await load();
        await run(`(() => { const a = window.stockAPI, search = a.search; a.search = (...x) => new Promise(r => setTimeout(() => r(search(...x)), 2500)); })()`);
        await click('#editFinish');
        await until(`!${editing}`);
        await click('#editLibraryBtn');
        await until(`document.querySelector('#grid .skeleton')`);
        assert.equal(await emptyText(), '', 'loading shows no empty text');
        assert.equal(await run(`!!document.querySelector('.err-card')`), false, 'loading is not an error');
        await shot('loading');
        await until(`document.querySelector('#grid .fr.band') && !document.querySelector('#grid .skeleton')`);

        // ---- load error: a message, Try again, Back to browsing; no stale tree ----
        step = 'load error';
        await load(`a.search = async () => { throw new Error('The library file is locked.'); }; a.organizationTree = async () => { throw new Error('locked'); };`);
        await until(`document.querySelector('.err-card')`);
        const err = await run(`document.querySelector('.err-card').textContent`);
        assert.ok(err.includes('Couldn’t read the library') && err.includes('The library file is locked.'), err);
        assert.deepEqual(await run(`[...document.querySelectorAll('.err-card button')].map(b => b.textContent.trim())`), ['Try again', 'Back to browsing']);
        assert.equal(await run(`document.querySelectorAll('#treeBody .fr-node, #treeBody .tnode').length`), 0, 'no stale tree rows');
        assert.ok(!(await emptyText()).includes('No albums yet'), 'an error is not "no albums"');
        await shot('error');
        await click('.err-card .btn:not(.primary)');
        await until(`!${editing}`);

        // ---- one item ----
        step = 'one item';
        await load(MAP('items => items.slice(0, 1)'));
        await until(`document.querySelectorAll('#grid .card').length >= 1`);
        assert.equal(await run(`document.querySelectorAll('#grid .fr.band').length`), 1, 'one item: one franchise band');
        assert.deepEqual(await overflow(), { x: 0, page: 0 }, 'one item: no sideways scroll');
        await shot('one-item');

        // ---- long names and missing covers ----
        step = 'long names';
        const LONG = 'An extraordinarily long album title that keeps going and going well past any sensible width ';
        await load(MAP(`items => items.map(i => ({ ...i, title: ${q(LONG)}.repeat(3) + i.title, cover: null, thumb: null, image: null }))`));
        await until(`document.querySelector('#grid .card')`);
        assert.deepEqual(await overflow(), { x: 0, page: 0 }, 'long names: no sideways scroll');
        assert.ok(await run(`[...document.querySelectorAll('#grid .card')].every(c => c.getBoundingClientRect().width < 400)`), 'long names: cards keep their width');
        assert.equal(await run(`document.querySelectorAll('#grid .card img[src=""], #grid .card img:not([src])').length`), 0, 'missing covers: no empty image tags');
        await shot('long-names');
        for (const k of ['video', 'audio', 'image']) { await kind(k); assert.deepEqual(await overflow(), { x: 0, page: 0 }, `long names, ${k}`); }

        // ---- narrow window ----
        step = 'narrow';
        await load();
        win.setContentSize(760, 800);
        await until(`innerWidth === 760`);
        await settle();
        for (const k of ['music', 'video', 'audio', 'image']) { await kind(k); assert.equal((await overflow()).page, 0, `narrow ${k}: the page does not scroll sideways`); if (k === 'music') await shot('narrow'); }
        win.setContentSize(1280, 800);
        await until(`innerWidth === 1280`);

        // ---- thousands of groups: the grid stays quick ----
        step = 'thousands';
        const t0 = Date.now();
        await load(`{ const search = a.search; a.search = async (...args) => { const r = await search(...args); const t = r.items.find(i => i.group); if (!t || !document.body.classList.contains('editing')) return r;
            const many = Array.from({ length: 3000 }, (_, n) => ({ ...t, key: 'folders:group:many' + n, title: 'Group ' + n, group: { ...t.group, id: 'many' + n }, playlist: undefined }));
            return { ...r, items: r.items.concat(many), total: r.items.length + 3000 }; }; }`);
        
        await until(`document.querySelectorAll('#grid .card').length > 5`, 20000).catch(async e => { console.error(await run(`document.querySelector('#grid').innerHTML.length + ' ' + document.querySelectorAll('#grid > *').length + ' ' + document.querySelector('#grid').className + ' ' + [...document.querySelectorAll('#grid .card')].length`)); throw e; });
        const paint = Date.now() - t0;
        const cards = await run(`document.querySelectorAll('#grid .card').length`);
        const scroll = await run(`(() => { const s = document.querySelector('#scroller'); const t = performance.now(); for (let i = 0; i < 20; i++) { s.scrollTop += 900; s.offsetHeight; document.querySelector('#grid').getBoundingClientRect(); } return performance.now() - t; })()`);
        console.log(`thousands: ${await run("document.querySelectorAll('#grid .fr.band').length")} bands, ${await run("document.querySelectorAll('#grid *').length")} nodes, ${cards} cards, painted in ${paint} ms, 20 scroll steps in ${Math.round(scroll)} ms`);
        assert.ok(paint < 6000, `3,000 groups paint in ${paint} ms`);
        assert.ok(scroll / 20 < 100, `scrolling averages ${Math.round(scroll / 20)} ms a frame`);
        await shot('thousands');

        // ---- save failure: the toast says why and nothing changes ----
        step = 'save failure';
        await load(`a.editSteps = async () => { throw new Error('The disk is full.'); }; a.editGroup = async () => { throw new Error('The disk is full.'); };`);
        const first = `#grid .card[data-key^="folders:group:"]`;
        await until(`document.querySelector(${q(first)})`);
        const title = () => run(`document.querySelector(${q(first)}).textContent`);
        const before = await title();
        await run(`{ const el = document.querySelector(${q(first)}); el.focus(); el.dispatchEvent(new MouseEvent('click', { bubbles: true })); } 0`);
        await run(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })); 0`);
        await until(`document.querySelector('input.ren')`);
        await run(`{ const i = document.querySelector('input.ren'); i.value = 'Renamed'; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); } 0`);
        await until(`[...document.querySelectorAll('#toasts .toast')].some(t => t.textContent.includes('The disk is full.'))`);
        assert.equal(await title(), before, 'a failed save changes nothing');
        await shot('save-failure');

        assert.deepEqual(errors.filter(e => !/net::ERR|favicon|Failed to load resource/.test(e)), [], 'no console errors');
        console.log('edit states OK');
    } catch (e) {
        console.error('FAIL at', step, '\n', e.message);
        if (shotDir) try { fs.writeFileSync(path.join(shotDir, 'fail.png'), (await page.capturePage()).toPNG()); } catch {}
        failed = true;
    }
    app.exit(failed ? 1 : 0);
});
