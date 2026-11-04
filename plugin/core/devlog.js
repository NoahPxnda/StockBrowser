// Developer log: one JSON line per event in <userData>/logs/dev.log, for finding bugs, errors and slow spots.
// Always on and cheap (appended, rotated at 2 MB, the last two files kept). Never holds keys, passwords or
// file contents: only what happened (area, message, how long), so it is safe to send along with a bug report.
//
//   { t: ISO time, lvl: 'info' | 'warn' | 'error' | 'perf', area: 'ipc' | 'ai' | 'ui' | 'app' | ..., msg, ms?, ...extra }
const fs = require('fs');
const path = require('path');

const MAX_BYTES = 2 * 1024 * 1024;
const SLOW_MS = 800;

// Anything that looks like a key or a token is blanked before it is written.
function scrub(text) {
    return String(text == null ? '' : text)
        .replace(/(sk-[\w-]{8,}|AIza[\w-]{20,}|Bearer\s+[\w.-]{12,})/g, '[hidden]')
        .replace(/([?&](?:key|api_key|apikey|token|access_token|client_secret)=)[^&\s"']+/gi, '$1[hidden]')
        .slice(0, 800);
}

// Highest line number already written (last line of dev.log, else of dev.log.1), so numbers continue after a restart.
function lastSeq(dir) {
    for (const name of ['dev.log', 'dev.log.1']) {
        try {
            const f = path.join(dir, name);
            const size = fs.statSync(f).size;
            const fd = fs.openSync(f, 'r');
            const len = Math.min(size, 4096);
            const buf = Buffer.alloc(len);
            fs.readSync(fd, buf, 0, len, size - len);
            fs.closeSync(fd);
            const last = buf.toString('utf8').trim().split('\n').pop();
            const n = JSON.parse(last).seq;
            if (Number.isFinite(n)) return n;
        } catch { /* next file */ }
    }
    return 0;
}

class DevLog {
    constructor(dir) {
        this.dir = dir;
        this.file = path.join(dir, 'dev.log');
        this.size = -1;
        this.counts = new Map(); // area|msg -> times seen this run (repeats are thinned out)
        this.seq = lastSeq(dir); // every line gets the next number: tools/newlogs.js reads only lines after its cursor
        this.checks = false;     // check() events (numbers for tuning) are written only when this is on (dev build)
    }

    write(lvl, area, msg, extra = {}) {
        try {
            const key = `${lvl}|${area}|${msg}`;
            const n = (this.counts.get(key) || 0) + 1;
            this.counts.set(key, n);
            if (n > 20 && n % 100 !== 0) return; // the same thing over and over: every 100th is enough
            this.append({ lvl, area, msg: scrub(msg), ...(n > 20 ? { seen: n } : {}), ...extra });
        } catch { /* logging never breaks the app */ }
    }

    append(fields) {
        try {
            const line = JSON.stringify({ seq: ++this.seq, t: new Date().toISOString(), ...fields }) + '\n';
            fs.mkdirSync(this.dir, { recursive: true });
            if (this.size < 0) { try { this.size = fs.statSync(this.file).size; } catch { this.size = 0; } }
            if (this.size + line.length > MAX_BYTES) {
                try { fs.renameSync(this.file, `${this.file}.1`); } catch { /* keep appending */ }
                this.size = 0;
            }
            fs.appendFileSync(this.file, line);
            this.size += line.length;
        } catch { /* logging never breaks the app */ }
    }

    // Numbers for tuning (tag counts, token estimate vs real, mood checks). Dev build only, never thinned out.
    check(name, data = {}) { if (this.checks) this.append({ lvl: 'info', area: 'check', msg: name, ...data }); }

    info(area, msg, extra) { this.write('info', area, msg, extra); }
    warn(area, msg, extra) { this.write('warn', area, msg, extra); }
    error(area, msg, extra) { this.write('error', area, msg, extra); }
    perf(area, msg, ms, extra) { this.write('perf', area, msg, { ms: Math.round(ms), ...extra }); }

    // Times a handler: errors and slow calls are logged, the result is passed on unchanged.
    async time(area, name, fn) {
        const t0 = Date.now();
        try {
            const r = await fn();
            const ms = Date.now() - t0;
            if (ms >= SLOW_MS) this.perf(area, `${name} was slow`, ms);
            return r;
        } catch (e) {
            this.error(area, `${name} failed: ${e && e.message || e}`, { ms: Date.now() - t0 });
            throw e;
        }
    }

    // Memory and uptime now (called every few minutes: a slow leak shows as a climbing line).
    snapshot(extra = {}) {
        const m = process.memoryUsage();
        this.write('info', 'app', 'snapshot', { rssMB: Math.round(m.rss / 1048576), heapMB: Math.round(m.heapUsed / 1048576), upMin: Math.round(process.uptime() / 60), ...extra });
    }
}

module.exports = { DevLog, scrub, lastSeq, SLOW_MS };
