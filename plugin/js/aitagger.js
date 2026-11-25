// AI tagging in the background (Settings → AI and tagging). The main process picks what to tag next
// (core/tagger.js); with the panel's own models, the picture or sound comes back here and runs in
// a worker (vendor/ai/worker.js: CLIP / CLAP on the CPU), so the page itself stays smooth.
// It only works while nobody is using the panel: after a few seconds without a click, key or
// scroll, with no download running and no player open.
// eslint-disable-next-line no-unused-vars
const AiTagger = (() => {
    const IDLE_MS = 4000;
    const EMPTY_RECHECK_MS = 60 * 1000;
    const ERROR_RECHECK_MS = 2 * 60 * 1000;

    let setupStatus = null;
    let api = null;
    let hooks = null;
    let worker = null;
    const modelWorked = new Set(); // CLIP and CLAP load separately; one working model cannot vouch for the other
    let running = false;
    let paused = false;
    let timer = 0;
    let lastInput = Date.now();
    let jobId = 0;
    let counts = null;         // { total, done }
    let note = '';             // what's happening, for the status line
    let confirm = null;        // { line }: a big run with the AI connection waits for Start
    const pending = new Map();

    function ensureWorker() {
        if (worker) return worker;
        worker = new Worker('vendor/ai/worker.js', { type: 'module' });
        worker.onmessage = onMessage;
        worker.onerror = e => {
            const err = new Error(e.message || 'The AI model could not start.');
            for (const p of pending.values()) p.reject(err);
            pending.clear();
            worker = null; modelWorked.clear();
        };
        return worker;
    }

    async function onMessage({ data }) {
        if (data.type === 'file') {
            // A model file: from the main process (downloaded once, then from disk).
            try {
                const r = await api.aiModelFile(data.url);
                worker.postMessage({ type: 'file-reply', reqId: data.reqId, status: r.status, bytes: r.bytes }, r.bytes ? [r.bytes.buffer] : []);
            } catch (e) {
                worker.postMessage({ type: 'file-reply', reqId: data.reqId, error: e.message });
            }
            return;
        }
        const p = pending.get(data.id);
        if (!p) return;
        pending.delete(data.id);
        if (data.type === 'result') p.resolve({ tags: data.tags, p: data.p }); else p.reject(new Error(data.message));
    }

    // The CLIP/CLAP WASM heap never shrinks: end the worker when tagging is off or has been idle.
    const WORKER_IDLE_MS = 5 * 60 * 1000;
    let workerIdle = 0;
    function stopWorker() {
        clearTimeout(workerIdle);
        if (!worker) return;
        const err = new Error('The AI worker was stopped.');
        for (const p of pending.values()) p.reject(err);
        pending.clear();
        worker.terminate();
        worker = null; modelWorked.clear();
    }

    function runJob(job) {
        return new Promise((resolve, reject) => {
            const id = ++jobId;
            pending.set(id, { resolve, reject, job });
            clearTimeout(workerIdle);
            ensureWorker().postMessage({ type: 'tag', id, job });
        }).finally(() => {
            if (!pending.size) { clearTimeout(workerIdle); workerIdle = setTimeout(() => { if (!pending.size) stopWorker(); }, WORKER_IDLE_MS); }
        });
    }

    function enabled() { return !!(hooks && (counts?.advanced || (setupStatus?.runId ? setupStatus.state === 'running' && setupStatus.job === 'tags' : hooks.settings().aiTagging))); }

    function schedule(ms) {
        clearTimeout(timer);
        timer = setTimeout(tick, ms);
    }

    // Background details run from Library setup show here too, so browsing is never blocked on them.
    function setupText() {
        const s = setupStatus;
        if (!s?.runId || !['running', 'paused'].includes(s.state) || !['details', 'tags'].includes(s.phase)) return '';
        const label = s.phase === 'tags' ? ['Tagging paused', 'Tagging'] : ['Details paused', 'Fetching details'];
        return `${s.state === 'paused' ? label[0] : label[1]} · ${(s.processed || 0).toLocaleString('en-US')}/${(s.totalWork || 0).toLocaleString('en-US')}`;
    }

    function paint() {
        if (!hooks) return;
        hooks.status({ on: enabled(), paused, counts, note, confirm, running: running || !!pending.size, setupText: setupText() });
    }

    async function refreshCounts() {
        try { counts = await api.aiProgress(); if (counts?.advanced && !running && !paused) schedule(1500); } catch { /* keep the old numbers */ }
        paint();
    }

    async function tick() {
        timer = 0;
        if (!enabled() || paused || running) return paint();
        if (!hooks.isIdle() || Date.now() - lastInput < IDLE_MS) return schedule(1500);
        running = true;
        let next = 200;
        try {
            const r = await api.aiStep();
            if (r.off) { next = 0; return; }
            if (r.waiting) { note = 'Waiting for Library setup'; next = 1500; return; }
            if (r.idle) {
                counts = { total: r.total, done: r.done, advanced: r.advanced };
                note = r.error || (r.done < r.total ? r.waiting || 'Waiting for idle/model' : '');
                next = EMPTY_RECHECK_MS;
                return;
            }
            if (r.confirm) { confirm = r.confirm; note = ''; next = 0; return; }
            if (r.error) { note = r.error; next = r.budget ? 30 * 60 * 1000 : ERROR_RECHECK_MS; return; }
            if (r.tagged) {
                note = '';
                for (const t of r.tagged) hooks.tagged(t.key, t.tags);
                bump(r.tagged.length);
            }
            if (r.job) next = await runLocal(r.job);
        } catch (e) {
            note = e.message;
            next = ERROR_RECHECK_MS;
        } finally {
            running = false;
            paint();
            if (next && enabled() && !paused) schedule(next);
        }
    }

    async function runLocal(job) {
        const model = job.list === 'visual' ? 'visual' : 'sound';
        let res;
        try {
            res = await runJob(job);
        } catch (e) {
            if (!modelWorked.has(model)) {
                // The model didn't load (offline, no space...): try again later, the file isn't to blame.
                await api.aiRelease(job.key, job.lease).catch(() => {});
                note = `The AI model isn't ready: ${e.message}`;
                return ERROR_RECHECK_MS;
            }
            await api.aiFail(job.key, e.message, job.lease).catch(() => {});
            bump(1);
            return 200;
        }
        modelWorked.add(model);
        note = '';
        const r = await api.aiSave(job.key, res.tags, res.p, job.lease);
        // { shown } = stored; { tagged } = the unsure ones went to the cloud AI as a batch.
        if (r && r.tagged) for (const t of r.tagged) hooks.tagged(t.key, t.tags);
        else if (r && r.shown) hooks.tagged(job.key, r.shown);
        if (r && r.error) note = r.error;
        bump(1);
        return 200;
    }

    function bump(n) {
        if (counts) counts.done = Math.min(counts.total, counts.done + n);
        if (counts && counts.done % 25 === 0) refreshCounts();
    }

    // hooks: { settings(), isIdle(), tagged(key, tags), status(info) }
    function receiveSetup(value) {
        setupStatus = value;
        if (value?.runId) paused = value.state === 'paused';
        settingsChanged();
    }
    function start(stockApi, h) {
        api = stockApi;
        hooks = h;
        for (const ev of ['pointerdown', 'keydown', 'wheel', 'pointermove']) {
            window.addEventListener(ev, () => { lastInput = Date.now(); }, { passive: true, capture: true });
        }
        api.onAiDownload(p => {
            note = p.done ? '' : `Downloading the AI model: ${mb(p.loaded)}${p.total ? ` of ${mb(p.total)}` : ''}`;
            paint();
        });
        if (api.onLibrarySetupStatus) api.onLibrarySetupStatus(receiveSetup);
        api.librarySetupStatus?.().then(receiveSetup).catch(() => {});
        window.addEventListener('beforeunload', () => { for (const job of pending.values()) if (job.job) api.aiRelease(job.job.key, job.job.lease).catch(() => {}); });
        settingsChanged();
    }

    const mb = n => `${Math.round(n / 1e6)} MB`;

    // Switched on / off, other engine, other words: start (again) or stop.
    function settingsChanged() {
        if (!enabled()) { clearTimeout(timer); timer = 0; confirm = null; stopWorker(); return paint(); }
        refreshCounts();
        if (!running) schedule(1000);
    }

    // Start on the cost line..
    async function approve() {
        await api.aiApprove().catch(() => {});
        confirm = null;
        paint();
        schedule(300);
    }

    function setPaused(on) {
        paused = !!on;
        if (setupStatus?.runId && ['running', 'paused'].includes(setupStatus.state)) {
            const action = paused ? api.librarySetupPause : api.librarySetupResume;
            action({ runId: setupStatus.runId, expectedRevision: setupStatus.revision }).then(value => { setupStatus = value; settingsChanged(); }).catch(e => { note = e.message; paint(); });
        }
        paint();
        if (!paused) schedule(500);
    }

    // Something new to tag (a download, Tag again): go on soon instead of waiting a minute.
    function poke() {
        refreshCounts();
        if (enabled() && !paused && !running) schedule(1500);
    }

    return { start, settingsChanged, setPaused, approve, poke, isPaused: () => paused };
})();
