const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DevLog } = require('../plugin/core/devlog');
const { tempDir } = require('./helpers');
const temp = () => tempDir('diagnostics-');
const rows = dir => fs.readFileSync(path.join(dir, 'dev.log'), 'utf8').trim().split('\n').map(JSON.parse);

test('persistence omits private payloads and keeps bounded app-relative stack frames', () => {
    const dir = temp(), log = new DevLog(dir);
    const error = new Error('private prompt, secret.mov https://host/private?token=abc');
    error.code = 'ENOENT';
    error.stack = `Error: ${error.message}\n    at save (${path.resolve(__dirname, '../plugin/core/library.js')}:12:4)\n    at external (C:\\Users\\Alice\\secret.mov:2:1)`;
    log.error('library', error.message, { event: 'save.failed', error, detail: { prompt: 'private prompt', token: 'abc', count: 4 }, payload: 'private response' });
    log.flush?.();
    const text = fs.readFileSync(path.join(dir, 'dev.log'), 'utf8');
    assert.doesNotMatch(text, /private prompt|secret.mov|Alice|host|abc|private response/);
    const row = rows(dir)[0];
    assert.equal(row.schemaVersion, 1);
    assert.match(row.stack, /core\/library.js:12:4/);
    assert.equal(row.code, 'ENOENT');
    assert.equal(row.detail.count, 4);
    assert.ok(Buffer.byteLength(text) < 16384);
    log.close();
});
test('slow IPC operations retain performance outcome without changing result', async t => {
    const log = new DevLog(temp());
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    assert.equal(await log.time('ipc', 'stock:slow', () => { now = 1000; return 7; }), 7);
    log.flush();
    const event = rows(log.dir).find(r => r.event === 'stock:slow');
    assert.equal(event.lvl, 'perf');
    assert.equal(event.ms, 1000);
    log.close();
});

test('stages link context, aggregate success totals and preserve slow/failure/cancellation outcomes', async () => {
    const dir = temp(), log = new DevLog(dir);
    await log.time('ipc', 'stock:search', async () => {
        for (let i = 0; i < 10; i++) log.begin('search', 'provider.search', { provider: 'pexels', kind: 'video' })(null, { resultCount: 2 });
        const done = log.begin('tool', 'ffmpeg.run', { tool: 'ffmpeg' });
        done(Object.assign(new Error('private /home/Alice/file.mov token=abc'), { code: 'EIO' }));
        done(null);
    });
    log.flush(true);
    const events = rows(dir), summary = events.find(r => r.event === 'provider.search');
    assert.equal(summary.count, 10);
    assert.equal(summary.resultCount, 20);
    assert.equal(summary.outcome, 'success');
    assert.equal(events.filter(r => r.event === 'ffmpeg.run').length, 1);
    assert.ok(summary.operationId);
    assert.equal(events.find(r => r.event === 'ffmpeg.run').operationId, summary.operationId);
    const report = JSON.parse(fs.readFileSync(log.latestReport(), 'utf8'));
    assert.ok(report.operations.some(r => r.event === 'provider.search' && r.resultCount === 2));
    assert.doesNotMatch(JSON.stringify(events), /Alice|file.mov|token=abc/);
    log.close();
});

test('torn session marker is reported and repaired without preventing locator discovery', () => {
    const dir = temp(), locator = path.join(temp(), 'diagnostics.json');
    fs.writeFileSync(path.join(dir, '.session.json'), '{');
    const log = new DevLog(dir);
    log.start({}, locator);
    assert.equal(JSON.parse(fs.readFileSync(locator, 'utf8')).dir, dir);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.session.json'), 'utf8')).sessionId, log.sessionId);
    assert.ok(rows(dir).some(r => r.event === 'session.markerUnreadable'));
    log.close();
});

test('renderer rejections discard private content, bound stacks and deduplicate console fallback', () => {
    const dir = temp(), log = new DevLog(dir);
    const stack = `Error: PRIVATE CONTENT\n    at start (${path.resolve(__dirname, '../plugin/js/app.js')}:22:3)`;
    log.renderer({ kind: 'rejection', stack, message: 'PRIVATE CONTENT', detail: { provider: 'PRIVATE' } });
    log.renderer({ kind: 'console', message: 'Uncaught (in promise) PRIVATE CONTENT' });
    log.close();
    const data = rows(dir);
    assert.equal(data.filter(r => r.lvl === 'error').length, 1);
    assert.equal(data[0].event, 'renderer.rejection');
    assert.match(data[0].stack, /js\/app.js:22:3/);
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE/);
});

test('disk failure cannot throw or grow the queue without bound', t => {
    const log = new DevLog(temp());
    t.mock.method(fs, 'appendFileSync', () => { throw Object.assign(new Error('private path'), { code: 'ENOSPC' }); });
    assert.doesNotThrow(() => { for (let i = 0; i < 2000; i++) log.error('disk', 'failure', { event: `disk.${i}` }); log.close(); });
    assert.ok(log.queuedBytes <= 256 * 1024);
    assert.ok(Buffer.byteLength(log.queue.join('')) <= 256 * 1024);
    assert.equal(log.storageError, 'ENOSPC');
});

test('timed public handlers preserve results and exceptions, retaining linked stacks and cancellations', async () => {
    const dir = temp(), log = new DevLog(dir);
    const error = Object.assign(new TypeError('private filename'), { code: 'EIO' });
    error.stack = `TypeError: private filename\n    at read (${path.resolve(__dirname, '../plugin/main.js')}:123:4)`;
    const handler = log.wrap(async () => { log.info('library', 'phase', { event: 'list.start' }); throw error; });
    const result = await log.time('ipc', 'stock:library', () => handler(null));
    assert.deepEqual(result, { ok: false, error: 'private filename' });
    await assert.rejects(log.time('ipc', 'stock:throw', () => { throw error; }), e => e === error);
    const value = { ok: true, value: 12 };
    assert.equal(await log.time('ipc', 'stock:good', () => value), value);
    const cancel = Object.assign(new Error('Cancelled'), { name: 'AbortError' });
    await assert.rejects(log.time('ipc', 'stock:cancel', () => { throw cancel; }), e => e === cancel);
    log.close();
    const events = rows(dir), failed = events.find(r => r.event === 'stock:library');
    assert.equal(failed.outcome, 'failure');
    assert.match(failed.stack, /main.js:123:4/);
    assert.ok(events.some(r => r.event === 'list.start' && r.operationId === failed.operationId));
    assert.equal(events.find(r => r.event === 'stock:cancel').outcome, 'cancelled');
    assert.equal(events.find(r => r.event === 'stock:cancel').lvl, 'info');
    const { cancelledError } = require('../plugin/core/cancel');
    const cancelled = cancelledError();
    await assert.rejects(log.time('ipc', 'stock:download', () => { throw cancelled; }), e => e === cancelled);
    log.flush();
    assert.equal(rows(dir).find(r => r.event === 'stock:download').outcome, 'cancelled');
});

test('bounded queue reports dropped events and storage stays bounded if rotation rename fails', t => {
    const dir = temp(), log = new DevLog(dir);
    for (let i = 0; i < 5000; i++) log.info('app', 'action', { event: `action.${i}`, count: i });
    assert.ok(log.queuedBytes <= 256 * 1024);
    log.flush();
    assert.ok(rows(dir).some(r => r.dropped > 0));
    fs.writeFileSync(log.file, Buffer.alloc(5 * 1024 * 1024, 32));
    const rename = fs.renameSync;
    t.mock.method(fs, 'renameSync', (...args) => { if (args[0] === log.file) throw Object.assign(new Error('locked'), { code: 'EPERM' }); return rename(...args); });
    log.error('app', 'failure', { event: 'disk.failed' });
    assert.ok(fs.statSync(log.file).size >= 5 * 1024 * 1024, 'a failed rotation keeps appending, never wipes the log');
    assert.ok(fs.readFileSync(log.file, 'utf8').includes('disk.failed'));
    log.close();
});

test('incidents retain exact repeats, preceding actions and previous unclean session evidence', () => {
    const dir = temp(), log = new DevLog(dir);
    log.start({ version: '1.0', packaged: true });
    log.info('ui', 'private action', { event: 'library.open' });
    for (let i = 0; i < 123; i++) log.error('app', 'private error', { event: 'save.failed', error: Object.assign(new Error('private error'), { code: 'EIO' }) });
    log.flush(true);
    let report = JSON.parse(fs.readFileSync(log.latestReport(), 'utf8'));
    assert.equal(report.incidents[0].totalCount, 123);
    assert.ok(report.breadcrumbs.some(r => r.event === 'library.open'));
    assert.equal(report.environment.packaged, true);
    const sequence = rows(dir).map(r => r.seq);
    assert.ok(sequence.every((n, i) => i === 0 || n === sequence[i - 1] + 1), 'repeat suppression must not look like lost records');
    assert.ok(Buffer.byteLength(JSON.stringify(report)) <= 256 * 1024);
    const again = new DevLog(dir);
    again.start({ version: '1.0' });
    again.flush(true);
    report = JSON.parse(fs.readFileSync(again.latestReport(), 'utf8'));
    assert.ok(report.incidents.some(r => r.event === 'session.interrupted'));
    assert.equal(report.incidents.find(r => r.event === 'save.failed').totalCount, 123);
    assert.ok(report.breadcrumbs.some(r => r.sessionId === log.sessionId));
    again.close();
    const clean = new DevLog(dir);
    clean.start({}); clean.flush();
    assert.equal(rows(dir).filter(r => r.event === 'session.interrupted').length, 1);
    clean.close(); log.close();
});

test('startup enforces five logs and ten bounded reports and monitoring ignores sleep gaps', t => {
    const dir = temp();
    for (let i = 0; i < 12; i++) fs.writeFileSync(path.join(dir, `incident-${1000 + i}-0001.json`), '{}');
    fs.writeFileSync(path.join(dir, 'dev.log.1'), Buffer.alloc(5 * 1024 * 1024 + 2, 32));
    const log = new DevLog(dir);
    log.start({});
    assert.equal(fs.readdirSync(dir).filter(n => n.startsWith('incident-')).length, 10);
    assert.ok(fs.statSync(path.join(dir, 'dev.log.1')).size <= 5 * 1024 * 1024);
    let now = 60000;
    t.mock.method(Date, 'now', () => now);
    log.lastSample = 0;
    log.loopDelay = { max: 500e6, reset() {}, disable() {} };
    log.sample();
    now += 3600000; log.sample();
    log.close();
    const data = rows(dir);
    assert.equal(data.filter(r => r.event === 'loop.stall').reduce((n, r) => n + r.count, 0), 1);
    assert.equal(data.filter(r => r.event === 'sampling.gap').length, 1);
});

test('each freeze entry carries its own delay, longest operation and longest load or grouping step', () => {
    const dir = require('./helpers').tempDir();
    const log = new (require('../plugin/core/devlog').DevLog)(dir);
    const minute = (delay, steps) => {
        steps();
        log.loopDelay = { max: delay * 1e6, reset() {}, disable() {} };
        log.lastSample = Date.now();
        log.sample();
        log.flush();
    };
    minute(700, () => { log.note('step', 'groups.refresh', 640); log.info('ipc', 'stock:browse', { event: 'stock:browse', ms: 900 }); log.note('step', 'index.load', 90); });
    minute(300, () => log.info('ipc', 'stock:search', { event: 'stock:search', ms: 250 }));
    minute(400, () => {});
    log.close();
    const stalls = require('../tools/newlogs').readLines(dir).filter(r => r.event === 'loop.stall')
        .map(r => [r.delayMs, r.operation, r.operationMs, r.step, r.stepMs]);
    assert.deepEqual(stalls, [[700, 'stock:browse', 900, 'groups.refresh', 640], [300, 'stock:search', 250, undefined, undefined], [400, undefined, undefined, undefined, undefined]]);
});

test('a quiet operation is logged only when it is slow or fails', async t => {
    const log = new DevLog(temp());
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    await log.time('ipc', 'stock:poll', () => 1, { quiet: true });
    log.flush();
    assert.equal(fs.existsSync(path.join(log.dir, 'dev.log')), false);
    await log.time('ipc', 'stock:poll', () => { now += 1000; }, { quiet: true });
    await log.time('ipc', 'stock:poll', () => ({ ok: false, error: 'x' }), { quiet: true });
    log.flush();
    assert.deepEqual(rows(log.dir).map(r => r.outcome), ['success', 'failure']);
    log.close();
});

test('reading back an interrupted session parses only its own lines', t => {
    const dir = temp(), log = new DevLog(dir);
    log.start({});
    const other = JSON.stringify({ sessionId: 'someone-else', event: 'noise' }) + '\n';
    const file = path.join(dir, 'dev.log');
    fs.writeFileSync(file, other.repeat(50) + fs.readFileSync(file, 'utf8')); // before this session's lines
    const parse = JSON.parse;
    let parsedOthers = 0;
    t.mock.method(JSON, 'parse', (text, ...rest) => { if (String(text).includes('someone-else')) parsedOthers++; return parse(text, ...rest); });
    const again = new DevLog(dir);
    again.start({});
    assert.equal(parsedOthers, 0);
    again.close(); log.close();
});
