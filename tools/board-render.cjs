// Renders a redesign board (plans/redesign/boards/<Board>.dc.html) with its sample data and Graphite
// in a Chrome page driven over CDP. FOR YOU notes and frozen demo states (hov) are hidden.
// Library use:  const { renderBoard } = require('./board-render.cjs');  await renderBoard(cdp, 'Browse')
// CLI:          node tools/board-render.cjs <Board> [--out dir] [--selftest]
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const BOARDS = path.resolve(__dirname, '../plans/redesign/boards');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---- template engine: {{expr}}, <sc-for list as>, <sc-if value>; hint-* attributes are ignored ----
// A name the board's renderVals never returns (the Settings board's `pages`) renders as nothing, as in the designer, instead of throwing.
const evaluate = (expr, scope) => { try { return new Function('scope', `with (scope) { return (${expr}); }`)(scope); } catch (e) { if (e instanceof ReferenceError) return undefined; throw e; } };
const TAG = /<(\/?)sc-(for|if)\b([^>]*)>/g;

function parse(html) {
    const root = { children: [] }, stack = [root];
    let last = 0, m;
    TAG.lastIndex = 0;
    while ((m = TAG.exec(html))) {
        if (m.index > last) stack[stack.length - 1].children.push({ text: html.slice(last, m.index) });
        last = TAG.lastIndex;
        if (m[1]) { stack.pop(); continue; }
        const attrs = {};
        for (const a of m[3].matchAll(/([\w-]+)="([^"]*)"/g)) attrs[a[1]] = a[2];
        const node = { kind: m[2], attrs, children: [] };
        stack[stack.length - 1].children.push(node);
        stack.push(node);
    }
    if (last < html.length) root.children.push({ text: html.slice(last) });
    return root;
}

const fill = (text, scope) => text.replace(/\{\{([\s\S]*?)\}\}/g, (_, expr) => { const v = evaluate(expr, scope); return v == null || v === false ? '' : String(v); });
const inner = value => value.replace(/^\{\{([\s\S]*)\}\}$/, '$1');

function render(node, scope) {
    if (node.text !== undefined) return fill(node.text, scope);
    if (node.kind === 'for') {
        const list = evaluate(inner(node.attrs.list), scope) || [];
        return list.map(item => node.children.map(c => render(c, Object.assign(Object.create(scope), { [node.attrs.as]: item }))).join('')).join('');
    }
    if (node.kind === 'if') return evaluate(inner(node.attrs.value), scope) ? node.children.map(c => render(c, scope)).join('') : '';
    return node.children.map(c => render(c, scope)).join('');
}

// Frozen hover states are demo only: hov:true becomes false and "hov" leaves cls.
function stripDemo(value) {
    if (Array.isArray(value)) return value.forEach(stripDemo);
    if (!value || typeof value !== 'object') return;
    if (value.hov === true) value.hov = false;
    if (typeof value.cls === 'string') value.cls = value.cls.split(/\s+/).filter(c => c && c !== 'hov').join(' ');
    Object.values(value).forEach(stripDemo);
}

// Board file -> a static HTML document (no fonts link, no support.js, no DCLogic).
function boardHtml(name) {
    const src = fs.readFileSync(path.join(BOARDS, `${name}.dc.html`), 'utf8');
    const markup = /<x-dc>([\s\S]*?)<\/x-dc>/.exec(src)[1].replace(/<helmet>[\s\S]*?<\/helmet>/, '');
    const helmet = (/<helmet>([\s\S]*?)<\/helmet>/.exec(src) || [, ''])[1];
    const style = [...helmet.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n');
    const code = /<script type="text\/x-dc"[^>]*>([\s\S]*?)<\/script>/.exec(src)[1];
    class DCLogic { constructor() { this.props = { direction: 'Graphite' }; } }
    const Component = new Function('DCLogic', `${code}; return Component;`)(DCLogic);
    const vals = new Component().renderVals();
    stripDemo(vals);
    const body = render(parse(markup), vals);
    const theme = fs.readFileSync(path.join(BOARDS, 'theme.css'), 'utf8');
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${name}</title><style>${theme}\n${style}\n.sb{width:100vw;height:100vh}html,body{margin:0}</style></head><body>${body}</body></html>`;
}

// cdp(method, params) -> result. Loads the board, hides notes, returns { png, boxes, run }.
async function renderBoard(cdp, name, { width = 1280, height = 800, dir, css = '' } = {}) {
    const out = dir || path.resolve('.test-tmp/redesign/boards');
    fs.mkdirSync(out, { recursive: true });
    const file = path.join(out, `${name}.html`);
    fs.writeFileSync(file, boardHtml(name));
    await cdp('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
    await cdp('Page.navigate', { url: pathToFileURL(file).href });
    const run = async expression => {
        const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
    };
    for (let i = 0; i < 50 && (await run('document.readyState')) !== 'complete'; i++) await sleep(50);
    await run(`document.querySelectorAll('.fyi').forEach(n => n.remove())`);
    // css: a chunk's user-approved size override (e.g. a board drawn as a docked sheet, built as a dialog).
    if (css) { await run(`document.head.append(Object.assign(document.createElement('style'), { textContent: ${JSON.stringify(css)} }))`); await sleep(100); }
    const shot = await cdp('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width, height, scale: 1 } });
    const boxes = selectors => run(`(${(map => Object.fromEntries(Object.entries(map).map(([k, sel]) => {
        const el = document.querySelector(sel);
        if (!el) return [k, null];
        const r = el.getBoundingClientRect();
        return [k, { x: r.x, y: r.y, width: r.width, height: r.height }];
    })))})(${JSON.stringify(selectors)})`);
    return { png: Buffer.from(shot.data, 'base64'), boxes, run };
}

// ---- CLI ----
async function withChrome(fn, port = 9335) {
    const { spawn } = require('node:child_process');
    const profile = path.resolve('.test-tmp/redesign/board-cli');
    fs.mkdirSync(profile, { recursive: true });
    const chrome = spawn(process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
    try {
        let targets;
        for (let i = 0; i < 80; i++) { try { targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); break; } catch { await sleep(100); } }
        if (!targets) throw Error('Chrome did not start');
        const ws = new WebSocket(targets.find(t => t.type === 'page').webSocketDebuggerUrl);
        await new Promise(resolve => { ws.onopen = resolve; });
        let seq = 0; const pending = new Map();
        ws.onmessage = e => { const m = JSON.parse(e.data); const p = pending.get(m.id); if (!p) return; pending.delete(m.id); m.error ? p.reject(Error(JSON.stringify(m.error))) : p.resolve(m.result); };
        const cdp = (method, params = {}) => new Promise((resolve, reject) => { const id = ++seq; pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, method, params })); });
        await cdp('Page.enable'); await cdp('Runtime.enable');
        try { return await fn(cdp); } finally { ws.close(); }
    } finally { chrome.kill(); }
}

if (require.main === module) {
    const args = process.argv.slice(2);
    const name = args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--out');
    const outIdx = args.indexOf('--out');
    const dir = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : path.resolve('.test-tmp/redesign/boards');
    withChrome(async cdp => {
        if (args.includes('--selftest')) {
            const count = async (board, sel) => { const b = await renderBoard(cdp, board, { dir }); return b.run(`document.querySelectorAll(${JSON.stringify(sel)}).length`); };
            const checks = [['Browse', '.vcard', 8], ['Browse', '.fyi', 0], ['Browse', '.hov', 0], ['Sounds', '.scard', 15]];
            let bad = 0;
            for (const [board, sel, want] of checks) { const got = await count(board, sel); const ok = got === want; if (!ok) bad++; console.log(`${ok ? 'ok  ' : 'FAIL'} ${board} ${sel}: ${got} (want ${want})`); }
            process.exitCode = bad ? 1 : 0;
            return;
        }
        if (!name) throw Error('usage: node tools/board-render.cjs <Board> [--out dir] [--selftest]');
        const b = await renderBoard(cdp, name, { dir });
        fs.writeFileSync(path.join(dir, `${name}.png`), b.png);
        console.log(path.join(dir, `${name}.png`));
    }).catch(e => { console.error(e.message); process.exitCode = 1; });
}

module.exports = { renderBoard, boardHtml, withChrome };
