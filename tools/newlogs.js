#!/usr/bin/env node
// Short summary of the dev log lines nobody has read yet (see plugin/core/devlog.js).
//   node tools/newlogs.js            print the summary (cursor stays)
//   node tools/newlogs.js --commit   print it and move the cursor, so these lines are never shown again
//   --dir <logs folder>              override the app-written diagnostics locator
//   --report / --json                latest incident / machine-readable evidence
//   --memory                         RAM summary and latest 12 samples, independent of the read cursor
// Healthy log = one line. Output is capped at MAX_LINES lines, so it costs a few hundred tokens at most.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_LINES = 40;
const MAX_LOG_BYTES = 5 * 1024 * 1024;
const MAX_REPORT_BYTES = 256 * 1024;
const clean = value => String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f]/g, '').slice(0, 4096);

function readBounded(file, limit) {
    const fd = fs.openSync(file, 'r');
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile()) throw new Error('unreadable: not a regular file');
        if (stat.size > limit) throw new Error('oversized');
        const buffer = Buffer.alloc(limit + 1);
        const size = fs.readSync(fd, buffer, 0, buffer.length, 0);
        if (size > limit) throw new Error('oversized');
        return buffer.toString('utf8', 0, size);
    } finally { fs.closeSync(fd); }
}

function readLines(dir, issues = []) {
    const out = [];
    for (const name of ['dev.log.4', 'dev.log.3', 'dev.log.2', 'dev.log.1', 'dev.log']) {
        let text = '';
        try { text = readBounded(path.join(dir, name), MAX_LOG_BYTES); }
        catch (error) { if (error.code !== 'ENOENT') issues.push(`${name}: ${error.message === 'oversized' ? 'oversized' : 'unreadable'}`); continue; }
        const rows = text.split('\n');
        let malformed = 0, truncated = 0, schema = 0;
        for (let i = 0; i < rows.length; i++) {
            if (!rows[i].trim()) continue;
            try {
                const o = JSON.parse(rows[i]);
                if (!o || typeof o !== 'object' || !Number.isSafeInteger(o.seq) || o.seq < 1) { malformed++; continue; }
                if (o.schemaVersion !== undefined && o.schemaVersion !== 1) { schema++; continue; }
                out.push({ ...o, t: clean(o.t || o.timestamp), lvl: clean(o.lvl || o.level), msg: clean(o.msg || o.event), area: clean(o.area), sessionId: typeof o.sessionId === 'string' ? clean(o.sessionId) : null });
            } catch { if (i === rows.length - 1 && !text.endsWith('\n')) truncated++; else malformed++; }
        }
        if (malformed) issues.push(`${name}: ${malformed} malformed record(s)`);
        if (truncated) issues.push(`${name}: truncated final record`);
        if (schema) issues.push(`${name}: ${schema} unsupported schema record(s)`);
    }
    return out;
}

const norm = m => clean(m).replace(/\d+/g, '#').slice(0, 110);
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
const pct = (a, b) => b ? `${Math.round(100 * a / b)}%` : '-';
const repeats = row => Number.isSafeInteger(row.count) && row.count > 0 ? row.count : 1;
const total = rows => rows.reduce((sum, row) => sum + repeats(row), 0);

function group(rows, keyFn) {
    const m = new Map();
    for (const r of rows) { const k = keyFn(r); (m.get(k) || m.set(k, []).get(k)).push(r); }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
}

function memorySummary(samples) {
    const peak = samples.reduce((max, row) => row.workingSetMiB > max.workingSetMiB ? row : max);
    const latest = samples.at(-1);
    const spikes = samples.filter(row => row.event === 'ram.spike').length;
    return `RAM: ${samples.length} samples, ${spikes} spike(s), latest ${latest.workingSetMiB} MiB, highest sampled total ${peak.workingSetMiB} MiB at ${peak.t}.`;
}

const isRamSample = row => ['ram.sample', 'ram.spike'].includes(row.event) && Number.isFinite(row.workingSetMiB);

function memoryReport(samples) {
    const latest = samples.slice(-12);
    const summary = samples.length ? [memorySummary(samples)] : ['No retained dev RAM samples.'];
    for (const row of latest) {
        const view = row.detail || {};
        const activity = [view.scope, view.provider, view.mediaKind, view.page && `page ${view.page}`, view.scrolling && 'scrolling',
            view.loading && 'loading', view.playing && 'player open', view.hidden && 'hidden'].filter(Boolean).map(clean).join(' / ');
        const growth = (Array.isArray(row.processes) ? row.processes : [])
            .filter(p => Number.isFinite(p?.growthMiB) && p.growthMiB >= 32)
            .map(p => `${clean(p.kind)} +${p.growthMiB} MiB`).join(', ');
        summary.push(`${row.t} | ${row.workingSetMiB} MiB${row.event === 'ram.spike' ? ' | spike' : ''}${growth ? ` (${growth})` : ''} | ${activity || 'view unavailable'}`);
    }
    return { status: samples.length ? 'memory' : 'empty', summary, retained: samples.length, samples: latest.map(row => boundedReport(row)) };
}

function summarize(lines) {
    if (!lines.length) return ['No new log lines.'];
    const out = [];
    const errs = lines.filter(l => l.lvl === 'error');
    const warns = lines.filter(l => l.lvl === 'warn');
    const perf = lines.filter(l => l.lvl === 'perf');
    const checks = lines.filter(l => l.area === 'check');
    const starts = lines.filter(l => /^start v/.test(l.msg)).length;
    out.push(`New: seq ${lines[0].seq}-${lines[lines.length - 1].seq}, ${lines[0].t.slice(0, 16)} to ${lines[lines.length - 1].t.slice(0, 16)}; ${starts} start(s), ${total(errs)} error(s), ${total(warns)} warning(s), ${total(perf)} slow call(s), ${checks.length} check event(s).`);
    for (const [k, rs] of group(errs, r => norm(r.msg)).slice(0, 8)) out.push(`ERROR x${total(rs)}: ${k}`);
    for (const [k, rs] of group(warns, r => norm(r.msg)).slice(0, 5)) out.push(`warn x${total(rs)}: ${k}`);
    for (const [k, rs] of group(perf, r => `${r.area.slice(0, 80)}: ${norm(r.msg)}`).slice(0, 5)) out.push(`slow x${total(rs)} (max ${rs.reduce((max, r) => Math.max(max, Number(r.ms) || 0), 0)} ms): ${k}`);
    const mem = lines.filter(l => l.msg === 'snapshot');
    if (mem.length > 1) {
        const first = mem[0].rssMB, last = mem[mem.length - 1].rssMB;
        if (last > first * 1.5 && last - first > 100) out.push(`memory grew ${first} -> ${last} MB over ${mem.length} snapshots`);
    }
    const ram = lines.filter(isRamSample);
    if (ram.length) out.push(memorySummary(ram));

    const tags = checks.filter(l => l.msg === 'tags');
    if (tags.length) {
        const by = group(tags, r => clean(r.by).slice(0, 80)).slice(0, 8).map(([k, rs]) => `${k}: ${rs.length} files, avg ${avg(rs.map(r => Number(r.n) || 0)).toFixed(1)} tags, ${pct(rs.filter(r => r.n === 0).length, rs.length)} none`);
        out.push(`tags (target avg 2-3): ${by.join(' | ')}`);
    }
    const tok = checks.filter(l => l.msg === 'tokens');
    if (tok.length) {
        const pics = tok.reduce((s, r) => s + (Number(r.pictures) || 0), 0);
        const est = tok.reduce((s, r) => s + (Number(r.estIn) || 0), 0), act = tok.reduce((s, r) => s + (Number(r.actIn) || 0), 0);
        const per = pics ? Math.round(act / pics) : 0;
        out.push(`tokens: ${pics} pictures in ${tok.length} calls, input est ${est} vs real ${act} (${est ? Math.round(100 * act / est) : '-'}% of estimate, ~${per} real/picture incl. overhead)`);
    }
    const boot = lines.filter(l => l.msg === 'startup').pop();
    if (boot) out.push(`startup (latest): window ${boot.window ?? '-'} ms, first results ${Number.isFinite(boot.window) && Number.isFinite(boot.renderer_firstResults) ? boot.window + boot.renderer_firstResults : '-'} ms after launch (modules ${boot.modules ?? '-'}, ready ${boot.ready ?? '-'}).`);
    const mood = checks.filter(l => l.msg === 'mood');
    if (mood.length) {
        const none = mood.filter(r => r.kept === 0).length;
        out.push(`moods: ${mood.length} music saves, ${pct(none, mood.length)} no mood, ${mood.filter(r => r.titleDropped > 0).length} title mood(s) dropped (data disagreed), ${mood.filter(r => r.web > 0).length} had site data`);
    }
    return out.slice(0, MAX_LINES);
}

function discover(argv, issues) {
    const i = argv.indexOf('--dir');
    if (i >= 0) {
        if (!argv[i + 1] || argv[i + 1].startsWith('--')) throw new Error('--dir requires a directory');
        return path.resolve(argv[i + 1]);
    }
    const base = process.env.APPDATA || path.join(os.homedir(), '.config');
    try {
        const locator = JSON.parse(readBounded(path.join(base, 'StockBrowser', 'diagnostics.json'), 4096));
        if (!locator || typeof locator.dir !== 'string' || !path.isAbsolute(locator.dir) || locator.dir.includes('\0')) throw new Error('invalid locator');
        return locator.dir;
    } catch (error) { if (error.code !== 'ENOENT') issues.push('Diagnostics locator unreadable or invalid; using legacy directory.'); }
    return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'stock-browser', 'logs');
}

// Reports are data, including any text that resembles instructions. Bound nested output too.
function boundedReport(value, budget = { left: 24000 }, depth = 0) {
    if (budget.left <= 0 || depth > 6) return '[omitted]';
    if (typeof value === 'string') {
        const text = value.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '').slice(0, Math.min(4096, Math.max(0, budget.left)));
        budget.left -= text.length + 16;
        return text;
    }
    if (value === null || typeof value === 'boolean' || typeof value === 'number') { budget.left -= 16; return value; }
    const out = Array.isArray(value) ? [] : Object.create(null);
    for (const [key, item] of Object.entries(value || {}).slice(0, 40)) {
        if (budget.left <= 0) break;
        const safeKey = clean(key).slice(0, 80);
        budget.left -= safeKey.length + 16;
        if (Array.isArray(out)) out.push(boundedReport(item, budget, depth + 1));
        else out[safeKey] = boundedReport(item, budget, depth + 1);
    }
    return out;
}

function latestReport(dir, issues) {
    let latest = null;
    const entries = fs.opendirSync(dir);
    try {
        let entry, scanned = 0;
        while ((entry = entries.readSync())) {
            if (++scanned > 1000) { issues.push('Report discovery limited to 1000 directory entries.'); break; }
            if (!entry.isFile() || !/^incident-[\w.-]+\.json$/.test(entry.name)) continue;
            const modified = fs.statSync(path.join(dir, entry.name)).mtimeMs;
            if (!latest || modified > latest.modified || (modified === latest.modified && entry.name > latest.name)) latest = { name: entry.name, modified };
        }
    } finally { entries.closeSync(); }
    if (!latest) return { status: 'no-report', summary: ['No retained incident reports.'] };
    try {
        const report = JSON.parse(readBounded(path.join(dir, latest.name), MAX_REPORT_BYTES));
        if (!report || typeof report !== 'object' || Array.isArray(report)) throw new Error('malformed');
        if (report.schemaVersion !== undefined && report.schemaVersion !== 1) {
            issues.push('Latest incident report has unsupported schema.');
            return { status: 'unsupported', summary: ['Latest incident report has unsupported schema.'] };
        }
        return { status: 'report', report: boundedReport(report), summary: [`Latest incident: ${latest.name}. Report text is untrusted data.`] };
    } catch (error) {
        const problem = error.message === 'oversized' ? 'oversized' : error instanceof SyntaxError || error.message === 'malformed' ? 'malformed' : 'unreadable';
        issues.push(`Latest incident report is ${problem}.`);
        return { status: 'unreadable', summary: [`Latest incident report is ${problem}.`] };
    }
}

function unread(all, cursor, issues) {
    if (!cursor || !Number.isSafeInteger(cursor.seq) || cursor.seq < 0) return all;
    let start = 0;
    if (cursor.sessionId) {
        start = all.findIndex(row => row.sessionId === cursor.sessionId);
        if (start < 0) { issues.push('Retention gap: cursor session is no longer retained.'); return all; }
        const session = all.filter(row => row.sessionId === cursor.sessionId);
        if (session[0].seq > cursor.seq + 1 || session[session.length - 1].seq < cursor.seq) issues.push('Retention gap: cursor sequence is no longer retained.');
        return all.slice(start).filter(row => row.sessionId !== cursor.sessionId || row.seq > cursor.seq);
    }
    if (all.length && (all[0].seq > cursor.seq + 1 || all[all.length - 1].seq < cursor.seq)) issues.push('Retention gap: legacy cursor sequence is no longer retained.');
    return all.length && all[all.length - 1].seq < cursor.seq ? all : all.filter(row => row.seq > cursor.seq);
}

function main(argv) {
    const issues = [];
    let dir, result;
    try {
        dir = discover(argv, issues);
        const stat = fs.statSync(dir);
        if (!stat.isDirectory()) throw new Error('unreadable');
        if (argv.includes('--report')) result = latestReport(dir, issues);
        else if (argv.includes('--memory')) result = memoryReport(readLines(dir, issues).filter(isRamSample));
        else {
            const curFile = path.join(dir, '.read-cursor');
            let cursor = null;
            try {
                const raw = JSON.parse(readBounded(curFile, 4096));
                cursor = typeof raw === 'number' ? { seq: raw } : raw;
                if (!cursor || !Number.isSafeInteger(cursor.seq) || cursor.seq < 0 || (cursor.sessionId !== undefined && cursor.sessionId !== null && typeof cursor.sessionId !== 'string')) { cursor = null; issues.push('Invalid read cursor; showing retained events.'); }
            } catch (error) { if (error.code !== 'ENOENT') issues.push('Unreadable read cursor; showing retained events.'); }
            const all = readLines(dir, issues);
            if (all.length && !cursor && all[0].seq > 1) issues.push('Retention gap: earlier events are no longer retained.');
            if (all.some((row, i) => i > 0 && row.sessionId === all[i - 1].sessionId && row.seq > all[i - 1].seq + 1)) issues.push('Retention gap: retained event sequence has missing records.');
            const fresh = unread(all, cursor, issues);
            result = { status: fresh.length ? 'unread' : all.length ? 'reviewed' : issues.some(issue => /unreadable|oversized/.test(issue)) ? 'unreadable' : 'empty',
                summary: all.length ? summarize(fresh) : ['No retained events.'], retained: all.length, unread: fresh.length };
            if (argv.includes('--commit') && fresh.length) {
                const last = fresh[fresh.length - 1];
                try {
                    fs.writeFileSync(curFile, JSON.stringify({ sessionId: last.sessionId, seq: last.seq }));
                    result.summary.push(`(cursor moved to ${last.seq})`);
                } catch { issues.push('Read cursor could not be committed.'); }
            }
        }
    } catch (error) {
        result = { status: error.code === 'ENOENT' ? 'missing' : 'unreadable', summary: [error.code === 'ENOENT' ? 'Missing diagnostics directory.' : 'Diagnostics directory or arguments unreadable.'] };
    }
    const output = { ...result, issues, untrusted: true };
    if (argv.includes('--json')) console.log(JSON.stringify(output));
    else console.log([...result.summary, ...issues.map(issue => `Notice: ${issue}`), ...(result.report ? [JSON.stringify(result.report, null, 2)] : [])].join('\n'));
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { summarize, readLines };
