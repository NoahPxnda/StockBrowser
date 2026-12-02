// Edit library's dialogs on the mock library (hidden, muted window): each fits a 720px window below the title bar,
// a click outside closes only the dialogs without edits, and Esc during a reorder cancels the drag alone.
// Run: npx electron tools/check-edit-dialogs.cjs [folder for screenshots]
const path = require('path');
const fs = require('fs');
const assert = require('assert/strict');
const { app, BrowserWindow } = require('electron');

const shots = process.argv.slice(2).find(a => !a.startsWith('-') && !a.endsWith('.cjs') && a !== '.');

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true });
    const page = win.webContents, errors = [];
    page.setAudioMuted(true);
    page.on('console-message', e => { if (e.level === 'error') errors.push(e.message + ' @' + e.lineNumber); });
    let step = 'start';
    const q = JSON.stringify;
    const run = code => page.executeJavaScript(code).catch(e => { console.error('STEP', step, code.slice(0, 300)); throw e; });
    const until = code => run(`new Promise((done, fail) => { const end = Date.now() + 5000, poll = () => { const v = (${code}); if (v) done(v); else if (Date.now() > end) fail(new Error(${q(code)})); else setTimeout(poll, 50); }; poll(); })`);
    const settle = (ms = 300) => run(`new Promise(done => setTimeout(done, ${ms}))`);
    const card = id => `#grid .card[data-key="folders:group:${id}"]`;
    const HEAD = '#grid .fr.band .fr-head';
    const fire = (selector, type, init = {}) => run(`{ const el = document.querySelector(${q(selector)}); el.focus?.({ preventScroll: true }); el.dispatchEvent(new MouseEvent('${type}', ${q({ bubbles: true, cancelable: true, ...init })})); } 0`);
    const key = async (name, mods = {}) => {
        await run(`(document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', ${q({ key: name, bubbles: true, cancelable: true, ...mods })})); 0`);
        await settle(150);
    };
    const pick = async (selector, ctrl = false) => {
        await until(`document.querySelector(${q(selector)})`);
        await fire(selector, 'click', { ctrlKey: ctrl });
        await until(`document.querySelector(${q(selector)})?.classList.contains('picked')`);
    };
    const menu = async (selector, label) => {
        await until(`document.querySelector(${q(selector)})`);
        await fire(selector, 'contextmenu');
        await until(`[...document.querySelectorAll('#cardMenu:not([hidden]) [role=menuitem]')].some(b => b.querySelector('.txt > span').textContent === ${q(label)})`);
        await run(`[...document.querySelectorAll('#cardMenu [role=menuitem]')].find(b => b.querySelector('.txt > span').textContent === ${q(label)}).click(); 0`);
    };
    const clear = async () => {
        await run(`for (const d of document.querySelectorAll('dialog[open]')) { d.close(); d.remove(); } 0`);
        for (let i = 0; i < 4 && await run(`!!document.querySelector('.picked, .qp, .edit-panel, #cardMenu:not([hidden])')`); i++) await key('Escape');
    };
    const openFranchise = async () => {
        await until(`document.querySelector(${q(HEAD)})`);
        if (!await run(`!!document.querySelector(${q(card('a1'))})`)) await fire(HEAD, 'click');
        await until(`document.querySelector(${q(card('a1'))})`);
        await clear();
    };
    const resize = async width => { win.setContentSize(width, 800); await until(`innerWidth === ${width}`); await settle(); };
    const TOP = `[...document.querySelectorAll('dialog[open]')].at(-1)`;
    // The whole dialog is inside the window and below the title bar; nothing in it scrolls sideways.
    const fits = async (name, width) => {
        const m = await run(`(() => { const d = ${TOP}, r = d.getBoundingClientRect(), bar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--titlebar-h')) || 0;
            const wide = [...d.querySelectorAll('.dlg-h, .dlg-b, .dlg-f, .cmb, .cmb-left, .cmb-right, .det, .item-det, .order, .fsecs')].filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.className);
            const f = d.querySelector('.dlg-f')?.getBoundingClientRect();
            return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, bar, wide, foot: f ? f.bottom : 0, w: innerWidth, h: innerHeight, page: document.scrollingElement.scrollHeight - innerHeight }; })()`);
        const at = `${name} at ${width}: ${q(m)}`;
        assert.ok(m.left >= 0 && m.right <= m.w && m.top >= m.bar && m.bottom <= m.h, 'inside the window, below the title bar. ' + at);
        assert.ok(m.foot <= m.bottom + 1, 'the buttons are visible. ' + at);
        assert.deepEqual(m.wide, [], 'no sideways scroll. ' + at);
        assert.ok(m.page <= 0, 'the window behind does not scroll. ' + at);
    };
    const shoot = async name => { if (!shots) return; await settle(250); page.invalidate(); await page.capturePage(); await settle(250); fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, name + '.png'), (await page.capturePage()).toPNG()); };
    // A click on the backdrop reaches the dialog element itself.
    const outside = () => run(`{ const d = ${TOP}; for (const t of ['mousedown', 'mouseup', 'click']) d.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, clientX: 2, clientY: ${TOP}.getBoundingClientRect().top })); } 0`);

    const online = async () => { await menu(card('a1'), 'Change cover…'); await until(`${TOP}?.querySelector('[data-src=online]')`); await run(`${TOP}.querySelector('[data-src=online]').click(); 0`); await until(`${TOP}?.querySelector('.ogrid')`); };
    const DIALOGS = [
        ['combine', false, async () => { await pick(card('a1')); await pick(card('a2'), true); await key('m'); }],
        ['group-details', false, () => menu(card('a1'), 'Details…')],
        ['franchise-details', false, () => menu(HEAD, 'Details…')],
        ['item-details', false, () => menu('.titem', 'Details…')],
        ['cover-search', false, online],
        ['crop', false, async () => { await online(); await until(`${TOP}?.querySelector('.ores')`); await run(`${TOP}.querySelector('.ores').click(); 0`); await until(`${TOP}?.querySelector('.crop')`); }],
        ['tag', false, () => menu(HEAD, 'Tag…')],
        ['divider', true, async () => { await pick(card('a1')); await key('Enter'); await until(`document.querySelector('.edit-panel [data-key]')`); await run(`document.activeElement?.blur(); 0`); await menu('.edit-panel .card[data-key], .edit-panel .trow[data-key], .edit-panel [data-key]', 'Start a divider here'); }],
    ];

    try {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'edit-preview' } });
        await until(`document.body.classList.contains('editing') && document.querySelectorAll('#grid .fr.band').length > 1`);
        await page.insertCSS('* { transition: none !important; }');
        // The mock has no cover lookup; give the dialogs pictures to show.
        await run(`{ const art = (a, b) => { const c = document.createElement('canvas'); c.width = 640; c.height = 480; const x = c.getContext('2d'); x.fillStyle = a; x.fillRect(0, 0, 640, 480); x.fillStyle = b; x.beginPath(); x.arc(420, 300, 170, 0, 7); x.fill(); return c.toDataURL(); };
            const found = ['#b4553f', '#3f6fb4', '#4f9a63', '#8a56b0'].map((c, i) => ({ url: art(c, '#e8d8a0'), thumb: art(c, '#e8d8a0'), label: 'A very long album name that keeps going ' + i + ' · Some Artist · 2019 · iTunes' }));
            window.stockAPI.coverChoices = async () => found; window.stockAPI.coverSearch = async () => found; window.stockAPI.coverImage = async () => art('#2f7f86', '#d9a441'); } 0`);

        for (const width of [720, 1280]) {
            await resize(width);
            for (const [name, light, open] of DIALOGS) {
                step = `${name} at ${width}`;
                await openFranchise();
                await open();
                await until(`${TOP}?.querySelector('.dlg-f')`);
                await settle();
                await fits(name, width);
                if (name === 'combine') {
                    assert.equal(await run(`getComputedStyle(${TOP}.querySelector('.cmb')).gridTemplateColumns.split(' ').length`), width < 860 ? 1 : 2, 'one column under 860px');
                }
                if (name === 'item-details') {
                    await until(`${TOP}.querySelector('.kv dd.path')`);
                    assert.deepEqual(await run(`[...${TOP}.querySelectorAll('.kv dt')].map(n => n.textContent)`), ['Type', 'Length', 'Added', 'In', 'File']);
                }
                if (name === 'cover-search') assert.deepEqual(await run(`[...${TOP}.querySelectorAll('select[aria-label=Source] option')].map(o => o.value).slice(0, 2)`), ['albums', 'youtube']);
                await shoot(`${name}-${width}`);
                if (name === 'group-details') {
                    const x = `${TOP}.querySelector('.cv-x')`;
                    assert.equal(await run(`getComputedStyle(${x}).opacity`), '0', 'the cover × waits for hover or focus');
                    // The hidden window has no focus of its own; emulate it so :focus-visible applies.
                    if (!page.debugger.isAttached()) page.debugger.attach();
                    await page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });
                    // Real Tab keys, so :focus-visible applies as it does for a keyboard user.
                    await run(`${TOP}.querySelector('[data-src=crop]').focus(); 0`);
                    page.sendInputEvent({ type: 'keyDown', keyCode: 'Tab', modifiers: ['shift'] });
                    await settle(150);
                    assert.equal(await run(`document.activeElement.className`), 'cv-x', 'Shift+Tab reaches the ×');
                    assert.equal(await run(`getComputedStyle(${x}).opacity`), '1', 'focus shows the ×');
                    await shoot(`${name}-x-${width}`);
                    await run(`${x}.click(); 0`);
                    assert.equal(await run(`${x}.hidden && !!${TOP}.querySelector('.cv.ph')`), true, 'the × removes the cover and hides');
                }
                await outside();
                await settle(150);
                assert.equal(await run(`!!document.querySelector('dialog[open]')`), !light, `${name}: a click outside ${light ? 'closes it' : 'keeps it open'}`);
            }
        }

        step = 'Esc cancels only the reorder';
        await resize(1280);
        await openFranchise();
        await DIALOGS[0][2]();
        await until(`${TOP}?.querySelectorAll('.dcover').length === 2`);
        const order = () => run(`[...document.querySelectorAll('.dcover')].map(c => c.title + (c.classList.contains('keep') ? '*' : ''))`);
        const before = await order();
        const [from, to] = await run(`[...document.querySelectorAll('.dcover')].map(c => { const r = c.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; })`);
        const mouse = async (type, p) => { page.sendInputEvent({ type, x: p.x, y: p.y, button: 'left', clickCount: 1, modifiers: type === 'mouseMove' ? ['leftButtonDown'] : [] }); await settle(60); };
        await mouse('mouseDown', from);
        await mouse('mouseMove', { x: to.x + 40, y: to.y });
        await until(`document.querySelector('.dcover.lift') && document.querySelector('.slot-after')`);
        page.sendInputEvent({ type: 'keyDown', keyCode: 'Escape' }); page.sendInputEvent({ type: 'keyUp', keyCode: 'Escape' });
        await settle(200);
        await mouse('mouseUp', to);
        assert.equal(await run(`!!document.querySelector('dialog[open] .cmb')`), true, 'the dialog stays open');
        assert.deepEqual(await order(), before, 'the order and kept cover are unchanged');
        assert.equal(await run(`!!document.querySelector('.lift, .slot-before, .slot-after, body.dragging')`), false, 'no drag marks are left');

        step = 'Combine shows the stored names';
        const stored = await run(`window.stockAPI.groupEditChoices().then(c => ['a1', 'a2'].map(id => c.groups.find(g => g.id === id).name))`);
        assert.deepEqual([...before].map(t => t.replace(/\*$/, '')).sort(), [...stored].sort(), 'the names to save are the stored ones, with no franchise prefix');

        step = 'drag reorders';
        await mouse('mouseDown', from);
        await mouse('mouseMove', { x: to.x + 40, y: to.y });
        await mouse('mouseUp', { x: to.x + 40, y: to.y });
        assert.deepEqual((await order()), [before[1], before[0]], 'dragging reorders and keeps the same cover kept');

        step = 'the built-in block can be renamed';
        await clear();
        await openFranchise();
        // Removing the first divider hands its albums to the franchise's built-in block.
        await pick(`#grid .sec-label[data-section="sec-off"]`);
        await key('Delete');
        await run(`{ window.__sent = []; const o = window.stockAPI.editSections; window.stockAPI.editSections = (e, ...r) => { window.__sent.push(e); return o(e, ...r); }; } 0`);
        const block = `#grid [data-owner="fa"][data-section=""]`;
        await until(`document.querySelector(${q(block)})`);
        await run(`{ const b = document.querySelector(${q(block)}); b.focus(); b.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true, cancelable: true })); } 0`);
        await until(`${TOP}?.querySelector('input')`);
        await run(`{ const i = ${TOP}.querySelector('input'); i.value = 'Main block'; i.dispatchEvent(new Event('input', { bubbles: true })); ${TOP}.querySelector('.dlg-f .primary').click(); } 0`);
        await until(`!document.querySelector('dialog[open]')`);
        assert.equal(await run(`[...document.querySelectorAll('#toasts .toast.err')].length`), 0, 'no error toast');
        assert.deepEqual(await run(`window.__sent.map(e => [e.action, e.sectionId])`), [['rename', '']], 'the built-in block is named by an empty section id');

        step = 'From strip loads as it scrolls';
        await openFranchise();
        await run(`{ const o = window.stockAPI.openPlaylist; window.stockAPI.openPlaylist = async (...a) => { const r = await o(...a); if (r.items?.[0] && !r.items[0].group) r.items = Array.from({ length: 120 }, (_, i) => ({ ...r.items[0], key: 'many:' + i, title: 'Many ' + i, localThumb: null, thumb: 'data:image/gif;base64,R0lGODlhAQABAAAAACw=#' + i })); return r; }; } 0`);
        await menu(card('a1'), 'Details…');
        await until(`${TOP}?.querySelector('.from-track button')`);
        await settle();
        const strip = () => run(`(() => { const t = ${TOP}.querySelector('.from-track'); return { n: t.querySelectorAll('button').length, own: t.scrollHeight > t.clientHeight, height: t.clientHeight, body: ${TOP}.querySelector('.dlg-b').scrollTop }; })()`);
        const first = await strip();
        assert.ok(first.n > 0 && first.n <= 24, 'only a first batch loads. ' + q(first));
        assert.ok(first.own && first.height <= 180, 'the strip scrolls inside itself. ' + q(first));
        // A hidden window only observes scrolling when it draws, so ask for frames.
        const frames = async () => { page.invalidate(); await page.capturePage(); await settle(150); };
        const down = async () => { await frames(); await run(`{ const t = ${TOP}.querySelector('.from-track'); t.scrollTop = t.scrollHeight; } 0`); await frames(); };
        await down();
        const second = await strip();
        assert.ok(second.n > first.n && second.n < 120, 'scrolling loads the next batch, not the rest. ' + q(second));
        assert.equal(second.body, first.body, 'the dialog does not scroll');
        for (let i = 0; i < 20 && (await strip()).n < 120; i++) await down();
        assert.equal((await strip()).n, 120, 'every cover is reachable');
        await shoot('from-strip');

        assert.deepEqual(errors, [], 'no console errors');
        console.log('edit dialogs check OK');
        app.exit(0);
    } catch (err) {
        console.error(step + ': ' + err.message, errors);
        app.exit(1);
    }
});
