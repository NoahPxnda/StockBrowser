// Look check: the Edit library panel against the accepted prototype, same states, same window size.
// Run: npx electron tools/check-edit-look.cjs <outDir>   Writes <state>-panel.png, <state>-proto.png and styles.json (computed-style differences).
const path = require('path');
const fs = require('fs');
const { app, BrowserWindow } = require('electron');

const out = process.argv[2] || path.join(__dirname, '../paperwork/reports/edit-look');
fs.mkdirSync(out, { recursive: true });
const PROTO = path.join(__dirname, '../paperwork/.grill/edit-library/prototype/dist/edit-library.html');
const q = JSON.stringify;
const STATES = ['normal', 'empty', 'one', 'loading', 'error', 'longnames', 'nocovers', 'narrow'];
const SCENE = { normal: 'Normal library', empty: 'Empty library', one: 'One item', loading: 'Loading', error: 'Load error', longnames: 'Long names', nocovers: 'Missing covers' };
// Pairs of selectors present in both pages; computed values are compared.
const PAIRS = ['.titem', '.fr-node', '#grid .fr.band', '#grid .card', '.tray-title', '.btn', '.btn.primary', '.err-card', '.err-card h2', '.err-card p', '.sec-label', '.chip', '.ib'];
const PROPS = ['fontSize', 'fontWeight', 'fontFamily', 'color', 'backgroundColor', 'borderRadius', 'borderTopColor', 'borderTopWidth', 'paddingTop', 'paddingLeft', 'height', 'width', 'gap'];

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: true, focusable: false, width: 1280, height: 800, useContentSize: true });
    const page = win.webContents;
    page.setAudioMuted(true);
    const run = code => page.executeJavaScript(code);
    const settle = (ms = 500) => run(`new Promise(d => setTimeout(d, ${ms}))`);
    const shot = async name => { for (let i = 0; i < 4; i++) { await settle(i ? 800 : 500); try { fs.writeFileSync(path.join(out, name + '.png'), (await page.capturePage()).toPNG()); return; } catch (e) { if (i === 3) throw e; } } };
    const styles = () => run(`(() => { const r = {}; for (const s of ${q(PAIRS)}) { const el = document.querySelector(s); if (!el) continue; const cs = getComputedStyle(el), b = el.getBoundingClientRect(); r[s] = Object.fromEntries(${q(PROPS)}.map(p => [p, p === 'height' ? Math.round(b.height) : p === 'width' ? Math.round(b.width) : cs[p]])); } return r; })()`);
    const panelStyles = {}, protoStyles = {};

    // ---- panel ----
    const panel = async (state, stub) => {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'edit-preview' } });
        await run(`new Promise(d => { const p = () => document.body.classList.contains('editing') && document.querySelector('#treeBody .fr-node') ? d() : setTimeout(p, 40); p(); })`);
        await page.insertCSS('* { transition: none !important; animation: none !important; caret-color: transparent !important; }');
        if (stub) {
            await run(`(() => { const a = window.stockAPI; ${stub} })()`);
            await run(`document.querySelector('#editFinish').click(); 0`);
            await run(`new Promise(d => { const p = () => !document.body.classList.contains('editing') ? d() : setTimeout(p, 40); p(); })`);
            await run(`document.querySelector('#editLibraryBtn').click(); 0`);
            await settle(300);
        }
    };
    const NONE = `a.search = async () => ({ items: [], hasMore: false, total: 0 }); a.organizationTree = async () => ({ revision: 1, franchises: [], loose: [] }); a.organizationUngrouped = async () => ({ revision: 1, total: 0, matching: 0, items: [], hasMore: false, offset: 0, limit: 40 });`;
    const MAP = fn => `{ const s = a.search; a.search = async (...x) => { const r = await s(...x); return { ...r, items: (${fn})(r.items) }; }; }`;
    const LONG = 'An extraordinarily long album title that keeps going and going well past any sensible width ';
    const panelStub = {
        normal: '', empty: NONE, one: `{ const u = a.organizationUngrouped; a.search = async () => ({ items: [], hasMore: false, total: 0 }); a.organizationTree = async () => ({ revision: 1, franchises: [], loose: [] }); a.organizationUngrouped = async (...x) => { const r = await u(...x); return { ...r, total: 1, matching: 1, items: r.items.slice(0, 1), hasMore: false }; }; }`,
        loading: `{ const s = a.search; const hang = f => (...x) => document.body.classList.contains('editing') ? new Promise(() => {}) : f(...x); a.search = hang(s); a.organizationTree = hang(a.organizationTree); a.organizationUngrouped = hang(a.organizationUngrouped); }`,
        error: `a.search = async () => { throw new Error('The library file is locked.'); }; a.organizationTree = async () => { throw new Error('locked'); };`,
        longnames: MAP(`i => i.map(t => ({ ...t, title: ${q(LONG)}.repeat(2) + t.title }))`),
        nocovers: MAP('i => i.map(t => ({ ...t, cover: null, thumb: null, image: null, localThumb: null }))') + ` { const o = a.openPlaylist; a.openPlaylist = async (...x) => { const r = await o(...x); return { ...r, items: (r.items || []).map(t => ({ ...t, cover: null, thumb: null, image: null, localThumb: null })) }; }; a.localThumb = async () => null; }`,
    };
    for (const s of STATES) {
        if (s === 'narrow') { win.setContentSize(720, 800); await panel(s, ''); await settle(); }
        else await panel(s, panelStub[s]);
        await shot(s + '-panel');
        panelStyles[s] = await styles();
        if (s === 'narrow') win.setContentSize(1280, 800);
    }

    // ---- prototype ----
    const scene = async label => {
        await run(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'p', ctrlKey: true, altKey: true, bubbles: true }))`);
        await settle(200);
        await run(`[...document.querySelectorAll('.states .menu-item')].find(b => b.textContent.includes(${q(label)}))?.click()`);
        await settle(300);
    };
    for (const s of STATES) {
        await win.loadFile(PROTO);
        await settle(800);
        await page.insertCSS('* { transition: none !important; animation: none !important; caret-color: transparent !important; }');
        await run(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Edit library')?.click()`);
        await settle(400);
        if (s === 'narrow') { win.setContentSize(720, 800); await scene('Narrow window'); }
        else if (s !== 'normal') await scene(SCENE[s]);
        await shot(s + '-proto');
        protoStyles[s] = await styles();
        if (s === 'narrow') win.setContentSize(1280, 800);
    }

    // ---- differences ----
    const diffs = [];
    for (const s of STATES) for (const sel of PAIRS) {
        const a = panelStyles[s][sel], b = protoStyles[s][sel];
        if (!a || !b) { if (!!a !== !!b) diffs.push({ state: s, sel, only: a ? 'panel' : 'prototype' }); continue; }
        for (const p of PROPS) if (a[p] !== b[p]) diffs.push({ state: s, sel, prop: p, panel: a[p], prototype: b[p] });
    }
    fs.writeFileSync(path.join(out, 'styles.json'), JSON.stringify(diffs, null, 1));
    console.log(`look check: ${diffs.length} style differences, shots in ${out}`);
    app.quit();
});
