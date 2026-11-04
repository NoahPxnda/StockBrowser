#!/usr/bin/env node
// Short summary of the dev log lines nobody has read yet (see plugin/core/devlog.js).
//   node tools/newlogs.js            print the summary (cursor stays)
//   node tools/newlogs.js --commit   print it and move the cursor, so these lines are never shown again
//   --dir <logs folder>              default: %APPDATA%/stock-browser/logs
// Healthy log = one line. Output is capped at MAX_LINES lines, so it costs a few hundred tokens at most.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX_LINES = 40;

function readLines(dir) {
    const out = [];
    for (const name of ['dev.log.1', 'dev.log']) {
        let text = '';
        try { text = fs.readFileSync(path.join(dir, name), 'utf8'); } catch { continue; }
        for (const l of text.split('\n')) {
            try { const o = JSON.parse(l); if (Number.isFinite(o.seq)) out.push(o); } catch { /* partial line */ }
        }
    }
    return out.sort((a, b) => a.seq - b.seq);
}

const norm = m => String(m).replace(/\d+/g, '#').slice(0, 110);
const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0;
const pct = (a, b) => b ? `${Math.round(100 * a / b)}%` : '-';

function group(rows, keyFn) {
    const m = new Map();
    for (const r of rows) { const k = keyFn(r); (m.get(k) || m.set(k, []).get(k)).push(r); }
    return [...m.entries()].sort((a, b) => b[1].length - a[1].length);
}

function summarize(lines) {
    if (!lines.length) return ['No new log lines.'];
    const out = [];
    const errs = lines.filter(l => l.lvl === 'error');
    const warns = lines.filter(l => l.lvl === 'warn');
    const perf = lines.filter(l => l.lvl === 'perf');
    const checks = lines.filter(l => l.area === 'check');
    const starts = lines.filter(l => /^start v/.test(l.msg)).length;
    out.push(`New: seq ${lines[0].seq}-${lines[lines.length - 1].seq}, ${lines[0].t.slice(0, 16)} to ${lines[lines.length - 1].t.slice(0, 16)}; ${starts} start(s), ${errs.length} error(s), ${warns.length} warning(s), ${perf.length} slow call(s), ${checks.length} check event(s).`);
    for (const [k, rs] of group(errs, r => norm(r.msg)).slice(0, 8)) out.push(`ERROR x${rs.length}: ${k}`);
    for (const [k, rs] of group(warns, r => norm(r.msg)).slice(0, 5)) out.push(`warn x${rs.length}: ${k}`);
    for (const [k, rs] of group(perf, r => `${r.area}: ${norm(r.msg)}`).slice(0, 5)) out.push(`slow x${rs.length} (max ${Math.max(...rs.map(r => r.ms))} ms): ${k}`);
    const mem = lines.filter(l => l.msg === 'snapshot');
    if (mem.length > 1) {
        const first = mem[0].rssMB, last = mem[mem.length - 1].rssMB;
        if (last > first * 1.5 && last - first > 100) out.push(`memory grew ${first} -> ${last} MB over ${mem.length} snapshots`);
    }

    const tags = checks.filter(l => l.msg === 'tags');
    if (tags.length) {
        const by = group(tags, r => r.by).map(([k, rs]) => `${k}: ${rs.length} files, avg ${avg(rs.map(r => r.n)).toFixed(1)} tags, ${pct(rs.filter(r => r.n === 0).length, rs.length)} none`);
        out.push(`tags (target avg 2-3): ${by.join(' | ')}`);
    }
    const tok = checks.filter(l => l.msg === 'tokens');
    if (tok.length) {
        const pics = tok.reduce((s, r) => s + r.pictures, 0);
        const est = tok.reduce((s, r) => s + r.estIn, 0), act = tok.reduce((s, r) => s + r.actIn, 0);
        const per = pics ? Math.round(act / pics) : 0;
        out.push(`tokens: ${pics} pictures in ${tok.length} calls, input est ${est} vs real ${act} (${est ? Math.round(100 * act / est) : '-'}% of estimate, ~${per} real/picture incl. overhead)`);
    }
    const mood = checks.filter(l => l.msg === 'mood');
    if (mood.length) {
        const none = mood.filter(r => r.kept === 0).length;
        out.push(`moods: ${mood.length} music saves, ${pct(none, mood.length)} no mood, ${mood.filter(r => r.titleDropped > 0).length} title mood(s) dropped (data disagreed), ${mood.filter(r => r.web > 0).length} had site data`);
    }
    return out.slice(0, MAX_LINES);
}

function main(argv) {
    const arg = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };
    const dir = arg('--dir') || path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'stock-browser', 'logs');
    const curFile = path.join(dir, '.read-cursor');
    let cursor = 0;
    try { cursor = Number(fs.readFileSync(curFile, 'utf8')) || 0; } catch { /* first run */ }
    const all = readLines(dir);
    // A restart of the numbering (log deleted) would hide new lines: start again from 0 then.
    if (all.length && all[all.length - 1].seq < cursor) cursor = 0;
    const fresh = all.filter(l => l.seq > cursor);
    console.log(summarize(fresh).join('\n'));
    if (argv.includes('--commit') && fresh.length) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(curFile, String(fresh[fresh.length - 1].seq));
        console.log(`(cursor moved to ${fresh[fresh.length - 1].seq})`);
    }
}

if (require.main === module) main(process.argv.slice(2));
module.exports = { summarize, readLines };
