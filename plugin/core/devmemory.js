const os = require('node:os');

const SAMPLE_MS = 2000;
const IDLE_WRITE_MS = 10000;
const SPIKE_MIB = 32;
const toMiB = kib => Number.isFinite(kib) ? Math.round(kib / 1024) : undefined;
const scopes = ['online', 'disk', 'folders', 'library', 'collections'];
const mediaKinds = ['video', 'image', 'illustration', 'texture', 'gif', 'audio', 'music'];
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined;

class MemoryMonitor {
    constructor(getMetrics, log) {
        this.getMetrics = getMetrics;
        this.log = log;
    }

    updateView(view, now = performance.now()) {
        if (!scopes.includes(view.scope)) return;
        this.viewAt = now;
        this.view = {
            scope: view.scope, provider: view.provider, mediaKind: mediaKinds.includes(view.mediaKind) ? view.mediaKind : undefined,
            page: count(view.page), viewId: count(view.viewId), resultCount: count(view.resultCount), cardCount: count(view.cardCount),
            scrolling: view.scrolling === true, loading: view.loading === true, playing: view.playing === true,
            editing: view.editing === true, hidden: view.hidden === true,
            rendererHeapMiB: count(view.rendererHeapMiB), blinkMiB: count(view.blinkMiB),
        };
    }

    start() {
        this.sample();
        this.timer = setInterval(() => this.sample(), SAMPLE_MS);
        this.timer.unref();
    }

    stop() {
        clearInterval(this.timer);
    }

    sample(now = performance.now()) {
        let metrics;
        try {
            metrics = this.getMetrics();
        } catch (error) {
            if (!this.metricsFailed) this.log.warn('memory', 'RAM sample unavailable', { event: 'ram.unavailable', error });
            this.metricsFailed = true;
            return;
        }
        this.metricsFailed = false;
        let workingSetKiB = 0;
        const last = this.last;
        const processes = metrics.map(({ pid, type, memory, cpu }) => {
            workingSetKiB += memory?.workingSetSize || 0;
            const workingSetMiB = toMiB(memory?.workingSetSize), peakWorkingSetMiB = toMiB(memory?.peakWorkingSetSize);
            const prev = last?.byPid.get(pid);
            // A process with no earlier sample has no growth yet: its whole working set is not a spike.
            const residentGrowth = prev ? (workingSetMiB ?? 0) - (prev.workingSetMiB ?? 0) : 0;
            const peakGrowth = prev?.peakWorkingSetMiB === undefined ? 0 : (peakWorkingSetMiB ?? 0) - prev.peakWorkingSetMiB;
            const growthMiB = last ? Math.max(0, residentGrowth, peakGrowth) : undefined;
            return { pid, kind: type, workingSetMiB, privateMiB: toMiB(memory?.privateBytes),
                peakWorkingSetMiB, growthMiB, cpuPercent: cpu?.percentCPUUsage };
        });
        const workingSetMiB = toMiB(workingSetKiB);
        const view = now - this.viewAt <= 2 * SAMPLE_MS ? this.view : undefined;
        const viewKey = view && [view.scope, view.provider, view.mediaKind, view.viewId, view.page, view.editing, view.playing, view.hidden, view.scrolling].join('/');
        const deltaMiB = last ? workingSetMiB - last.workingSetMiB : 0;
        const spike = deltaMiB >= SPIKE_MIB || processes.some(p => p.growthMiB >= SPIKE_MIB);
        if (last && !spike && !view?.scrolling && viewKey === last.viewKey && now - last.now < IDLE_WRITE_MS) return;
        this.last = { now, workingSetMiB, viewKey, byPid: new Map(processes.map(p => [p.pid, p])) };
        this.log.info('memory', 'RAM sample', { event: spike ? 'ram.spike' : 'ram.sample', workingSetMiB, deltaMiB,
            freeSystemMiB: Math.round(os.freemem() / 1048576), processCount: processes.length, processes, detail: view });
    }
}

// Also runs in release builds (the full MemoryMonitor is dev only): once all processes together hold over
// limitMiB of private memory, onOver() asks the panel to drop its caches. Fires again only after the total
// has dropped below the limit or `cooldownMs` has passed.
const OVER_LIMIT_MIB = 1536;
function ramGuard(getMetrics, onOver, { limitMiB = OVER_LIMIT_MIB, cooldownMs = 5 * 60 * 1000 } = {}) {
    let firedAt = -Infinity, over = false;
    return (now = Date.now()) => {
        let kib = 0;
        try { for (const m of getMetrics()) kib += m.memory?.privateBytes || 0; } catch { return; }
        const mib = Math.round(kib / 1024);
        if (mib <= limitMiB) { over = false; return; }
        if (over && now - firedAt < cooldownMs) return;
        over = true; firedAt = now;
        onOver(mib);
    };
}

module.exports = { MemoryMonitor, ramGuard };
