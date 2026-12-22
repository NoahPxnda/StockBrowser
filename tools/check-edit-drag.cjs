// Edit library's drag and drop, its drop menu with preview, and combining groups,
// on the mock library (hidden, muted window). Every change is taken back with one Ctrl+Z.
// Run: npx electron tools/check-edit-drag.cjs   (add --shots=<folder> to save pictures of the drags)
const fs = require('fs');
const path = require('path');
const assert = require('assert/strict');
const { app, BrowserWindow } = require('electron');
const shots = process.argv.find(a => a.startsWith('--shots='))?.slice(8);

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true, webPreferences: { backgroundThrottling: false } });
    const page = win.webContents, errors = [];
    page.setAudioMuted(true);
    page.on('console-message', e => { if (e.level === 'error') errors.push(e.message + ' @' + e.lineNumber); });
    let step = 'start';
    const run = code => page.executeJavaScript(code).catch(e => { console.error('STEP', code.slice(0, 300)); throw e; });
    // Waits until the expression is truthy and returns it.
    const until = code => run(`new Promise((done, fail) => { const end = Date.now() + 5000, poll = () => { const v = (${code}); if (v) done(v); else if (Date.now() > end) fail(new Error(${JSON.stringify(code)})); else setTimeout(poll, 50); }; poll(); })`);
    const settle = (ms = 500) => run(`new Promise(done => setTimeout(done, ${ms}))`);
    const q = JSON.stringify;
    const card = id => `#grid .card[data-key="folders:group:${id}"]`;
    const band = id => `#grid .fr.band[data-key="folders:group:${id}"]`;
    const divider = id => `#grid .sec-label[data-section="${id}"]`;
    const section = id => `#grid .sec[data-section="${id}"]`;
    const HEAD = '#grid .fr.band .fr-head';
    const TILE = '.titem[data-key="folders:music:u0"]';
    const MENU = '#cardMenu:not([hidden])';
    const DROPMENU = '#cardMenu.dropmenu:not([hidden]) [role=menuitem]';
    const fire = (selector, type, init = {}) => run(`{ const el = document.querySelector(${q(selector)}); el.focus?.({ preventScroll: true }); el.dispatchEvent(new MouseEvent('${type}', ${q({ bubbles: true, cancelable: true, clientX: 300, clientY: 300, ...init })})); } 0`);
    const pick = async (selector, ctrl = false) => {
        await until(`document.querySelector(${q(selector)})`);
        await fire(selector, 'click', { ctrlKey: ctrl });
        await until(`document.querySelector(${q(selector)})?.classList.contains('picked')`);
    };
    const key = async (name, mods = {}) => {
        await run(`(document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', ${q({ key: name, bubbles: true, cancelable: true, ...mods })})); 0`);
        await settle(150);
    };
    const clear = async () => {
        for (let i = 0; i < 4 && await run(`!!document.querySelector('.picked, .qp, .edit-panel, ${MENU}')`); i++) await key('Escape');
    };
    const state = () => run(`Promise.all([window.stockAPI.groupEditChoices(), window.stockAPI.organizationUngrouped({ division: 'music' })]).then(([c, u]) => JSON.stringify({ groups: c.groups, sections: c.sections, loose: u.total }))`);
    const draft = () => run(`window.stockAPI.draftState().then(s => s.changes)`);
    const changed = async before => {
        const end = Date.now() + 5000;
        for (;;) {
            const now = await state();
            if (now !== before) { await settle(); return JSON.parse(now); }
            if (Date.now() > end) throw new Error('nothing changed');
            await settle(50);
        }
    };
    const undo = async before => {
        await run(`document.activeElement?.blur(); 0`);
        await key('z', { ctrlKey: true });
        await changed(await state()).catch(() => {});
        assert.equal(await state(), before, 'one Ctrl+Z reverts it');
        await clear();
    };
    const group = (s, id) => s.groups.find(g => g.id === id);
    const openFranchise = async () => {
        await until(`document.querySelector(${q(HEAD)})`);
        if (!await run(`!!document.querySelector(${q(card('a1'))})`)) await fire(HEAD, 'click');
        await until(`document.querySelector(${q(card('a1'))})`);
        await clear();
    };
    const shot = async name => {
        if (!shots) return;
        await settle(250);
        await page.capturePage(); // a hidden window hands out its last frame first
        await settle(100);
        fs.writeFileSync(path.join(shots, name + '.png'), (await page.capturePage()).toPNG());
    };

    // ---- pointer drags ----
    const spot = (selector, fx = 0.5, fy = 0.5) => run(`{ const r = document.querySelector(${q(selector)}).getBoundingClientRect(); ({ x: Math.round(r.left + r.width * ${fx}), y: Math.round(r.top + r.height * ${fy}) }) }`);
    const show = async selector => {
        await until(`document.querySelector(${q(selector)})`);
        await run(`document.querySelector(${q(selector)}).scrollIntoView({ block: 'nearest', behavior: 'instant' }); 0`);
        await settle(150);
    };
    const pointer = (type, at, buttons) => run(`(document.elementFromPoint(${at.x}, ${at.y}) || document.body).dispatchEvent(new PointerEvent('${type}', { bubbles: true, cancelable: true, composed: true, button: 0, buttons: ${buttons}, clientX: ${at.x}, clientY: ${at.y} })); 0`);
    // Presses on the source and moves 10 px, which starts the drag.
    const lift = async source => {
        await show(source);
        const from = await spot(source);
        await pointer('pointerdown', from, 1);
        await pointer('pointermove', { x: from.x + 10, y: from.y }, 1);
        await until(`document.querySelector('.dghost')`);
    };
    const over = async (target, fx, fy) => {
        await show(target);
        const at = await spot(target, fx, fy);
        await pointer('pointermove', at, 1);
        await settle(80);
        return at;
    };
    const caption = () => run(`document.querySelector('.dghost .cap')?.textContent`);
    const drag = async (name, source, target, expected, fx, fy) => {
        step = name;
        await lift(source);
        const at = await over(target, fx, fy);
        assert.match(await caption(), expected);
        await shot(name.replace(/\W+/g, '-'));
        await pointer('pointerup', at, 0);
        await until(`!document.querySelector('.dghost') && !document.body.classList.contains('dragging')`);
    };

    // A folder dragged in from File Explorer onto the grid.
    const explorer = type => run(`{ const files = new DataTransfer(); files.items.add(new File(['x'], 'Drop.mp3', { type: 'audio/mpeg' })); document.querySelector('#grid').dispatchEvent(new DragEvent('${type}', { bubbles: true, cancelable: true, dataTransfer: files })); } 0`);
    const toasts = () => run(`[...document.querySelectorAll('#toasts .toast')].map(t => t.textContent).join(' | ')`);

    try {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'edit-preview' } });
        await until(`document.body.classList.contains('editing') && document.querySelectorAll('#grid .fr.band').length > 1`);
        await page.insertCSS('* { transition: none !important; animation: none !important; }');
        await openFranchise();

        step = 'folder drop, nothing unsaved';
        // The mock cannot import files: stand in for the two calls and see that the panel gets that far.
        await run(`window.stockAPI.pathsForFiles = () => ['C:/dropped/Drop.mp3']; window.stockAPI.importDropped = async () => ({ revision: null, text: 'Stub import ran', outcome: {} }); 0`);
        await explorer('dragover');
        await explorer('drop');
        await until(`[...document.querySelectorAll('#toasts .toast')].some(t => t.textContent.includes('Stub import ran'))`);
        await settle();
        assert.doesNotMatch(await toasts(), /Press Done first/);
        assert.equal(await run(`window.stockAPI.draftState().then(s => s.changes === 0 && document.body.classList.contains('editing'))`), true, 'Edit library stays open');

        // ---- a file onto a group, with real mouse input ----
        step = 'file onto a group';
        let before = await state();
        await show(card('a1'));
        const from = await spot(TILE), to = await spot(card('a1'));
        page.sendInputEvent({ type: 'mouseDown', x: from.x, y: from.y, button: 'left', clickCount: 1 });
        page.sendInputEvent({ type: 'mouseMove', x: from.x - 12, y: from.y, button: 'left', modifiers: ['leftButtonDown'] });
        page.sendInputEvent({ type: 'mouseMove', x: to.x, y: to.y, button: 'left', modifiers: ['leftButtonDown'] });
        await until(`document.querySelector('.dghost .cap')?.textContent.startsWith('Add ')`);
        assert.match(await caption(), /^Add 1 .* to .Danganronpa OST/);
        assert.ok(await run(`document.querySelector(${q(card('a1'))}).classList.contains('drop-on') && !!document.querySelector('.dragging-src')`), 'glow and dimmed source');
        await shot('file-onto-group');
        page.sendInputEvent({ type: 'mouseUp', x: to.x, y: to.y, button: 'left', clickCount: 1 });
        assert.equal((await changed(before)).loose, JSON.parse(before).loose - 1);
        assert.equal(await run(`!!document.querySelector('.edit-panel')`), false, 'the release does not open the card');
        await undo(before);

        // ---- one drag per kind ----
        await openFranchise();
        before = await state();
        await drag('group into franchise', card('a1'), band('fb') + ' .fr-head', /^Move into .*JoJo/);
        assert.equal(group(await changed(before), 'a1').parentId, 'fb');
        await undo(before);

        await openFranchise();
        before = await state();
        await drag('franchise below another', HEAD, band('fb'), /^Move below .JoJo/, 0.5, 0.95);
        let s = await changed(before);
        assert.ok(s.groups.findIndex(g => g.id === 'fb') < s.groups.findIndex(g => g.id === 'fa'));
        await undo(before);

        await openFranchise();
        before = await state();
        await drag('divider after another', divider('sec-off'), section('sec-fan'), /^Move after .Fan albums/, 0.9, 0.5);
        s = await changed(before);
        assert.deepEqual(s.sections.filter(x => x.groupId === 'fa').map(x => x.id), ['sec-fan', 'sec-off']);
        await undo(before);

        await openFranchise();
        before = await state();
        await drag('tray into a divider', TILE, divider('sec-fan'), /^New album in .*Fan albums.* 1 /);
        await until(`document.querySelector('input.ren')`);
        await run(`document.querySelector('input.ren').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); 0`);
        await settle();
        s = JSON.parse(await state());
        const made = s.groups.find(g => !JSON.parse(before).groups.some(x => x.id === g.id));
        assert.deepEqual([made?.parentId, made?.sectionId], ['fa', 'sec-fan']);
        await undo(before);

        step = 'a track back to the tray';
        await openFranchise();
        await pick(card('a1'));
        await key('Enter');
        await until(`document.querySelector('.edit-panel .edit-name')`);
        before = await state();
        await drag('track back to the tray', '.edit-panel .edit-name', '#ungroupedList', /^Back to Ungrouped . 1 /);
        assert.equal((await changed(before)).loose, JSON.parse(before).loose + 1);
        await undo(before);

        // ---- a loose group is ordered by name; a place that takes nothing dims; Esc ends only the drag ----
        step = 'loose target';
        await openFranchise();
        before = await state();
        await lift(card('a1'));
        for (const fx of [0.04, 0.96]) {
            await over(card('l3'), fx);
            assert.deepEqual(await run(`[document.querySelectorAll('.drop-before, .drop-after').length, document.querySelector(${q(card('l3'))}).classList.contains('drop-on')]`), [0, true]);
        }
        await key('Escape');
        assert.deepEqual(await run(`[!!document.querySelector('.dghost, .drop-on, .no-drop, .dragging-src'), document.body.classList.contains('editing')]`), [false, true]);
        assert.equal(await state(), before);

        step = 'C-2 C-3 keys and right-click during a drag';
        await openFranchise();
        before = await state();
        await lift(card('a1'));
        await key('Delete');
        await key('Backspace');
        await fire(card('l3'), 'contextmenu');
        assert.deepEqual(await run(`[!!document.querySelector('.dghost'), document.querySelector('#cardMenu')?.hidden !== false]`), [true, true], 'the drag goes on and no menu opens');
        await key('Escape');
        assert.equal(await state(), before, 'nothing changed');

        step = 'refused';
        await openFranchise();
        await lift(HEAD);
        await over('#ungroupedList');
        assert.match(await caption(), /franchise/i);
        assert.ok(await run(`document.querySelector('#ungroupedList').classList.contains('no-drop')`));
        await shot('refused');
        await key('Escape');

        // ---- the drop menu previews, and Esc takes it all back ----
        await openFranchise();
        before = await state();
        const changes = await draft();
        const OPEN = `document.querySelectorAll('#grid .fr.band .card[data-key]').length`;
        const shown = await run(OPEN);
        await drag('drop menu', card('a1'), card('l3'), /^Drop on .Chiptune Pack/);
        await until(`document.querySelector('${DROPMENU}')`);
        assert.equal(await state(), before, 'nothing changes until a row is picked');
        await run(`[...document.querySelectorAll('${DROPMENU}')].at(-1).dispatchEvent(new MouseEvent('mousemove', { bubbles: true })); 0`);
        await until(`document.querySelector('.pv-chip') && document.querySelector('#grid .pv')`);
        await settle();
        assert.equal(await run(`!!document.querySelector('${MENU}')`), true, 'the preview keeps the menu');
        assert.equal(await draft(), changes, 'a preview counts as no change');
        assert.deepEqual(await run(`[document.querySelectorAll('#grid .fr.band.pv').length, document.querySelectorAll('#grid .fr.band.pv .card.pv').length]`), [1, 2], 'only the new franchise is outlined, opened to show both albums');
        await shot('menu-preview');
        await key('Escape');
        await until(`!document.querySelector('.pv-chip, #grid .pv') && !document.querySelector('${MENU}')`);
        await settle();
        assert.deepEqual([await state(), await draft(), await run(`document.body.classList.contains('editing')`)], [before, changes, true]);
        assert.equal(await run(OPEN), shown, 'what the preview opened is gone again');

        // ---- combining shows at once, by every way in ----
        const combine = async (name, other, open) => {
            step = name;
            await openFranchise();
            before = await state();
            await open();
            await until(`document.querySelector('dialog[open] button[type=submit]')`);
            await run(`document.querySelector('dialog[open] button[type=submit]').click(); 0`);
            const after = await changed(before);
            assert.equal(after.groups.length, JSON.parse(before).groups.length - 1);
            await until(`!document.querySelector(${q(card('a1'))}) || !document.querySelector(${q(card(other))})`);
            await shot(name.replace(/\W+/g, '-'));
            await undo(before);
        };
        await combine('combine by drag menu', 'l3', async () => {
            await drag('combine by drag menu', card('a1'), card('l3'), /^Drop on /);
            await until(`document.querySelector('${DROPMENU}')`);
            await run(`document.querySelector('${DROPMENU}').click(); 0`);
        });
        const two = async () => { await pick(card('a1')); await pick(card('a2'), true); };
        await combine('combine by right-click', 'a2', async () => {
            await two();
            await fire(card('a1'), 'contextmenu');
            await until(`document.querySelector('${MENU} [role=menuitem]')`);
            const rows = await run(`[...document.querySelectorAll('#cardMenu [role=menuitem]')].map(b => b.textContent)`);
            const index = rows.findIndex(r => /^(Combine|Merge)/.test(r));
            assert.ok(index >= 0, rows.join(' | '));
            await run(`document.querySelectorAll('#cardMenu [role=menuitem]')[${index}].click(); 0`);
        });
        await combine('combine by key', 'a2', async () => { await two(); await key('m'); });

        step = 'folder drop, unsaved changes';
        before = await state();
        assert.ok(await draft() > 0);
        await explorer('dragover');
        await explorer('drop');
        await until(`[...document.querySelectorAll('#toasts .toast')].some(t => t.textContent.includes('Press Done first'))`);
        assert.equal(await state(), before);

        assert.deepEqual(errors, [], 'no console errors');
        console.log('edit drag check OK');
        app.exit(0);
    } catch (err) {
        console.error(`${step}: ${err.message}`, errors);
        app.exit(1);
    }
});
