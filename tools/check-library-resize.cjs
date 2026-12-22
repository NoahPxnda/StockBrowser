// Library resize regression with offscreen rendering and disposable mock data.
// Run: electron tools/check-library-resize.cjs (remote debugging uses port 19849).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { app, BrowserWindow } = require('electron');

const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'stock-resize-'));
app.setPath('userData', path.join(sandbox, 'user-data'));
app.commandLine.appendSwitch('remote-debugging-port', '19849');
const preload = path.join(sandbox, 'preload.cjs');
fs.writeFileSync(preload, `
    let api;
    Object.defineProperty(window, 'stockAPI', { get: () => api, set: value => {
        api = value;
        const search = api.search;
        api.search = async args => {
            const result = await search(args);
            if (args.site !== 'folders' || args.kind !== 'image') return result;
            let groups = 0;
            return { ...result, items: result.items.filter(item => !item.playlist || ++groups <= 2) };
        };
    } });
    const stats = window.__resizeCheck = { frames: 0, observers: {}, errors: [] };
    const raf = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => raf(time => { stats.frames++; callback(time); });
    const Observer = window.ResizeObserver;
    window.ResizeObserver = class extends Observer {
        constructor(callback) {
            let targets = [];
            super((entries, observer) => {
                const name = targets.join(',');
                stats.observers[name] = (stats.observers[name] || 0) + 1;
                callback(entries, observer);
            });
            this.targets = targets;
        }
        observe(target, options) {
            this.targets.push(target.id || target.tagName + '.' + target.className);
            return super.observe(target, options);
        }
    };
`);

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 720, useContentSize: true,
        webPreferences: { preload, contextIsolation: false, sandbox: false, backgroundThrottling: false, offscreen: true } });
    const page = win.webContents;
    page.setAudioMuted(true);
    const run = code => page.executeJavaScript(code);
    const settle = (ms = 900) => run(`new Promise(done => setTimeout(done, ${ms}))`);
    const until = code => run(`new Promise((done, fail) => {
        const end = Date.now() + 8000, poll = () => {
            if (${code}) done(); else if (Date.now() > end) fail(new Error(${JSON.stringify(code)}));
            else setTimeout(poll, 30);
        }; poll();
    })`);
    const click = selector => run(`document.querySelector(${JSON.stringify(selector)}).click(); 0`);
    const geometry = () => run(`(() => {
        const grid = document.querySelector('#grid'), top = document.querySelector('header.top');
        const rect = el => { const r = el.getBoundingClientRect(); return [r.x, r.y, r.width, r.height]; };
        return { width: innerWidth, height: innerHeight, wrap: top.classList.contains('kinds-wrap'),
            pageOverflow: document.documentElement.scrollWidth - innerWidth,
            scrollOverflow: document.querySelector('#scroller').scrollWidth - document.querySelector('#scroller').clientWidth,
            header: rect(top), controls: [...top.querySelectorAll('button:not([hidden]), input')].filter(el => el.getClientRects().length).map(rect),
            headerParts: [...top.children].filter(el => el.getClientRects().length && getComputedStyle(el).position !== 'absolute').map(rect),
            grid: rect(grid), cards: [...grid.querySelectorAll(':scope > .card')].map(rect),
            counts: [...grid.querySelectorAll('.card .sub')].map(el => el.textContent) };
    })()`);
    let failed = false;
    try {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'galleries' } });
        await until(`document.querySelector('#scopeTabs button') && window.stockAPI`);
        await click('#scopeTabs [data-scope="folders"]');
        await click('#kindChips [data-kind="image"]');
        await until(`document.querySelectorAll('#grid .card.gal').length === 2`);
        await settle(900);
        // Count each actual error event once; never preventDefault or hide renderer errors.
        await run(`window.addEventListener('error', event => __resizeCheck.errors.push(event.message)); 0`);
        const measurements = [];
        for (const width of [842, 1440, 842, 1280, 842, 1440, 842, 1280, 842, 1440, 842, 1280]) {
            win.setContentSize(width, 720);
            await until(`innerWidth === ${width} && innerHeight === 720`);
            await settle();
            const box = await geometry();
            assert.equal(box.pageOverflow, 0, `page overflow at ${width}`);
            assert.equal(box.scrollOverflow, 0, `grid overflow at ${width}`);
            assert.equal(box.cards.length, 14, 'two galleries and twelve loose images stay visible');
            assert.deepEqual(box.counts.slice(0, 2), ['14 images', '9 images'], 'gallery counts stay correct');
            for (const [x, y, w, h] of box.controls) {
                assert.ok(x >= -1 && x + w <= width + 1 && y >= box.header[1] - 1 && y + h <= box.header[1] + box.header[3] + 1,
                    `header control stays in header at ${width}`);
            }
            for (let i = 0; i < box.headerParts.length; i++) for (let j = i + 1; j < box.headerParts.length; j++) {
                const [x, y, w, h] = box.headerParts[i], [xx, yy, ww, hh] = box.headerParts[j];
                assert.ok(Math.min(x + w, xx + ww) - Math.max(x, xx) <= 1 || Math.min(y + h, yy + hh) - Math.max(y, yy) <= 1,
                    `header sections do not overlap at ${width}`);
            }
            for (const [x, , w] of box.cards) assert.ok(w > 0 && x >= box.grid[0] - 1 && x + w <= box.grid[0] + box.grid[2] + 1, 'masonry cards fit');
            await settle(150);
            assert.deepEqual(await geometry(), box, `stable layout at ${width}`);
            measurements.push({ width, wrap: box.wrap, headerHeight: box.header[3] });
        }
        await click('#grid .card.gal');
        await until(`document.querySelectorAll('#grid > .card').length > 14`);
        await settle(700);
        win.setContentSize(842, 720);
        await until('innerWidth === 842');
        await settle(700);
        assert.equal((await geometry()).scrollOverflow, 0, 'open gallery fits narrow layout');
        for (let i = 0; i < 10; i++) {
            for (const scope of ['disk', 'collections', 'folders']) {
                await click('#scopeTabs [data-scope="' + scope + '"]');
                await settle(35);
            }
        }
        await until(`document.querySelectorAll('#grid .card.gal').length === 2`);
        await settle(1500);
        // Every site switched on: the tabs scroll in their own row instead of running under the buttons beside them.
        await click('#scopeTabs [data-scope="online"]');
        await settle(700);
        const tabs = await run(`(() => {
            const el = document.querySelector('#siteTabs'), was = [...el.querySelectorAll('button')].map(b => b.hidden);
            for (const b of el.querySelectorAll('button')) b.hidden = false;
            const end = el.getBoundingClientRect().right;
            const next = Math.min(...[...el.parentElement.children].slice(1).filter(c => c.getClientRects().length && !c.classList.contains('grow')).map(c => c.getBoundingClientRect().left));
            const out = { scrolls: el.scrollWidth > el.clientWidth, clear: end <= next, overflow: document.documentElement.scrollWidth - innerWidth };
            [...el.querySelectorAll('button')].forEach((b, i) => { b.hidden = was[i]; });
            return out;
        })()`);
        assert.deepEqual(tabs, { scrolls: true, clear: true, overflow: 0 }, 'site tabs scroll beside the buttons');
        await click('#scopeTabs [data-scope="folders"]');
        await settle(1500);
        const before = await run('structuredClone(__resizeCheck)');
        await settle(600);
        const after = await run('structuredClone(__resizeCheck)');
        console.log(JSON.stringify({ measurements, stats: after }));
        assert.equal(after.frames, before.frames, 'no recurring animation frames at rest');
        assert.deepEqual(after.observers, before.observers, 'no recurring resize callbacks at rest');
        assert.deepEqual(after.errors, [], 'zero actual window error events');
        console.log('Library resize OK: 12 width changes, open gallery, 30 scope switches, idle settled.');
    } catch (error) {
        failed = true;
        console.error(error.stack);
        console.error('Resize stats:', await run('JSON.stringify(__resizeCheck)').catch(() => 'unavailable'));
    } finally {
        win.destroy();
        // The disposable profile may still be locked by Electron; remove the generated preload only.
        fs.rmSync(preload, { force: true });
        app.exit(failed ? 1 : 0);
    }
}).catch(error => { console.error(error.stack); app.exit(1); });
