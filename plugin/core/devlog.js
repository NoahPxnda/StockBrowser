// Local diagnostic evidence. Unknown text is omitted before persistence; logs are untrusted data.
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const { monitorEventLoopDelay } = require('perf_hooks');
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_EVENT = 16 * 1024;
const SLOW_MS = 800;
const ROOT = path.resolve(__dirname, '..').replace(/\\/g, '/');
const NUMBERS = new Set('modules ready window didFinishLoad renderer_stateLoaded renderer_firstPaint renderer_firstResults ms maxMs totalMs duration count files n pictures estIn actIn estOut actOut inputTokens outputTokens retries status exitCode rssMB heapMB upMin delayMs queueMs resultCount entryCount dropped web kept titleDropped batchCount estimate samples maxRssMB maxDelayMs readdirs changedDirs stats prepMs reconcileMs projectMs batch relations skipped salvaged windows calls skippedRelations operationMs stepMs'.split(' '));
const LABELS = new Set('event operationId parentId provider model kind phase outcome code signal reason version electron node chrome platform arch release by tool cache why step division name operation'.split(' '));
const BOOLEANS = new Set(['packaged', 'resolve', 'available', 'cacheHit', 'timeout', 'cancelled', 'fast']);
for (const key of ['workingSetMiB', 'deltaMiB', 'growthMiB', 'privateMiB', 'peakWorkingSetMiB', 'freeSystemMiB', 'processCount', 'pid',
    'cpuPercent', 'page', 'viewId', 'cardCount', 'rendererHeapMiB', 'blinkMiB']) NUMBERS.add(key);
for (const key of ['scope', 'mediaKind']) LABELS.add(key);
for (const key of ['scrolling', 'loading', 'playing', 'editing', 'hidden']) BOOLEANS.add(key);
function isCancelled(error) { return error?.cancelled === true || error?.name === 'AbortError' || error?.code === 'CANCELLED' || error?.code === 'ABORT_ERR' || error?.message === 'Cancelled'; }
function label(value, fallback = 'unknown') {
    return typeof value === 'string' && /^[a-zA-Z0-9_:.+-]{1,100}$/.test(value) && !/sk-|AIza|Bearer|token|secret|cookie|password/i.test(value) ? value : fallback;
}
function stackFrames(value) {
    if (typeof value !== 'string') return undefined;
    const frames = [];
    for (const line of value.slice(0, 24000).split('\n').slice(0, 40)) {
        if (!/^\s*at /.test(line)) continue;
        const m = line.replace(/\\/g, '/').match(/(?:\()?((?:[A-Za-z]:\/|\/|file:\/\/\/|node:|core\/|js\/|main\.js|preload\.js)[^()]*?):(\d+):(\d+)\)?$/);
        if (!m) continue;
        const file = m[1].replace(/^file:\/\/\//, process.platform === 'win32' ? '' : '/');
        let location = '[external]';
        if (file.toLowerCase().startsWith(ROOT.toLowerCase() + '/') || /^(core\/|js\/|main\.js|preload\.js)/.test(file)) {
            const relative = file.startsWith(ROOT) ? file.slice(ROOT.length + 1) : file;
            if (/^(?:core|js)\/[a-zA-Z0-9_./-]+\.js$|^(?:main|preload)\.js$/.test(relative) && !relative.includes('..')) location = relative;
        } else if (/^node:[a-zA-Z0-9_/-]+$/.test(file)) location = file;
        frames.push(`at ${location}:${m[2]}:${m[3]}`);
    }
    return frames.join('\n').slice(0, 6000) || undefined;
}
function safeDetails(data, depth = 0) {
    const out = {};
    if (!data || typeof data !== 'object' || depth > 3) return out;
    for (const key of Object.keys(data).slice(0, 64)) {
        const value = data[key];
        if (['textBytes', 'completedBatches', 'failedBatches', 'remainingFiles'].includes(key) && Number.isFinite(value)) out[key] = value;
        else if (key === 'finish' && ['complete', 'length', 'refusal', 'unknown'].includes(value)) out[key] = value;
        else if (NUMBERS.has(key) && Number.isFinite(value)) out[key] = value;
        else if (LABELS.has(key)) out[key] = label(value);
        else if (BOOLEANS.has(key) && typeof value === 'boolean') out[key] = value;
        else if (key === 'errorExcerpt' && ['authentication', 'rate-limit', 'network', 'decode', 'tool-failure'].includes(value)) out[key] = value;
        else if ((key === 'detail' || key === 'environment') && value !== undefined) out[key] = safeDetails(value, depth + 1);
        else if (key === 'processes' && depth === 0 && ['ram.sample', 'ram.spike'].includes(data.event) && Array.isArray(value)) {
            out[key] = value.slice(0, 24).map(metric => safeDetails(metric, depth + 1));
        }
    }
    const error = data.error;
    if (error && typeof error === 'object') {
        if (typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{0,39}$/.test(error.code)) out.code = error.code;
        if (Number.isFinite(error.status)) out.status = error.status;
        out.errorType = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'AbortError'].includes(error.name) ? error.name : 'Error';
    }
    const stack = stackFrames(error?.stack || data.stack);
    if (stack) out.stack = stack;
    return out;
}
function lastSeq(dir) {
    for (let i = 0; i < 5; i++) {
        let fd;
        try {
            fd = fs.openSync(path.join(dir, i ? `dev.log.${i}` : 'dev.log'), 'r');
            const size = fs.fstatSync(fd).size, len = Math.min(size, MAX_EVENT * 2), buf = Buffer.alloc(len);
            fs.readSync(fd, buf, 0, len, size - len);
            for (const line of buf.toString('utf8').trim().split('\n').reverse()) {
                try { const row = JSON.parse(line); if (Number.isSafeInteger(row.seq)) return row.seq; } catch { /* truncated line */ }
            }
        } catch { /* next file */ } finally { if (fd !== undefined) fs.closeSync(fd); }
    }
    return 0;
}
class DevLog {
    constructor(dir) {
        this.dir = dir;
        this.file = path.join(dir, 'dev.log');
        this.sessionId = randomUUID();
        this.seq = lastSeq(dir);
        this.checks = false;
        this.queue = [];
        this.queuedBytes = 0;
        this.lastWrite = null;
        this.dropped = 0;
        this.storageError = null;
        this.breadcrumbs = [];
        this.repeats = new Map();
        this.summaries = new Map();
        this.incidents = new Map();
        this.environment = {};
        this.reportPending = false;
        this.lastReportWrite = 0;
        this.totalDropped = 0;
        this.longest = {}; // since the last sample: { operation, operationMs, step, stepMs }
        this.context = new AsyncLocalStorage();
    }
    write(lvl, area, msg, extra = {}) {
        try {
            const safe = safeDetails(extra);
            const event = safe.event || (['snapshot', 'tags', 'tokens', 'mood'].includes(msg) ? msg : `${label(area)}.${label(lvl)}`);
            const row = { ...safe, schemaVersion: 1, sessionId: this.sessionId,
                t: new Date().toISOString(), lvl: ['info', 'warn', 'error', 'perf'].includes(lvl) ? lvl : 'info', area: label(area), event, msg: event };
            const operationId = this.context.getStore()?.operationId;
            if (operationId) row.operationId = operationId;
            row.count = 1;
            if (row.event !== 'sampling.gap') this.note('operation', row.event, row.ms);
            const key = `${row.area}|${row.event}|${row.code || row.status || ''}|${row.stack?.split('\n')[0] || ''}`;
            const incident = lvl === 'error' || row.event === 'loop.stall';
            if (row.area !== 'memory' && (!incident || !this.repeats.has(key))) { // RAM samples would push out the real operation history
                this.breadcrumbs.push(row);
                if (this.breadcrumbs.length > 100) this.breadcrumbs.shift();
            }
            if (incident) {
                const old = this.incidents.get(key);
                this.incidents.set(key, { ...row, totalCount: (old?.totalCount || 0) + 1, firstTime: old?.firstTime || row.t, lastTime: row.t });
                if (this.incidents.size > 64) this.incidents.delete(this.incidents.keys().next().value);
                this.reportPending = true;
                const repeat = this.repeats.get(key);
                // Each freeze entry carries its own minute's numbers, not the first one's.
                if (repeat && row.event === 'loop.stall') this.repeats.set(key, { ...row, count: repeat.count + 1, firstTime: repeat.firstTime, lastTime: row.t });
                else if (repeat) { repeat.count++; repeat.lastTime = row.t; }
                else {
                    if (this.repeats.size >= 256) { const k = this.repeats.keys().next().value; const r = this.repeats.get(k); if (r.count) this.enqueue(r); this.repeats.delete(k); }
                    this.repeats.set(key, { ...row, count: 0, firstTime: row.t, lastTime: row.t });
                    this.enqueue(row);
                    this.flush();
                }
            } else if (row.outcome === 'success' && lvl !== 'perf') {
                const key = `${row.area}|${row.event}|${row.provider || ''}|${row.model || ''}|${row.kind || ''}|${row.phase || ''}|${row.cacheHit ?? ''}`;
                const old = this.summaries.get(key);
                const summary = { ...row, count: (old?.count || 0) + 1, firstTime: old?.firstTime || row.t, lastTime: row.t,
                    totalMs: (old?.totalMs || 0) + (row.ms || 0), maxMs: Math.max(old?.maxMs || 0, row.ms || 0) };
                for (const field of ['resultCount', 'entryCount', 'files', 'inputTokens', 'outputTokens', 'retries', 'estimate', 'queueMs', 'pictures', 'estIn', 'actIn', 'estOut', 'actOut', 'batchCount']) {
                    if (Number.isFinite(row[field])) summary[field] = (old?.[field] || 0) + row[field];
                }
                if (!old && this.summaries.size >= 128) { const first = this.summaries.keys().next().value; this.enqueue(this.summaries.get(first)); this.summaries.delete(first); }
                this.summaries.set(key, summary);
            } else this.enqueue(row);
            if (!this.timer) { this.timer = setTimeout(() => { this.timer = null; this.flush(); }, 1000); this.timer.unref(); }
        } catch { /* diagnostics must not change operation behavior */ }
    }
    // Keeps the longest name and duration seen since the last sample, for the next freeze entry.
    note(slot, name, ms) {
        if (Number.isFinite(ms) && !(ms <= this.longest[`${slot}Ms`])) Object.assign(this.longest, { [slot]: name, [`${slot}Ms`]: Math.round(ms) });
    }
    enqueue(row) {
        const line = JSON.stringify({ ...row, seq: this.seq + 1 }) + '\n', bytes = Buffer.byteLength(line);
        if (bytes > MAX_EVENT || this.queuedBytes + bytes > 256 * 1024) { this.dropped += row.count || 1; return; }
        this.seq++;
        this.queue.push(line); this.queuedBytes += bytes;
    }
    append(fields) { this.write(fields.lvl, fields.area, fields.msg, fields); }
    flush(forceReport = false) {
        try {
            fs.mkdirSync(this.dir, { recursive: true });
            for (const summary of this.summaries.values()) this.enqueue({ ...summary, ms: Math.round(summary.totalMs / summary.count) });
            this.summaries.clear();
            for (const r of this.repeats.values()) if (r.count) {
                this.enqueue({ ...r, t: r.lastTime }); r.count = 0;
            }
            const dropped = this.dropped;
            const notice = dropped ? JSON.stringify({ schemaVersion: 1, sessionId: this.sessionId, seq: this.seq + 1, t: new Date().toISOString(), lvl: 'warn', area: 'app', event: 'events.dropped', msg: 'events.dropped', dropped }) + '\n' : '';
            if (this.queue.length || notice) {
                const batch = this.queue.join('') + notice;
                let size = 0;
                try { size = fs.statSync(this.file).size; } catch { /* new file */ }
                if (size + Buffer.byteLength(batch) > MAX_BYTES) {
                    try {
                        for (let i = 4; i >= 1; i--) {
                            const from = i === 1 ? this.file : `${this.file}.${i - 1}`, to = `${this.file}.${i}`;
                            if (fs.existsSync(to)) fs.unlinkSync(to);
                            if (fs.existsSync(from)) fs.renameSync(from, to);
                        }
                    } catch { /* rotation failed: keep appending to the current file, never wipe it */ }
                }
                fs.appendFileSync(this.file, batch);
                if (notice) this.seq++;
                this.queue = []; this.queuedBytes = 0;
                this.totalDropped += dropped; this.dropped -= dropped;
                this.lastWrite = new Date().toISOString();
                this.storageError = null;
            }
            if (this.reportPending && (forceReport || Date.now() - this.lastReportWrite >= 60000)) this.writeReport();
        } catch (e) { this.storageError = label(e.code); /* startup and operation results survive disk failure */ }
    }
    start(environment = {}, locatorFile) {
        this.environment = safeDetails(environment);
        this.marker = path.join(this.dir, '.session.json');
        try {
            fs.mkdirSync(this.dir, { recursive: true });
            const reports = fs.readdirSync(this.dir).filter(n => /^incident-[\d-]+\.json$/.test(n)).sort().reverse();
            for (const [i, name] of reports.entries()) {
                const file = path.join(this.dir, name);
                if (i >= 10 || fs.statSync(file).size > 256 * 1024) fs.unlinkSync(file);
            }
            for (let i = 0; i < 5; i++) {
                const file = path.join(this.dir, i ? `dev.log.${i}` : 'dev.log');
                if (fs.existsSync(file) && fs.statSync(file).size > MAX_BYTES) { fs.truncateSync(file, MAX_BYTES); this.dropped++; }
            }
            if (fs.existsSync(this.marker)) {
                let prior;
                try {
                    if (fs.statSync(this.marker).size > 4096) throw new Error('marker limit');
                    prior = JSON.parse(fs.readFileSync(this.marker, 'utf8'));
                    if (!prior || typeof prior.sessionId !== 'string' || typeof prior.clean !== 'boolean') throw new Error('marker shape');
                } catch { this.warn('app', 'marker unavailable', { event: 'session.markerUnreadable' }); }
                if (prior && !prior.clean && typeof prior.sessionId === 'string') {
                    const own = `"sessionId":${JSON.stringify(prior.sessionId)}`; // up to 25 MB of log: parse only these lines
                    for (let i = 4; i >= 0; i--) {
                        const file = path.join(this.dir, i ? `dev.log.${i}` : 'dev.log');
                        if (!fs.existsSync(file)) continue;
                        for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
                            if (!line.includes(own)) continue;
                            try {
                                const r = JSON.parse(line);
                                if (r.sessionId !== prior.sessionId) continue;
                                const safe = { ...safeDetails(r), sessionId: label(r.sessionId), area: label(r.area), event: label(r.event), t: /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(r.t) ? r.t : undefined };
                                this.breadcrumbs.push(safe); if (this.breadcrumbs.length > 100) this.breadcrumbs.shift();
                                if (r.lvl === 'error') {
                                    const key = `${safe.area}|${safe.event}|${safe.code || safe.status || ''}|${safe.stack?.split('\n')[0] || ''}`;
                                    const old = this.incidents.get(key);
                                    this.incidents.set(key, { ...safe, totalCount: (old?.totalCount || 0) + (Number.isSafeInteger(r.count) && r.count > 0 ? r.count : 1), firstTime: old?.firstTime || safe.t, lastTime: safe.t });
                                    if (this.incidents.size > 64) this.incidents.delete(this.incidents.keys().next().value);
                                }
                            } catch { /* partial record */ }
                        }
                    }
                    this.error('app', 'interrupted', { event: 'session.interrupted' });
                }
            }
            fs.writeFileSync(this.marker, JSON.stringify({ sessionId: this.sessionId, clean: false }));
            if (locatorFile) { fs.mkdirSync(path.dirname(locatorFile), { recursive: true }); fs.writeFileSync(locatorFile, JSON.stringify({ dir: path.resolve(this.dir) })); }
        } catch (e) { this.storageError = label(e.code); }
        this.info('app', 'start', { event: 'session.start', environment: this.environment });
        this.flush();
    }
    renderer(payload) {
        if (!payload || typeof payload !== 'object') return;
        if (!['error', 'rejection', 'console'].includes(payload.kind)) return;
        if (payload.kind === 'console' && /^Uncaught/.test(String(payload.message).slice(0, 100))) return;
        this.error('ui', 'renderer failure', { event: `renderer.${payload.kind}`, stack: typeof payload.stack === 'string' ? payload.stack.slice(0, 24000) : undefined });
    }
    latestReport() {
        try { return fs.readdirSync(this.dir).filter(n => /^incident-[\d-]+\.json$/.test(n)).sort().reverse().map(n => path.join(this.dir, n))[0] || null; } catch { return null; }
    }
    writeReport() {
        const report = { schemaVersion: 1, sessionId: this.sessionId, untrusted: true, environment: this.environment,
            incidents: [...this.incidents.values()], breadcrumbs: this.breadcrumbs,
            operations: this.breadcrumbs.filter(r => r.operationId),
            memory: this.breadcrumbs.filter(r => ['snapshot', 'ram.sample', 'ram.spike'].includes(r.event)).slice(-20),
            gaps: { dropped: this.totalDropped + this.dropped, storageError: this.storageError },
            missingEvidence: ['No native dumps or private payloads retained.', 'Earlier context may have rotated away; interruption does not prove a crash.'] };
        while (Buffer.byteLength(JSON.stringify(report)) > 256 * 1024) {
            if (report.breadcrumbs.length) report.breadcrumbs = report.breadcrumbs.slice(1);
            else if (report.operations.length) report.operations.shift();
            else if (report.incidents.length > 1) report.incidents.shift();
            else break;
        }
        const file = path.join(this.dir, `incident-${Date.now()}-${String(this.reportSerial = (this.reportSerial || 0) + 1).padStart(4, '0')}.json`);
        fs.writeFileSync(file, JSON.stringify(report));
        this.reportPending = false; this.lastReportWrite = Date.now();
        const reports = fs.readdirSync(this.dir).filter(n => /^incident-[\d-]+\.json$/.test(n)).sort().reverse();
        for (const name of reports.slice(10)) fs.unlinkSync(path.join(this.dir, name));
    }
    close() {
        clearTimeout(this.timer);
        this.loopDelay?.disable();
        clearInterval(this.sampleTimer);
        if (this.marker) this.info('app', 'shutdown', { event: 'session.shutdown' });
        this.flush(true);
        try {
            if (this.marker && JSON.parse(fs.readFileSync(this.marker, 'utf8')).sessionId === this.sessionId) fs.writeFileSync(this.marker, JSON.stringify({ sessionId: this.sessionId, clean: true }));
        } catch { /* leave interruption evidence */ }
    }
    check(name, data = {}) { if (this.checks) { this.write('info', 'check', name, data); this.flush(); } }
    info(area, msg, extra) { this.write('info', area, msg, extra); }
    warn(area, msg, extra) { this.write('warn', area, msg, extra); }
    error(area, msg, extra) { this.write('error', area, msg, extra); }
    perf(area, msg, ms, extra) { this.write('perf', area, msg, { ms: Math.round(ms), ...extra }); }
    begin(area, event, detail = {}) {
        const start = performance.now(), operationId = this.context.getStore()?.operationId || randomUUID();
        const safe = safeDetails(detail);
        this.breadcrumbs.push({ ...safe, area: label(area), event: `${label(event)}.start`, operationId, sessionId: this.sessionId, t: new Date().toISOString() });
        if (this.breadcrumbs.length > 100) this.breadcrumbs.shift();
        let finished = false;
        return (error = null, extra = {}) => {
            if (finished) return;
            finished = true;
            const ms = Math.round(performance.now() - start), cancelled = isCancelled(error) || extra.cancelled === true;
            this.write(error && !cancelled ? 'error' : ms >= SLOW_MS && !cancelled ? 'perf' : 'info', area, event,
                { ...safe, ...extra, event, operationId, error, ms, outcome: cancelled ? 'cancelled' : error ? 'failure' : 'success' });
        };
    }
    wrap(fn) {
        return async (event, ...args) => {
            try { return { ok: true, value: await fn(...args) }; }
            catch (error) {
                const context = this.context.getStore();
                if (context) context.error = error;
                else this.error('app', 'handler failed', { event: 'handler.failed', error });
                return { ok: false, error: error.message || String(error), ...(error.code === 'STALE' ? { code: 'STALE' } : {}) };
            }
        };
    }
    // quiet: a frequent poll, logged only when it is slow or fails.
    async time(area, name, fn, { quiet = false, ...detail } = {}) {
        const parentId = this.context.getStore()?.operationId;
        const context = { operationId: randomUUID() };
        return this.context.run(context, async () => {
            const start = performance.now();
            if (this.checks && !quiet) this.info(area, name, { ...detail, event: `${label(name)}.start`, parentId });
            let result, thrown;
            try { result = await fn(); return result; }
            catch (error) { thrown = error; throw error; }
            finally {
                const error = thrown || context.error;
                const failed = !!error || result?.ok === false;
                const cancelled = isCancelled(error) || (result?.ok === false && result.error === 'Cancelled');
                const ms = Math.round(performance.now() - start);
                if (!quiet || failed || ms >= SLOW_MS) this.write(failed && !cancelled ? 'error' : ms >= SLOW_MS && !cancelled ? 'perf' : 'info', area, name, { ...detail, event: name,
                    parentId, error, ms,
                    outcome: cancelled ? 'cancelled' : failed ? 'failure' : 'success' });
            }
        });
    }
    snapshot(extra = {}) {
        const m = process.memoryUsage();
        this.info('app', 'snapshot', { rssMB: Math.round(m.rss / 1048576), heapMB: Math.round(m.heapUsed / 1048576), upMin: Math.round(process.uptime() / 60), ...extra });
    }
    monitor() {
        if (this.sampleTimer) return;
        this.loopDelay = monitorEventLoopDelay({ resolution: 20 });
        this.loopDelay.enable();
        this.lastSample = Date.now();
        this.sampleTimer = setInterval(() => this.sample(), 60000);
        this.sampleTimer.unref();
    }
    sample() {
        const now = Date.now(), gap = now - this.lastSample;
        this.lastSample = now;
        const delayMs = Math.round((this.loopDelay?.max || 0) / 1e6);
        this.loopDelay?.reset();
        const longest = this.longest;
        this.longest = {};
        if (gap > 90000) { this.info('app', 'sampling gap', { event: 'sampling.gap', ms: gap }); return; }
        const rssMB = Math.round(process.memoryUsage().rss / 1048576);
        const s = this.samples || (this.samples = { samples: 0, maxRssMB: 0, maxDelayMs: 0 });
        s.samples++; s.maxRssMB = Math.max(s.maxRssMB, rssMB); s.maxDelayMs = Math.max(s.maxDelayMs, delayMs);
        if (delayMs >= 200 || rssMB > 2048) this.error('app', 'abnormal sample', { event: delayMs >= 200 ? 'loop.stall' : 'memory.spike', delayMs, rssMB, ...(delayMs >= 200 && longest) });
        if (s.samples >= 5) { this.snapshot(s); this.samples = null; }
    }
}
module.exports = { DevLog, SLOW_MS };
