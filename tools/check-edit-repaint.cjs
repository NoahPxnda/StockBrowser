// Edit library repaint check, on the mock library (hidden, muted window):
// renaming one album rebuilds only its franchise band and writes nothing; Done writes once.
// Run: npx electron tools/check-edit-repaint.cjs
const path = require('path');
const assert = require('assert/strict');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800 });
    const page = win.webContents, errors = [];
    page.setAudioMuted(true);
    page.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
    const run = code => page.executeJavaScript(code);
    // Waits until the expression is truthy and returns it.
    const until = code => run(`new Promise((done, fail) => { const end = Date.now() + 5000, poll = () => { const v = (${code}); if (v) done(v); else if (Date.now() > end) fail(new Error(${JSON.stringify(code)})); else setTimeout(poll, 50); }; poll(); })`);
    const paints = () => run(`Object.fromEntries([...document.querySelectorAll('#grid .fr.band')].map(b => [b.dataset.key, b.dataset.paint]))`);
    const revision = () => run('window.stockAPI.draftState().then(s => s.fileRevision)');
    const settle = () => run('new Promise(done => setTimeout(done, 700))');
    const rename = async name => {
        await until(`document.querySelector('#grid .fr.band .card.alb')`);
        await run(`document.querySelector('#grid .fr.band .card.alb').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }))`);
        await until(`[...document.querySelectorAll('[role=menuitem]')].find(b => /^(Details|Rename)/.test(b.textContent.trim()))`);
        await run(`[...document.querySelectorAll('[role=menuitem]')].find(b => /^(Details|Rename)/.test(b.textContent.trim())).click()`);
        await until(`document.querySelector('dialog[open] input[aria-label="Group name"]')`);
        await run(`{ const i = document.querySelector('dialog[open] input[aria-label="Group name"]'); i.value = ${JSON.stringify(name)}; i.dispatchEvent(new Event('input', { bubbles: true })); i.form.requestSubmit(); } 0`);
        await until(`[...document.querySelectorAll('#grid .card.alb .t')].some(t => t.textContent === ${JSON.stringify(name)})`);
    };
    try {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'edit-preview' } });
        await until(`document.body.classList.contains('editing') && document.querySelectorAll('#grid .fr.band').length > 1`);
        await run(`document.querySelector('#grid .fr.band .fr-head').click()`);
        await until(`document.querySelector('#grid .fr.band .card.alb')`);
        await settle();
        const before = await paints(), file = await revision(), key = await run(`document.querySelector('#grid .fr.band').dataset.key`);

        await rename('Renamed album');
        await settle();
        const after = await paints();
        const rebuilt = Object.keys(after).filter(k => after[k] !== before[k]);
        assert.deepEqual(rebuilt, [key], 'exactly the touched band was rebuilt');
        assert.equal(await revision(), file, 'nothing written before Done');
        assert.match(await run(`document.querySelector('#editFootL').textContent`), /1 change not saved yet/);

        await run(`document.querySelector('#editFinish').click()`);
        await until(`!document.body.classList.contains('editing')`);
        assert.equal(await revision(), file + 1, 'Done writes one step');

        // Esc with changes asks; Keep editing stays; Discard restores the name (no file write: organization_draft test).
        const escape = () => run(`document.activeElement.blur(); document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); 0`);
        const answer = label => run(`[...document.querySelectorAll('dialog[open] button')].find(b => b.textContent === '${label}').click(); 0`);
        const asking = `document.querySelector('dialog[open] .dlg-text')`;
        await run(`document.querySelector('#editLibraryBtn').click()`);
        await until(`document.body.classList.contains('editing') && document.querySelector('#grid .fr.band .fr-head')`);
        await settle();
        if (!await run(`!!document.querySelector('#grid .fr.band .card.alb')`)) await run(`document.querySelector('#grid .fr.band .fr-head').click()`);
        await rename('Thrown away');
        // The renamed card may still be selected: the first Esc then only clears the selection.
        await escape();
        if (!await run(`!!${asking}`)) await escape();
        await until(asking);
        await answer('Keep editing');
        assert.equal(await run(`document.body.classList.contains('editing')`), true, 'Keep editing stays');
        await escape();
        await until(asking);
        await answer('Discard');
        await until(`!document.body.classList.contains('editing')`);
        await settle();
        assert.equal(await run(`document.querySelector('#grid').textContent.includes('Thrown away')`), false, 'Discard restores the name');
        assert.deepEqual(errors, [], 'no console errors');
        console.log('edit repaint check OK');
        app.exit(0);
    } catch (err) {
        console.error(err.message, errors);
        app.exit(1);
    }
});
