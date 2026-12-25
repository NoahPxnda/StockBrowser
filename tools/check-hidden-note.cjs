// "N hidden by your filters" on the mock sites (hidden, muted window). The mock only filters its AI-tagged results.
// Run: npx electron tools/check-hidden-note.cjs [folder to put a screenshot in]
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
        const end = Date.now() + 10000;
        while (!(await run(code))) {
            if (Date.now() > end) assert.fail('timed out: ' + code);
            await sleep(50);
        }
    };
    // Results are in: the card count has held for a while (one mock site answers late).
    const settle = async () => {
        const seen = () => run(`document.querySelectorAll('#grid .card, #grid .skeleton').length + '|' + document.querySelector('#resultInfo').textContent`);
        let last = '', same = 0;
        while (same < 8) { await sleep(300); const now = await seen(); same = now === last ? same + 1 : 0; last = now; }
    };
    const click = async selector => { await run(`document.querySelector(${JSON.stringify(selector)}).click(); 0`); await settle(); };
    const scope = name => click(`#scopeTabs button[data-scope="${name}"]`);
    const kind = name => click(`#kindChips button[data-kind="${name}"]`);
    const note = () => run(`(() => { const b = document.querySelector('#hiddenNote'); return b.hidden ? '' : b.textContent; })()`);
    const count = async () => Number((await note()).match(/^(\d+) hidden by your filters/)?.[1] || 0);
    const toggle = () => click('#hiddenNote button');
    const cards = () => run(`[...document.querySelectorAll('#grid .card[data-key]')].map(c => [c.dataset.key, c.classList.contains('by-filter')])`);
    const hideAi = async () => {
        await click('#filtersBtn');
        await click('#filtersPanel [data-key="hideAi"]');
        await click('#filtersBtn');
    };
    // Every dimmed card sits after every other one of its grid.
    const dimmedLast = list => { const first = list.findIndex(c => c[1]); return first < 0 || list.slice(first).every(c => c[1]); };
    // In this view: the note's number, Show them, Hide them again.
    const roundTrip = async what => {
        const before = await cards();
        const n = await count();
        assert.ok(n > 0, `${what}: a note`);
        assert.match(await note(), /Show them$/);
        await toggle();
        const shown = await cards();
        assert.equal(shown.filter(c => c[1]).length, n, `${what}: that many dimmed cards`);
        assert.equal(shown.length, before.length + n, what);
        assert.ok(dimmedLast(shown), `${what}: last`);
        assert.match(await note(), /Hide them again$/);
        await toggle();
        assert.deepEqual(await cards(), before, `${what}: back as before`);
    };
    const playerCount = async () => {
        await run(`[...document.querySelectorAll('#grid .vcard[data-key]')].at(-1).click(); 0`);
        await until(`!document.querySelector('#player').hidden`);
        const [, at, of] = (await run(`document.querySelector('#pCount').textContent`)).match(/^(\d+) of ([\d,]+)$/);
        await run(`document.querySelector('#pClose').click(); 0`);
        return [Number(at), Number(of.replace(',', ''))];
    };
    let failed = false;
    try {
        // The Library's own counts, which the mock leaves out: 500 more files than page 1 holds. The panel wraps the API while it loads, so this goes in first.
        await win.loadURL('about:blank'); // the debugger answers only once a page is there
        page.debugger.attach();
        await page.debugger.sendCommand('Page.enable');
        await page.debugger.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(window, 'stockAPI', { configurable: true, get() {}, set(api) {
            const search = api.search;
            api.search = async p => { const r = await search(p), groups = r.items.filter(i => i.playlist).length; return p.site !== 'folders' ? r
                : { ...r, hasMore: false, totals: { folders: 1234 }, counts: { n: r.items.length + 500, groups, ungrouped: r.items.length - groups + 500 } }; };
            Object.defineProperty(window, 'stockAPI', { configurable: true, writable: true, value: api });
        } });` });
        await win.loadFile(path.join(__dirname, '../plugin/index.html'));
        await until(`!!document.querySelector('#grid .card')`);
        await sleep(2500);

        await roundTrip('Online video');
        const k = await count(), filtered = (await cards()).length;
        await hideAi();
        assert.equal(await note(), '', 'no note with the filter off');
        assert.equal((await cards()).length, filtered + k, 'the number is what had disappeared');
        await hideAi();
        assert.equal(await count(), k);
        assert.doesNotMatch(await run(`document.querySelector('#resultInfo').textContent`), /hidden by filters/);

        // A next page arrives while they are shown: the new results go before them.
        await toggle();
        const shown = await cards();
        await run(`const s = document.querySelector('#scroller'); s.scrollTop = s.scrollHeight; 0`);
        await until(`document.querySelectorAll('#grid .card[data-key]').length > ${shown.length}`);
        await sleep(1500);
        const more = await cards();
        assert.ok(dimmedLast(more), 'still last after a next page');
        assert.equal(more.filter(c => c[1]).length, await count());

        await run(`const q = document.querySelector('#q'); q.value = 'rain'; document.querySelector('#searchForm').requestSubmit(); 0`);
        await sleep(2000);
        assert.match(await note(), /Show them$/, 'a new search starts hidden');
        assert.ok((await cards()).every(c => !c[1]));
        await run(`document.querySelector('#qClear').click(); document.querySelector('#q').blur(); 0`);
        await sleep(1500);

        await kind('image');
        await roundTrip('Online image');

        // A playlist replaces the results, and closing it brings the note back.
        await kind('video');
        await click('button[data-site="youtube"]');
        await until(`!!document.querySelector('.card[data-key^="youtube:playlist"]')`);
        const note1 = await note();
        assert.ok(note1);
        await run(`document.querySelector('.card[data-key^="youtube:playlist"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true })); 0`);
        await until(`!document.querySelector('#listBar').hidden`);
        await sleep(800);
        assert.equal(await note(), '', 'no note inside a playlist');
        await run(`[...document.querySelectorAll('#listBar button')].find(b => /Back/.test(b.textContent + b.title)).click(); 0`);
        await sleep(800);
        assert.equal(await note(), note1);

        await scope('folders');
        await roundTrip('Library video');
        if (shots) {
            await toggle();
            await run(`document.querySelector('#scroller').scrollTop = 1e6; 0`);
            await page.capturePage();
            await sleep(800);
            fs.writeFileSync(path.join(shots, 'hidden-library.png'), (await page.capturePage()).toPNG());
            await toggle();
        }
        // The player's "N of M": M is the Library's filtered count (its totals still count hidden files), plus the hidden ones once shown.
        const own = (await cards()).length, extra = await count();
        assert.ok(extra > 0);
        assert.equal((await playerCount())[1], own + 500, 'the player leaves hidden files out of its total');
        await toggle();
        assert.deepEqual(await playerCount(), [own + extra, own + 500 + extra], 'and counts them once they are shown');
        await toggle();

        await kind('image');
        await roundTrip('Library image');

        await run(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Edit library').click(); 0`);
        await sleep(2000);
        assert.equal(await note(), '', 'no note in Edit library');
        await run(`[...document.querySelectorAll('button')].find(b => /^(Done|Exit|Close edit)/.test(b.textContent.trim()) && b.offsetParent).click(); 0`);
        await sleep(2000);

        await scope('disk');
        assert.equal(await note(), '', 'no note in Folders');

        // Project and Collections: the mock does not filter them, so say one result was hidden.
        await run(`for (const name of ['library', 'collectionItems']) {
            const real = window.stockAPI[name];
            window.stockAPI[name] = async p => { const items = ['a', 'b'].map(x => ({ key: name + ':' + x, source: 'pixabay', kind: 'video', title: x, tags: '' })); return { items: items.slice(0, 1), hiddenItems: items.slice(1), hidden: 1, errors: [], hasMore: false, exhausted: [] }; };
        }
        window.stockAPI.collections = async () => [{ id: 'c1', name: 'Test', count: 2 }]; 0`);
        await scope('folders');
        await kind('video');
        await click('#filtersBtn');
        await click('#filtersPanel [data-key="project"][data-value="current"]');
        await click('#filtersBtn');
        await roundTrip('Project');
        await scope('collections');
        await roundTrip('Collections');
        console.log('Hidden note: all checks passed');
    } catch (e) { failed = true; console.error(e); }
    app.exit(failed ? 1 : 0);
});
