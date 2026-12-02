// Edit library's selection, keys, right-click menus, Move to…, rename and quick preview,
// on the mock library (hidden, muted window). Every change is taken back with one Ctrl+Z.
// Run: npx electron tools/check-edit-keys.cjs
const path = require('path');
const assert = require('assert/strict');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true });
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
    const divider = id => `#grid .sec-label[data-section="${id}"]`;
    const HEAD = '#grid .fr.band .fr-head';
    const MENU = '#cardMenu:not([hidden])';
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
    const toast = text => until(`[...document.querySelectorAll('#toasts .toast')].some(t => t.textContent.includes(${q(text)}))`);
    const menu = async selector => {
        await until(`document.querySelector(${q(selector)})`);
        await fire(selector, 'contextmenu');
        await until(`document.querySelector('${MENU} [role=menuitem]')`);
        return run(`[...document.querySelectorAll('#cardMenu [role=menuitem]')].map(b => b.querySelector('.txt > span').textContent + (b.querySelector('.key') ? ' [' + b.querySelector('.key').textContent + ']' : ''))`);
    };
    const choose = label => run(`[...document.querySelectorAll('#cardMenu [role=menuitem]')].find(b => b.querySelector('.txt > span').textContent === ${q(label)}).click(); 0`);
    const dialog = async () => {
        await until(`document.querySelector('dialog[open]')`);
        await run(`{ const d = document.querySelector('dialog[open]'); d.close(); d.remove(); } 0`);
    };
    const rename = async value => {
        await until(`document.querySelector('input.ren')`);
        await run(`{ const i = document.querySelector('input.ren'); i.value = ${q(value)}; i.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })); } 0`);
    };
    const escapeRename = async () => {
        await until(`document.querySelector('input.ren')`);
        await run(`document.querySelector('input.ren').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); 0`);
    };
    const group = (s, id) => s.groups.find(g => g.id === id);
    const openFranchise = async () => {
        await until(`document.querySelector(${q(HEAD)})`);
        if (!await run(`!!document.querySelector(${q(card('a1'))})`)) await fire(HEAD, 'click');
        await until(`document.querySelector(${q(card('a1'))})`);
        await clear();
    };
    // One action on a fresh view: act, check what changed, take it back.
    const action = async (name, setup, act, check) => {
        step = name;
        await openFranchise();
        await setup();
        const before = await state();
        await act();
        await check(await changed(before));
        await undo(before);
    };

    try {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'edit-preview' } });
        await until(`document.body.classList.contains('editing') && document.querySelectorAll('#grid .fr.band').length > 1`);
        await page.insertCSS('* { transition: none !important; }');
        await openFranchise();

        // ---- menus: labels and keys ----
        const menus = {};
        for (const [name, selector] of [['franchise', HEAD], ['group', card('a1')], ['loose', card('l3')], ['divider', divider('sec-off')], ['file', '.titem'], ['empty', '#grid']]) {
            step = 'menu ' + name;
            await clear();
            menus[name] = await menu(selector);
            await key('Escape');
        }
        step = 'menu rows';
        if (process.argv.includes('--print')) console.log(menus);
        assert.deepEqual(menus, EXPECTED);

        // ---- groups ----
        step = 'open and close';
        await pick(card('a1'));
        await key('Enter');
        await until(`document.querySelector('.edit-panel')`);
        await clear();
        await pick(card('a1'));
        await key(' ');
        await until(`document.querySelector('.edit-panel')`);
        await clear();
        step = 'I and M open dialogs';
        await pick(card('a1'));
        await key('i');
        await dialog();
        await clear();
        await pick(card('a1'));
        await pick(card('a2'), true);
        await key('m');
        await dialog();
        await clear();
        step = 'Ctrl+A';
        await pick(card('a1'));
        await key('a', { ctrlKey: true });
        await until(`document.querySelectorAll('#grid .card.picked').length > 3`);

        await action('F2', () => pick(card('a1')), async () => { await key('F2'); await rename('Key renamed'); },
            s => assert.equal(group(s, 'a1').name, 'Key renamed'));
        // C-1: a repaint while the name box is open must not take the box away.
        step = 'name box survives a repaint';
        await openFranchise();
        await pick(card('a1'));
        await key('F2');
        await until(`document.querySelector('input.ren')`);
        await run(`{ const heads = document.querySelectorAll(${q(HEAD)}); heads[heads.length - 1].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); } 0`);
        await settle(600);
        assert.ok(await run(`!!document.querySelector('input.ren')?.isConnected`), 'the name box is still there');
        await escapeRename();
        await run(`{ const heads = document.querySelectorAll(${q(HEAD)}); heads[heads.length - 1].dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); } 0`);
        await settle(300);
        // A-1: a name box taken off the page must not block the next Rename.
        step = 'rename after a lost name box';
        await openFranchise();
        await clear();
        await pick(card('a1'));
        await key('F2');
        await until(`document.querySelector('input.ren')`);
        await run(`document.querySelector('input.ren').remove(); 0`);
        await clear();
        await pick(card('a2'));
        await key('F2');
        await until(`document.querySelector('input.ren')`);
        await escapeRename();
        await clear();
        for (const name of ['Delete', 'Backspace']) {
            await action(name + ' ungroups', () => pick(card('a1')), () => key(name), async s => {
                assert.equal(group(s, 'a1'), undefined);
                await until(`document.querySelector(${q(card('a2'))})?.classList.contains('picked')`); // the neighbour
                await toast('Ungroup');
            });
        }
        await action('H hides', () => pick(card('a1')), () => key('h'), s => assert.equal(group(s, 'a1').hidden, true));
        await action('P moves to top', () => pick(card('a2')), () => key('p'), async () => toast('to the top'));
        await action('G new franchise', () => pick(card('a1')), async () => { await key('g'); await escapeRename(); },
            s => assert.notEqual(group(s, 'a1').parentId, 'fa'));
        await action('Alt+Right', () => pick(card('a1')), () => key('ArrowRight', { altKey: true }),
            s => assert.ok(s.groups.findIndex(g => g.id === 'a1') > s.groups.findIndex(g => g.id === 'a2')));

        step = 'edge toasts';
        await openFranchise();
        await pick(card('a1'));
        await key('ArrowLeft', { altKey: true });
        await toast('Already first here');
        await clear();
        await pick(card('a3'));
        await key('ArrowRight', { altKey: true });
        await toast('Already last here');
        await clear();
        await pick(card('l3'));
        await key('ArrowRight', { altKey: true });
        await toast('Albums are ordered by name');
        await key('p');
        await toast('Albums are ordered by name');

        // ---- Move to… ----
        await action('Move to…', async () => { await menu(card('a1')); }, async () => {
            await choose('Move to…');
            await until(`document.querySelector('#cardMenu.picker input')`);
            assert.ok(await run(`[...document.querySelectorAll('#cardMenu [role=menuitem]')].some(b => b.disabled && b.textContent.includes('Already here'))`), 'Already here is disabled');
            await run(`{ const i = document.querySelector('#cardMenu input'); i.value = 'Part two'; i.dispatchEvent(new Event('input', { bubbles: true })); } 0`);
            await until(`document.querySelectorAll('#cardMenu [role=menuitem]').length === 1`);
            await key('Enter');
        }, s => assert.deepEqual([group(s, 'a1').parentId, group(s, 'a1').sectionId], ['fb', 'sec-b2']));

        // ---- franchise ----
        const pickHead = () => pick(HEAD, true);
        await action('colour key', pickHead, () => key('2'), s => assert.equal(group(s, 'fa').color, 2));
        await action('hide franchise', pickHead, () => key('h'), s => assert.equal(group(s, 'fa').hidden, true));
        await action('dissolve', pickHead, () => key('Delete'), async s => { assert.equal(group(s, 'fa'), undefined); await toast('Dissolved'); });
        await action('add divider', pickHead, async () => { await key('d'); await rename('Key divider'); },
            s => assert.ok(s.sections.some(x => x.name === 'Key divider'))); // the new divider and its name are one step
        step = 'Enter collapses';
        await openFranchise();
        await pickHead();
        await key('Enter');
        await until(`!document.querySelector(${q(card('a1'))})`);

        // ---- divider ----
        const pickDivider = () => pick(divider('sec-off'));
        await action('rename divider', pickDivider, async () => { await key('F2'); await rename('Renamed divider'); },
            s => assert.ok(s.sections.some(x => x.name === 'Renamed divider')));
        await action('remove divider', pickDivider, () => key('Delete'), s => assert.ok(!s.sections.some(x => x.id === 'sec-off')));
        await action('add divider after', pickDivider, async () => { await key('d'); await escapeRename(); },
            s => assert.equal(s.sections.filter(x => x.groupId === 'fa').length, 3));
        await action('move divider', pickDivider, () => key('ArrowRight', { altKey: true }),
            s => assert.deepEqual(s.sections.filter(x => x.groupId === 'fa').map(x => x.id), ['sec-fan', 'sec-off']));

        // ---- files ----
        step = 'quick preview';
        await openFranchise();
        await pick('.titem');
        await key(' ');
        await until(`document.querySelector('.qp .qp-cap')?.textContent.includes('1 of ')`);
        await key('ArrowRight');
        await until(`document.querySelector('.qp .qp-cap')?.textContent.includes('2 of ')`);
        await key('Escape');
        await until(`!document.querySelector('.qp') && document.querySelector('.titem.picked')`);
        await key('Enter');
        await until(`document.querySelector('.qp')`);
        await key('Escape');
        await action('N new group', () => pick('.titem'), async () => { await key('n'); await rename('Key group'); },
            s => assert.ok(s.groups.some(g => g.name === 'Key group'))); // the group and its name are one step
        const inPanel = async () => {
            await pick(card('a1'));
            await key('Enter');
            await pick('.edit-panel .edit-name');
        };
        await action('Delete a grouped file', inPanel, () => key('Delete'), s => assert.equal(s.loose, 13));

        step = 'one Undo button';
        await openFranchise();
        for (const id of ['a1', 'a2']) {
            await clear();
            await pick(card(id));
            const before = await state();
            await key('h');
            await changed(before);
        }
        assert.equal(await run(`[...document.querySelectorAll('#toasts .toast .btn')].filter(b => b.textContent === 'Undo').length`), 1);
        step = 'Ctrl+Y redoes';
        const hidden = await state();
        await key('z', { ctrlKey: true });
        await changed(hidden);
        const undone = await state();
        await key('y', { ctrlKey: true });
        await changed(undone);
        assert.equal(await state(), hidden);

        // ---- chunk 269: keys act on what is in front ----
        step = 'B-1 player over Edit library';
        await openFranchise();
        await clear();
        await run(`document.activeElement?.blur(); document.querySelector('#player').hidden = false; 0`);
        await key('E', { ctrlKey: true, shiftKey: true });
        await key('Escape');
        const stayed = await run(`[document.body.classList.contains('editing'), !!document.querySelector('dialog[open]')]`);
        await run(`document.querySelector('#player').hidden = true; 0`);
        assert.deepEqual(stayed, [true, false], 'still in Edit library, no Leave dialog');

        step = 'B-2 D-2 tree arrows';
        await run(`document.querySelector('#treeBody .fr-node').focus(); 0`);
        const rowKey = name => key(name).then(() => run(`document.activeElement.getAttribute('data-hit')`));
        const rows = await run(`[...document.querySelectorAll('#treeBody .tnode')].map(n => n.getAttribute('data-hit'))`);
        assert.equal(await rowKey('ArrowDown'), rows[1], 'Down goes to the next row');
        assert.equal(await rowKey('ArrowUp'), rows[0], 'Up goes back');
        await key('ArrowLeft');
        assert.equal(await run(`document.activeElement.getAttribute('aria-expanded')`), 'false', 'Left shuts the franchise');
        await key('ArrowRight');
        assert.equal(await run(`document.activeElement.getAttribute('aria-expanded')`), 'true', 'Right opens it');

        step = 'B-4 right-click on empty space';
        await clear();
        await fire('#scroller', 'contextmenu');
        await until(`document.querySelector('${MENU} [role=menuitem]')`);
        await key('Escape');

        step = 'B-7 Esc shows no Cleared toast';
        await openFranchise();
        await clear();
        await run(`document.querySelectorAll('#toasts .toast').forEach(t => t.remove()); 0`);
        await pick('.titem');
        await key('Escape');
        await until(`!document.querySelector('.titem.picked')`);
        assert.equal(await run(`[...document.querySelectorAll('#toasts .toast')].some(t => t.textContent.includes('Cleared'))`), false);

        step = 'D-4 divider arrows land on the row start';
        await openFranchise();
        await clear();
        await pick(divider('sec-fan'));
        await key('ArrowDown');
        assert.equal(await run(`(() => { const p = document.querySelector('#grid .card.picked'); if (!p) return 'no card'; const t = p.getBoundingClientRect().top; return [...document.querySelectorAll('#grid .card[data-key]')].filter(c => Math.abs(c.getBoundingClientRect().top - t) < 4).every(c => c.getBoundingClientRect().left >= p.getBoundingClientRect().left - 1); })()`), true, 'the first card of the row');
        await clear();

        // E-1: Done while typing a name saves that name. Last: Done leaves Edit library.
        step = 'Done while typing';
        await openFranchise();
        await clear();
        await pick(card('a1'));
        await key('F2');
        await until(`document.querySelector('input.ren')`);
        await run(`{ const i = document.querySelector('input.ren'); i.value = 'Typed before Done'; document.querySelector('#editFinish').click(); } 0`);
        await until(`!document.body.classList.contains('editing')`);
        assert.equal(group(JSON.parse(await state()), 'a1').name, 'Typed before Done');

        step = 'F-1 toggle from the search box';
        await run(`document.querySelector('#q').focus(); 0`);
        await key('E', { ctrlKey: true, shiftKey: true });
        await until(`document.body.classList.contains('editing')`);

        assert.deepEqual(errors, [], 'no console errors');
        console.log('edit keys check OK');
        app.exit(0);
    } catch (err) {
        console.error(`${step}: ${err.message}`, errors);
        app.exit(1);
    }
});

const EXPECTED = {
    franchise: ['Rename [F2]', 'Details… [I]', 'Tag…', 'Add divider [D]', 'Collapse [Enter]', 'Move to top [P]', 'Hide while browsing [H]', 'Dissolve [Del]'],
    group: ['Open [Enter]', 'Rename [F2]', 'Details… [I]', 'Change cover…', 'Put in a new franchise [G]', 'Move to…', 'Move to top [P]', 'Hide while browsing [H]', 'Ungroup [Del]'],
    loose: ['Open [Enter]', 'Rename [F2]', 'Details… [I]', 'Change cover…', 'Put in a new franchise [G]', 'Move to…', 'Hide while browsing [H]', 'Ungroup [Del]'],
    divider: ['Rename [F2]', 'Add divider after [D]', 'Move left [Alt+←]', 'Move right [Alt+→]', 'Make it a franchise', 'Remove divider [Del]'],
    file: ['Quick preview [Space]', 'Rename [F2]', 'Details… [I]', 'This is…', 'Open in Explorer', 'New album from this track [N]', 'Add to…'],
    empty: ['New franchise', 'Select all albums [Ctrl+A]', 'Collapse all franchises'],
};
