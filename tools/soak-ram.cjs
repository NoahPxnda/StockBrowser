// Soak test: a long browsing session compressed by cycles. The leaks here depend on how many actions were done, not on
// wall-clock time, so each cycle = open a heavy view, scroll to its end, hover cards, leave, force GC, wait, measure.
// Drives the real panel through tools/sandbox.cjs (temporary copy of the real app data, muted, writes outside the sandbox refused).
//
// Run:  node tools/soak-ram.cjs [--cycles 50] [--view disk-davinci|library-video|library-audio|online-images]
//                               [--electron <electron.exe>] [--wait 10] [--hover 15] [--dwell 400]
//                               [--max-total <MB>] [--max-slope <MB/cycle>] [--report <file.md>] [--hammer]
//   --electron  default: an Electron 45 found in the npx cache or node_modules. Resolve's own build:
//               "C:\Program Files\Blackmagic Design\DaVinci Resolve\Electron\electron.exe" (36.3.2)
//   --wait      seconds between "left + GC" and the measurement (default 10)
//   --objs      log renderer object counts and total collection entries
//   --pressure  simulate critical renderer memory pressure after GC
//   --leave     leave DaVinci for Online (default) or another Folders folder (disk)
//   --hammer    also pushes thousands of synthetic keys through the panel's own capSize()/waves-cap code (read from
//               plugin/js/app.js) and checks that the live caches in the panel never exceed 2,000 / 1,500 entries
//   --cycles 0 with --hammer runs only the synthetic check (no app).
//   --dir       sandbox copy folder (default <temp>/stockbrowser-soak-<port>; made on the first run, reused after)
// Measures private MB per process (main, GPU, panel, other) from app.getAppMetrics() in the main process (reached through
// --inspect), DOM nodes, and the sizes of the panel's Maps (found with Runtime.queryObjects; the caches are closure-private).
// Verdict: slope of "total after leaving" over cycles (first 3 are warm-up when there are 8+) and the highest total.
// Also per cycle: card pictures decoded and whether the window is shown. A GPU-process restart fails the run; a hidden window makes it
// INVALID (a never-shown window, e.g. show() stubbed out, keeps ~100 MB of GPU memory per cycle that a shown window frees), and so does a cycle with no cards.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf('--' + name); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback; };
const flag = name => argv.includes('--' + name);
const cycles = Number(arg('cycles', 50));
const view = arg('view', 'disk-davinci');
const waitS = Number(arg('wait', 10));
const hoverN = Number(arg('hover', 15));
const dwell = Number(arg('dwell', 400));
const port = Number(arg('port', 9392));
const dir = path.resolve(arg('dir', path.join(os.tmpdir(), 'stockbrowser-soak-' + port)));
const root = path.resolve(__dirname, '..');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const VIEWS = ['disk-davinci', 'library-video', 'library-audio', 'online-images'];
if (!VIEWS.includes(view)) { console.error('--view must be one of ' + VIEWS.join(', ')); process.exit(2); }

// ---------- synthetic cap check: the real capSize / weigh / waves cap, taken from the panel's source ----------
function hammer() {
    const src = fs.readFileSync(path.join(root, 'plugin/js/app.js'), 'utf8').replace(/\r\n/g, '\n');
    const a = src.indexOf('const answerBytes'), f = src.indexOf('function capSize'), b = src.indexOf('\n    }\n', f);
    if (a < 0 || f < 0 || b < 0) return [{ name: 'capSize found in app.js', ok: false, note: 'source layout changed; update the extraction' }];
    const capSize = new Function(`${src.slice(a, b + 6)}; return capSize;`)();
    const out = [];
    for (const [name, make] of [['Map of promises (streams/bgWaves)', () => new Map()], ['Set (measured/cachedAhead)', () => new Set()]]) {
        const c = make(), N = 6000;
        for (let i = 0; i < N; i++) { const k = 'syn-' + i; if (c instanceof Map) c.set(k, Promise.resolve(null)); else c.add(k); capSize(c); }
        const has = k => c.has(k);
        out.push({ name: `${name}: ${N} keys`, ok: c.size <= 2000 && !has('syn-0') && has('syn-' + (N - 1)), note: `size ${c.size} (cap 2,000), oldest evicted: ${!has('syn-0')}, newest kept: ${has('syn-' + (N - 1))}` });
    }
    // The waves call as written in the source: capSize(waves, <entries>, <bytes>). Real peaks are ~400-number arrays.
    const m = /capSize\(waves, (\d+), (\d+) \* 1024 \* 1024\)/.exec(src);
    const cap = m ? +m[1] : 0, capBytes = m ? m[2] * 1024 * 1024 : 0, waves = new Map();
    for (let i = 0; i < 5000; i++) { waves.set('w' + i, Array(i % 2 ? 100 : 400).fill(1)); capSize(waves, cap, capBytes); }
    out.push({ name: 'waves: 5000 keys', ok: cap === 1500 && waves.size <= 1500 && !waves.has('w0') && waves.has('w4999'), note: `source says ${cap} entries / ${capBytes >> 20} MB, size ${waves.size}` });
    return out;
}

// ---------- locate an Electron ----------
function findElectron() {
    const local = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
    if (fs.existsSync(local)) return local;
    const npx = path.join(process.env.LOCALAPPDATA || '', 'npm-cache', '_npx');
    if (fs.existsSync(npx)) {
        const found = fs.readdirSync(npx).map(d => path.join(npx, d, 'node_modules', 'electron')).filter(d => fs.existsSync(path.join(d, 'dist', 'electron.exe')))
            .sort((x, y) => JSON.parse(fs.readFileSync(path.join(y, 'package.json'), 'utf8')).version.localeCompare(JSON.parse(fs.readFileSync(path.join(x, 'package.json'), 'utf8')).version, undefined, { numeric: true }));
        if (found[0]) return path.join(found[0], 'dist', 'electron.exe');
    }
    return null;
}

const results = [];
function report(lines) { for (const l of lines) console.log(l); }

async function main() {
    let synth = [];
    if (flag('hammer')) {
        synth = hammer();
        console.log('Synthetic cap check:');
        for (const s of synth) console.log(`  ${s.ok ? 'PASS' : 'FAIL'}  ${s.name}: ${s.note}`);
        if (!cycles) process.exit(synth.every(s => s.ok) ? 0 : 1);
    }
    const electron = arg('electron', findElectron());
    if (!electron || !fs.existsSync(electron)) { console.error('No Electron found; pass --electron <path>'); process.exit(2); }

    // Child: sandbox with the inspector (main-process metrics, GC) and expose-gc for the panel.
    const child = spawn(electron, ['--inspect=0', '--js-flags=--expose-gc', path.join(__dirname, 'sandbox.cjs'), '--dir', dir, '--port', String(port)],
        { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: false });
    let inspectUrl = '', log = '';
    const onData = d => { log += d; const m = /ws:\/\/127\.0\.0\.1:\d+\/[\w-]+/.exec(String(d)); if (m && !inspectUrl) inspectUrl = m[0]; };
    child.stdout.on('data', onData); child.stderr.on('data', onData);
    let alive = true; child.on('exit', () => { alive = false; });
    process.on('exit', () => { if (alive && !child.killed) child.kill(); });
    const quit = async () => { try { await call('POST', '/quit'); } catch { /* already gone */ } await sleep(800); if (alive) child.kill(); };
    process.on('SIGINT', async () => { await quit(); process.exit(130); });

    const base = `http://127.0.0.1:${port}`;
    const call = async (method, p, body) => {
        // A dead or hung panel never answers: give up instead of waiting forever (main().catch then ends the run).
        const r = await fetch(base + p, { method, signal: AbortSignal.timeout(90000), body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
        return r.json();
    };
    const ev = async expr => { const r = await call('POST', '/eval', expr); if (r.error) throw new Error(r.error); return r.value; };
    const cdp = (method, params) => call('POST', '/cdp', { method, params });
    for (let i = 0; i < 300; i++) { try { if ((await call('GET', '/health')).ready) break; } catch { /* not up yet */ } await sleep(1000); if (i === 299 || !alive) { console.error('sandbox did not start\n' + log.slice(-1500)); process.exit(1); } }
    // Main-process evaluation over the inspector (Node 22+ has a global WebSocket). Resolve's Electron 36 refuses --inspect:
    // then there is no inspector URL and the per-process private bytes come from Windows (PowerShell) instead.
    let ws = null, nid = 0; const pending = new Map();
    if (inspectUrl) {
        ws = new WebSocket(inspectUrl);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('inspector connect failed')); });
        ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
    }
    const main = (method, params) => new Promise(res => { const id = ++nid; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })); });
    const mainEval = async expression => { const r = await main('Runtime.evaluate', { expression, returnByValue: true }); if (r.error || r.result.exceptionDetails) throw new Error(JSON.stringify(r).slice(0, 400)); return r.result.result.value; };
    const winMetrics = () => {
        // Descendants of the sandbox process, typed by their command line; PrivateMemorySize64 = private bytes.
        const ps = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine; $ids = @(${child.pid}); do { $n = @($all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId } | ForEach-Object { $_.ProcessId }); $ids += $n } while ($n.Count); `
            + `$ids | ForEach-Object { $id = $_; $p = Get-Process -Id $id -ErrorAction SilentlyContinue; if ($p) { $c = ($all | Where-Object { $_.ProcessId -eq $id }).CommandLine; [pscustomobject]@{ pid = $id; priv = $p.PrivateMemorySize64; type = if ($c -match '--type=gpu-process') { 'GPU' } elseif ($c -match '--type=renderer') { 'Tab' } elseif ($c -match '--type=') { 'Utility' } else { 'Browser' } } } } | ConvertTo-Json -Compress`;
        const r = spawnSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' });
        const v = JSON.parse(r.stdout); return (Array.isArray(v) ? v : [v]).map(m => ({ pid: m.pid, type: m.type, priv: m.priv / 1024 }));
    };
    const metrics = async () => {
        const list = ws ? JSON.parse(await mainEval(`JSON.stringify(process.mainModule.require('electron').app.getAppMetrics().map(m => ({ pid: m.pid, type: m.type, priv: m.memory.privateBytes })))`)) : winMetrics();
        const mb = t => Math.round(list.filter(m => m.type === t).reduce((s, m) => s + m.priv, 0) / 1024);
        const o = { main: mb('Browser'), gpu: mb('GPU'), panel: mb('Tab') };
        o.other = Math.round(list.reduce((s, m) => s + m.priv, 0) / 1024) - o.main - o.gpu - o.panel;
        o.total = o.main + o.gpu + o.panel + o.other;
        o.gpuPid = list.filter(m => m.type === 'GPU').map(m => m.pid).join(','); // a new pid = the GPU process restarted, not freed memory
        return o;
    };
    const gc = async () => {
        if (ws) await main('HeapProfiler.collectGarbage').catch(() => {});
        await cdp('HeapProfiler.collectGarbage').catch(() => {});
        await ev('(window.gc && window.gc(), 1)').catch(() => {});
        if (flag('pressure')) await cdp('Memory.simulatePressureNotification', { level: 'critical' }).catch(() => {}); // diagnostic: drops purgeable caches, so what is left is a real leak
    };
    const electronVersion = ws ? await mainEval('process.versions.electron') : (await ev('navigator.userAgent')).match(/Electron\/([\d.]+)/)[1];
    if (!ws) console.log('no inspector in this Electron: memory from Windows private bytes (PowerShell), main-process GC skipped');

    // ---------- driving the panel ----------
    await call('POST', '/resize', { w: 1400, h: 900 });
    const scale = async () => { const m = await cdp('Page.getLayoutMetrics'); return m.layoutViewport.clientWidth / m.cssLayoutViewport.clientWidth; };
    const click = sel => ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return false; e.click(); return true; })()`);
    const waitFor = async (expr, ms = 20000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await ev(expr).catch(() => false)) return true; await sleep(250); } return false; };
    const scope = s => click(`[data-scope=${s}]`);
    const kind = k => click(`#kindChips [data-kind=${k}]`);
    const openFolder = name => ev(`(() => { const n = [...document.querySelectorAll('#diskTree .nm')].find(e => e.textContent.trim() === ${JSON.stringify(name)}); if (!n) return false; n.closest('[role],button,li,div').click(); return true; })()`);
    const cardCount = () => ev(`document.querySelectorAll('.card').length`);

    async function openHeavy() {
        if (view === 'disk-davinci') { await scope('disk'); await waitFor(`!!document.querySelector('#diskTree .nm')`); if (!await openFolder('DaVinci')) throw new Error('folder DaVinci not found in the copy'); }
        else if (view === 'online-images') { await scope('online'); await kind('image'); }
        else { await scope('folders'); await kind(view === 'library-video' ? 'video' : 'audio'); }
        await waitFor(`document.querySelectorAll('.card').length > 0`, 30000);
    }
    async function leave() {
        if (view === 'disk-davinci' && arg('leave', 'online') === 'online') await scope('online');
        else { await scope('disk'); await waitFor(`!!document.querySelector('#diskTree .nm')`); await openFolder('Sound Effects'); }
        await sleep(1500);
    }
    // Scroll the panel's scroller to the bottom until it stops growing (paged views load more at the end).
    const scrollToEnd = () => ev(`(async () => {
        const s = document.querySelector('#scroller'); if (!s) return 0;
        let still = 0, last = -1, rounds = 0, t0 = performance.now();
        while (still < 4 && rounds++ < 400 && performance.now() - t0 < 90000) {
            s.scrollTop = s.scrollHeight;
            await new Promise(r => setTimeout(r, 350));
            const sig = s.scrollHeight + ':' + document.querySelectorAll('.card').length;
            still = sig === last ? still + 1 : 0; last = sig;
        }
        return rounds;
    })()`);
    // Real mouse moves over the cards at the end of the view (hover previews start on mouseenter), then away.
    async function hover(n) {
        const k = await scale();
        const rects = await ev(`(() => { const h = innerHeight; return [...document.querySelectorAll('.card')].map(c => c.getBoundingClientRect()).filter(r => r.width > 20 && r.top >= 60 && r.bottom <= h - 10).map(r => [r.x + r.width / 2, r.y + r.height / 2]); })()`);
        const step = Math.max(1, Math.floor(rects.length / n));
        let done = 0;
        for (let i = 0; i < rects.length && done < n; i += step, done++) {
            await call('POST', '/mouse', { type: 'move', x: rects[i][0] * k, y: rects[i][1] * k });
            await sleep(dwell);
        }
        await call('POST', '/mouse', { type: 'move', x: 5, y: 5 });
        return done;
    }
    async function sampleObjects(constructor, functionDeclaration) {
        // CDP retains the query result and all its objects until the named group is released.
        const objectGroup = 'stockbrowser-soak-sample';
        try {
            const proto = await cdp('Runtime.evaluate', { expression: `${constructor}.prototype`, objectGroup });
            const query = await cdp('Runtime.queryObjects', { prototypeObjectId: proto.result.objectId, objectGroup });
            const sample = await cdp('Runtime.callFunctionOn', {
                objectId: query.objects.objectId, objectGroup, returnByValue: true, functionDeclaration,
            });
            if (sample.exceptionDetails) throw new Error(`Could not sample ${constructor} objects`);
            return sample.result.value;
        } finally {
            const released = await cdp('Runtime.releaseObjectGroup', { objectGroup });
            if (released.error) throw new Error(released.error);
        }
    }

    // Sizes of every Map in the panel, grouped by what is in them.
    async function caches() {
        return sampleObjects('Map', `function () {
            const o = { bgWaves: 0, waves: 0, promiseMaps: [], blobs: 0, biggest: 0 };
            for (const m of this) {
                if (m.size < 10) continue;
                o.biggest = Math.max(o.biggest, m.size);
                const [k, v] = m.entries().next().value;
                if (typeof k !== 'string') continue;
                if (v && typeof v.then === 'function') { if (/^[lvp]\\|/.test(k)) o.bgWaves = Math.max(o.bgWaves, m.size); else o.promiseMaps.push(m.size); }
                else if (Array.isArray(v) || ArrayBuffer.isView(v)) o.waves = Math.max(o.waves, m.size);
                else if (v instanceof Blob || (typeof v === 'string' && v.startsWith('blob:')) || (v && typeof v === 'object' && (v.blob || v.url))) o.blobs = Math.max(o.blobs, m.size);
            }
            o.promiseMaps.sort((a, b) => b - a); return o;
        }`);
    }
    // diagnostic (--objs): live object counts by kind, to see which JS objects pile up from cycle to cycle
    async function objCounts() {
        const out = {};
        for (const k of ['Map', 'Set', 'Array', 'Promise', 'Function', 'WeakMap', 'Error', 'ArrayBuffer', 'Blob', 'AbortController']) {
            out[k] = await sampleObjects(k, `function () {
                let entries = 0;
                for (const object of this) entries += object.size ?? object.length ?? 0;
                return { count: this.length, entries };
            }`);
        }
        return out;
    }
    const domNodes = () => ev(`document.getElementsByTagName('*').length`);

    console.log(`Electron ${electronVersion}, view ${view}, ${cycles} cycles, wait ${waitS}s, sandbox ${dir}`);
    const t0 = Date.now();
    const base0 = await metrics();
    console.log(`start: total ${base0.total} MB (main ${base0.main}, GPU ${base0.gpu}, panel ${base0.panel})`);
    const cons0 = (await call('GET', '/console?since=0')).next;
    // A crashed panel renderer stops the run at once as a failure (its calls would otherwise only time out).
    const crashWatch = setInterval(async () => {
        const crash = ((await call('GET', '/console?since=' + cons0).catch(() => null))?.events || []).find(e => e.kind === 'crash');
        if (!crash) return;
        clearInterval(crashWatch);
        console.log(`\nPanel renderer crashed (${crash.text}) after ${results.length} cycles\nVERDICT: FAIL`);
        await quit(); process.exit(1);
    }, 2000);
    const head = 'cycle  peak  after  main   gpu panel other   nodes  cards  bgWaves streams waves  secs';
    console.log(head);
    for (let c = 1; c <= cycles; c++) {
        const tc = Date.now();
        await openHeavy();
        await scrollToEnd();
        const cards = await cardCount();
        // Pictures actually decoded, and whether the window is shown: a never-shown window keeps GPU frames it never presents.
        const imgs = await ev(`[...document.querySelectorAll('.card img')].filter(i => i.complete && i.naturalWidth > 0).length`);
        const visible = (await call('GET', '/health')).visible === false ? 'hidden' : 'visible'; // the page itself says visible either way
        const hovered = await hover(hoverN);
        const peak = (await metrics()).total;
        await leave();
        await gc();
        await sleep(waitS * 1000);
        await gc(); await sleep(500);
        const m = await metrics(), nodes = await domNodes(), cs = await caches();
        const hu = await cdp('Runtime.getHeapUsage').catch(() => null); // panel JS heap: separates JS growth from decode/GPU memory
        if (flag('objs')) console.log('  objs ' + JSON.stringify(await objCounts()));
        const row = { cycle: c, imgs, visible, jsHeap: hu ? Math.round(hu.usedSize / 1048576) : -1, peak, ...m, nodes, cards, hovered, bgWaves: cs.bgWaves, streams: cs.promiseMaps[0] ?? 0, waves: cs.waves, blobs: cs.blobs, secs: Math.round((Date.now() - tc) / 1000) };
        results.push(row);
        console.log(`${String(c).padStart(5)} ${String(peak).padStart(5)} ${String(m.total).padStart(6)} ${String(m.main).padStart(5)} ${String(m.gpu).padStart(5)} ${String(m.panel).padStart(5)} ${String(m.other).padStart(5)} ${String(nodes).padStart(7)} ${String(cards).padStart(6)} ${String(cs.bgWaves).padStart(8)} ${String(row.streams).padStart(7)} ${String(cs.waves).padStart(5)} ${String(row.secs).padStart(5)}   js ${row.jsHeap} MB, imgs ${imgs}${visible === 'visible' ? '' : ', window ' + visible}`);
    }
    const events = (await call('GET', '/console?since=' + cons0)).events;
    const crashes = events.filter(e => e.kind === 'crash' || e.kind === 'unresponsive').length, errors = events.filter(e => e.kind === 'console' && e.level >= 3).length;
    clearInterval(crashWatch); await quit(); if (ws) ws.close();

    // ---------- verdict ----------
    const skip = results.length >= 8 ? 3 : 0, fit = results.slice(skip);
    const slope = (() => {
        if (fit.length < 2) return NaN;
        const n = fit.length, xs = fit.map(r => r.cycle), ys = fit.map(r => r.total), mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n;
        return xs.reduce((s, x, i) => s + (x - mx) * (ys[i] - my), 0) / xs.reduce((s, x) => s + (x - mx) ** 2, 0);
    })();
    const maxTotal = Math.max(...results.map(r => Math.max(r.total, r.peak))), maxAfter = Math.max(...results.map(r => r.total));
    const major = Number(electronVersion.split('.')[0]);
    const capMB = Number(arg('max-total', major >= 45 ? 550 : 1000)), capSlope = Number(arg('max-slope', 2));
    const okSlope = slope < capSlope, okTotal = maxAfter <= capMB;
    const cacheOk = results.every(r => r.bgWaves <= 2000 && r.streams <= 2000 && r.waves <= 1500) && synth.every(s => s.ok);
    const gpuRestarts = results.filter((r, i) => i && r.gpuPid !== results[i - 1].gpuPid).length, hidden = results.filter(r => r.visible !== 'visible').length;
    const empty = results.filter(r => !r.cards).length; // nothing listed (e.g. a fixture whose Library folder moved): nothing was browsed
    const verdict = hidden || empty ? 'INVALID' : okSlope && okTotal && cacheOk && !crashes && !gpuRestarts ? 'PASS' : 'FAIL';
    const lines = [
        '', `Electron ${electronVersion} · ${view} · ${results.length} cycles · ${Math.round((Date.now() - t0) / 60000)} min`,
        `Slope of total after leaving (cycles ${fit[0] && fit[0].cycle}-${fit.at(-1) && fit.at(-1).cycle}): ${slope.toFixed(2)} MB/cycle (limit ${capSlope}) ${okSlope ? 'ok' : 'FAIL'}`,
        `Highest total after leaving: ${maxAfter} MB (limit ${capMB}) ${okTotal ? 'ok' : 'FAIL'}; highest peak ${maxTotal} MB; first/last after-leaving ${results[0]?.total}/${results.at(-1)?.total} MB`,
        `Caches: bgWaves max ${Math.max(...results.map(r => r.bgWaves))}, streams max ${Math.max(...results.map(r => r.streams))}, waves max ${Math.max(...results.map(r => r.waves))} ${cacheOk ? 'ok' : 'FAIL'}`,
        `Page errors ${errors}, crashes/unresponsive ${crashes}, GPU-process restarts ${gpuRestarts}`,
        ...(hidden ? [`Window hidden in ${hidden} cycles: a never-shown window holds GPU memory a shown one frees (chunk 325), so these numbers say nothing about the panel`] : []),
        ...(empty ? [`No cards in ${empty} cycles: the view listed nothing, so nothing was browsed (check the fixture's Library folder)`] : []), `VERDICT: ${verdict}`];
    report(lines);
    const out = arg('report', '');
    if (out) {
        const md = [`# Soak run — ${new Date().toISOString().slice(0, 10)}`, '', '```', ...lines.filter(Boolean), '```', '', '| cycle | peak | after | main | GPU | panel | other | nodes | cards | bgWaves | streams | waves | imgs | s |', '|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|',
            ...results.map(r => `| ${r.cycle} | ${r.peak} | ${r.total} | ${r.main} | ${r.gpu} | ${r.panel} | ${r.other} | ${r.nodes} | ${r.cards} | ${r.bgWaves} | ${r.streams} | ${r.waves} | ${r.imgs} | ${r.secs} |`)].join('\n');
        fs.writeFileSync(path.resolve(out), md);
        console.log('written ' + out);
    }
    process.exit(verdict === 'PASS' ? 0 : 1);
}
main().catch(e => { console.error(e); console.log(`VERDICT: FAIL (run stopped: ${e.message})`); process.exit(1); });
