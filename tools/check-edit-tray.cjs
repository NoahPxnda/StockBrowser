// Edit library's tree and Ungrouped tray, on the mock library with 3,000 loose files (hidden, muted window):
// the tray holds them all with few tiles, filters, selects, widens and folds; the tree jumps; narrow windows use drawers.
// Run: npx electron tools/check-edit-tray.cjs
const path = require('path');
const assert = require('assert/strict');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true });
    const page = win.webContents, errors = [];
    page.setAudioMuted(true);
    page.on('console-message', e => { if (e.level === 'error') errors.push(e.message + ' @' + e.lineNumber); });
    const run = code => page.executeJavaScript(code).catch(e => { console.error('STEP', code.slice(0, 300)); throw e; });
    // Waits until the expression is truthy and returns it.
    const until = code => run(`new Promise((done, fail) => { const end = Date.now() + 5000, poll = () => { const v = (${code}); if (v) done(v); else if (Date.now() > end) fail(new Error(${JSON.stringify(code)})); else setTimeout(poll, 50); }; poll(); })`);
    const settle = () => run('new Promise(done => setTimeout(done, 500))');
    const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click(); 0`);
    const type = (selector, value) => run(`{ const i = document.querySelector(${JSON.stringify(selector)}); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); } 0`);
    const pressU = () => run(`document.activeElement.blur(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'u', code: 'KeyU', bubbles: true, cancelable: true })); 0`);
    const inView = selector => `(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r && r.height && r.bottom > 0 && r.top < innerHeight; })()`;
    const shown = selector => run(`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return r.width > 0 && r.right > 0 && r.left < innerWidth; })()`);
    const resize = async width => { win.setContentSize(width, 800); await until(`innerWidth === ${width}`); await settle(); };
    // The whole list is there, few tiles exist, the end can be reached and no loose card is in the grid.
    const full = async kind => {
        await until(`document.querySelector('#ungroupedList')?.getAttribute('data-count') === '3000' && document.querySelector('.titem')`);
        assert.ok(await run(`document.querySelectorAll('.titem').length`) < 200, `${kind}: only tiles in view exist`);
        await run(`{ const b = document.querySelector('#ungroupedList'); b.scrollTop = b.scrollHeight; } 0`);
        await until(`[...document.querySelectorAll('.titem')].some(t => t.title === 'Loose 2999')`);
        assert.equal(await run(`document.querySelectorAll('#grid .loose-file, #grid [data-key^="check:"]').length`), 0, `${kind}: no loose file in the grid`);
    };
    const open = async kind => {
        await click(`button[role="tab"][data-kind="${kind}"]`);
        await full(kind);
        await click('#editFinish');
        await until(`!document.body.classList.contains('editing')`);
        await click('#editLibraryBtn');
        await until(`document.body.classList.contains('editing')`);
        await full(`${kind}, reopened`);
    };
    try {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'edit-preview' } });
        await until(`document.body.classList.contains('editing') && document.querySelector('#treeBody .fr-node')`);
        await page.insertCSS('* { transition: none !important; }'); // a hidden window does not advance transitions
        await run(`window.stockAPI.organizationUngrouped = async ({ division, offset = 0, limit = 40 }) => {
            const kind = division === 'music' ? 'audio' : division;
            const items = Array.from({ length: Math.min(limit, 3000 - offset) }, (_, n) => ({ key: 'check:' + division + ':' + (offset + n), source: 'folders', kind, category: kind, division, title: 'Loose ' + String(offset + n).padStart(4, '0') }));
            return { revision: 1, canUndo: false, restart: false, offset, limit, total: 3000, matching: 3000, items, hasMore: offset + items.length < 3000 };
        }; 0`);
        await click('#editFinish');
        await until(`!document.body.classList.contains('editing')`);
        await click('#editLibraryBtn');
        await until(`document.body.classList.contains('editing')`);
        await open('video');
        await open('image');
        assert.ok(await run(`(() => { const b = document.querySelector('#ungroupedList'), edge = b.getBoundingClientRect().left + b.clientWidth; return [...b.querySelectorAll('.titem')].every(t => t.getBoundingClientRect().right <= edge - 7); })()`), 'image tiles keep clear of the scrollbar');
        await open('music'); // the fixture's franchises are music

        await type('#trayq', 'Loose 29');
        await until(`document.querySelector('#ungroupedList').getAttribute('data-count') === '100'`);
        assert.equal(await run(`document.querySelector('#trayAll').textContent`), 'Select 100');
        assert.equal(await run(`document.querySelector('#trayCount').textContent`), '100 of 3000', 'D-13: the count follows the filter');
        await click('#trayAll');
        await until(`document.querySelector('#trayAll').textContent === 'Clear' && document.querySelector('.titem.picked[aria-pressed="true"]')`);
        await click('#trayAll');
        await until(`!document.querySelector('.titem.picked')`);
        await click('#trayqClear');
        await until(`document.querySelector('#ungroupedList').getAttribute('data-count') === '3000'`);
        assert.equal(await run(`document.querySelector('#trayCount').textContent`), '3000', 'D-13: no filter, the total');

        // Tree: a franchise opens in the grid; a loose file found by name shows in the tray.
        await until(`document.querySelector('#treeBody .fr-node')`);
        const franchise = await run(`document.querySelector('#treeBody .fr-node').getAttribute('data-f')`);
        await click('#treeBody .fr-node');
        const band = `#grid .fr.band[data-key="${franchise}"]`;
        await until(`document.querySelector(${JSON.stringify(band + ' .card.alb')})`);
        await until(inView(band + ' > .fr-head'));
        await type('#treeq', 'Loose 1500');
        await until(`document.querySelector('#treeBody .tnode.res')`);
        await click('#treeBody .tnode.res');
        await until(`document.querySelector('.titem.picked[data-key="check:music:1500"]')`);
        await until(inView('.titem[data-key="check:music:1500"]'));
        await type('#treeq', '');

        await click('#trayWiden');
        const share = await run(`document.querySelector('#ungroupedSide').offsetWidth / document.querySelector('#mainRow').offsetWidth`);
        assert.ok(Math.abs(share - 0.5) < 0.01, `widened to half, got ${share}`);
        await click('#trayWiden');

        // B-8: dragging to the maximum must not change what Narrow returns to.
        const narrow = await run(`document.querySelector('#ungroupedSide').offsetWidth`);
        const edge = (type, x) => run(`{ const t = ${type === 'pointerdown' ? `document.querySelector('#ungroupedSide .tray-edge')` : 'window'}; t.dispatchEvent(new PointerEvent('${type}', { bubbles: true, cancelable: true, button: 0, clientX: ${x} })); } 0`);
        const right = await run(`document.querySelector('#ungroupedSide').getBoundingClientRect().right`);
        await edge('pointerdown', right - narrow);
        await edge('pointermove', right - narrow - 10);
        await edge('pointermove', 0);
        await edge('pointerup', 0);
        await click('#trayWiden');
        await until(`!document.querySelector('#ungroupedSide').classList.contains('wide')`);
        assert.equal(await run(`document.querySelector('#ungroupedSide').offsetWidth`), narrow, 'Narrow returns to the width from before the drag');

        // B-3: after scrolling the focused file away, an arrow key moves to the next file.
        await click('#trayqClear');
        await run(`document.querySelector('#ungroupedList').scrollTop = 0; 0`);
        await until(`document.querySelector('.titem[data-key="check:music:0"]')`);
        await click('.titem[data-key="check:music:0"]');
        await until(`document.querySelector('.titem.picked[data-key="check:music:0"]')`);
        await run(`document.querySelector('#ungroupedList').scrollTop = 30000; 0`);
        await until(`!document.querySelector('.titem[data-key="check:music:0"]')`);
        await run(`document.activeElement?.blur(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); 0`);
        await until(`document.querySelector('.titem.picked[data-key="check:music:1"]')`);
        await run(`document.querySelector('#ungroupedList').scrollTop = 0; 0`);

        // B-6: a tray file's menu closes when the tray scrolls.
        await until(`document.querySelector('.titem')`);
        await run(`document.querySelector('.titem').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 300 })); 0`);
        await until(`document.querySelector('#cardMenu:not([hidden])')`);
        await run(`document.querySelector('#ungroupedList').scrollTop = 200; 0`);
        await until(`document.querySelector('#cardMenu').hidden`);
        await run(`document.querySelector('#ungroupedList').scrollTop = 0; 0`);

        await pressU();
        await until(`document.querySelector('#ungroupedSide').hidden && !document.querySelector('#ungroupedRail').hidden`);
        await pressU();
        await until(`!document.querySelector('#ungroupedSide').hidden && document.querySelector('#ungroupedRail').hidden`);
        // B-5 and D-7: the close button shows at full width and folds the tray; the rail says whether it is open.
        assert.equal(await shown('#ungroupedSide .tray-close'), true, '1280px: the tray has a close button');
        await click('#ungroupedSide .tray-close');
        await until(`document.querySelector('#ungroupedSide').hidden && document.querySelector('#ungroupedRail').getAttribute('aria-expanded') === 'false'`);
        await pressU();
        await until(`!document.querySelector('#ungroupedSide').hidden && document.querySelector('#ungroupedRail').getAttribute('aria-expanded') === 'true'`);

        await resize(800);
        assert.equal(await shown('#editTree'), false, '800px: the tree is a closed drawer');
        await click('#editTreeBtn');
        await settle();
        assert.equal(await shown('#editTree'), true, '800px: the drawer opens');
        assert.equal(await run(`document.querySelector('#editTreeBtn').getAttribute('aria-expanded')`), 'true', '800px: the tree button says it is open');
        await run(`document.querySelector('#editTreeBtn').click(); document.querySelector('#grid').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); 0`);
        await settle();
        assert.equal(await shown('#editTree'), false, '800px: the drawer closes');
        assert.equal(await run(`document.querySelector('#editTreeBtn').getAttribute('aria-expanded')`), 'false', '800px: the tree button says it is shut');
        await resize(760);
        assert.ok(await run('document.documentElement.scrollWidth <= innerWidth'), '760px: no sideways scroll');

        await resize(560);
        await until(`!document.querySelector('#ungroupedRail').hidden`);
        await click('#ungroupedRail');
        await until(`!document.querySelector('#ungroupedSide').hidden && document.querySelector('.titem')`);
        assert.equal(await shown('#ungroupedSide .tray-close'), true, '560px: the tray reopens with a close button');
        await click('#ungroupedSide .tray-close');
        await until(`document.querySelector('#ungroupedSide').hidden && !document.querySelector('#ungroupedRail').hidden`);

        assert.deepEqual(errors, [], 'no console errors');
        console.log('edit tray check OK');
        app.exit(0);
    } catch (err) {
        console.error(err.message, errors);
        app.exit(1);
    }
});
