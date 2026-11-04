// AI tagging in the background (Settings → AI). The main process picks what to tag next
// (core/tagger.js); with the panel's own models, the picture or sound comes back here and runs in
// a worker (vendor/ai/worker.js: CLIP / CLAP on the CPU), so the page itself stays smooth.
// It only works while nobody is using the panel: after a few seconds without a click, key or
// scroll, with no download running and no player open.
// eslint-disable-next-line no-unused-vars
const AiTagger = (() => {
    const IDLE_MS = 4000;
    const EMPTY_RECHECK_MS = 60 * 1000;
    const ERROR_RECHECK_MS = 2 * 60 * 1000;

    let api = null;
    let hooks = null;
    let worker = null;
    let modelWorked = false;   // once a file worked, a failure is that file's, not the model's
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
            worker = null;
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

    function runJob(job) {
        return new Promise((resolve, reject) => {
            const id = ++jobId;
            pending.set(id, { resolve, reject });
            ensureWorker().postMessage({ type: 'tag', id, job });
        });
    }

    function enabled() { return !!(hooks && hooks.settings().aiTagging); }

    function schedule(ms) {
        clearTimeout(timer);
        timer = setTimeout(tick, ms);
    }

    function paint() {
        if (!hooks) return;
        hooks.status({ on: enabled(), paused, counts, note, confirm, running: running || !!pending.size });
    }

    async function refreshCounts() {
        try { counts = await api.aiProgress(); } catch { /* keep the old numbers */ }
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
            if (r.idle) {
                counts = { total: r.total, done: r.done };
                note = r.error || '';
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
        let res;
        try {
            res = await runJob(job);
        } catch (e) {
            if (!modelWorked) {
                // The model didn't load (offline, no space...): try again later, the file isn't to blame.
                await api.aiRelease(job.key).catch(() => {});
                note = `The AI model isn't ready: ${e.message}`;
                return ERROR_RECHECK_MS;
            }
            await api.aiFail(job.key, e.message).catch(() => {});
            bump(1);
            return 200;
        }
        modelWorked = true;
        note = '';
        const r = await api.aiSave(job.key, res.tags, res.p);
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
        settingsChanged();
    }

    const mb = n => `${Math.round(n / 1e6)} MB`;

    // Switched on / off, other engine, other words: start (again) or stop.
    function settingsChanged() {
        if (!enabled()) { clearTimeout(timer); timer = 0; confirm = null; return paint(); }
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
