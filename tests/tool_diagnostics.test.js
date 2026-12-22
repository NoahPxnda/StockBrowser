const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');
const { EventEmitter } = require('events');
const { Normalizer } = require('../plugin/core/normalize');
const { tempDir } = require('./helpers');
const settings = { get: () => null };
function logger() {
    const rows = [];
    return { rows, begin(area, event, detail) {
        let done = false;
        return (error, extra) => { if (!done) { done = true; rows.push({ area, event, detail, error, extra }); } };
    } };
}
function toolModule(name, childProcess, extra = {}) {
    const file = path.join(__dirname, `../plugin/core/${name}.js`);
    const localRequire = createRequire(file), module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, exports: module.exports, process,
        require: name => name === 'child_process' ? childProcess : localRequire(name),
        setTimeout, clearTimeout, ...extra }, { filename: file });
    return module.exports;
}
const ytdlp = (childProcess, extra) => toolModule('ytdlp', childProcess, extra).YtDlp;

test('yt-dlp lookup records measured queue wait and batch size without fabricating unknown waits', async () => {
    let now = 1000;
    const log = logger();
    const YtDlp = ytdlp({ execFile(bin, args, opts, callback) {
        queueMicrotask(() => callback(null, 'https://private/one\thttps://cdn/preview\nhttps://private/two\thttps://cdn/preview\n', ''));
        return {};
    } }, { Date: { now: () => now } });
    const tool = new YtDlp(settings, undefined, log);
    tool.find = async () => 'yt-dlp';
    tool.schedulePump = () => {};
    const results = [];
    tool.queueStream('audio', 'https://private/one', value => results.push(value), assert.fail, false);
    now = 1100;
    tool.queueStream('audio', 'https://private/two', value => results.push(value), assert.fail, false);
    assert.equal(tool.pending[0].queuedAt, 1000);
    now = 1250;
    await tool.lookUpStreams('audio', tool.pending.splice(0));
    assert.equal(results.length, 2);
    assert.equal(log.rows[0].detail.queueMs, 250);
    assert.equal(log.rows[0].detail.batchCount, 2);
    await tool.lookUpStreams('audio', [{ link: 'https://private/one', resolve() {}, reject: assert.fail }]);
    assert.equal(log.rows[1].detail.queueMs, undefined);
    assert.equal(log.rows[1].detail.batchCount, 1);
    assert.ok(!JSON.stringify(log.rows.map(row => row.detail)).includes('private'));
});

test('ffmpeg injected runner preserves rejection identity with safe exit evidence', async () => {
    const log = logger();
    const error = Object.assign(new Error('decode failed C:\\Users\\private\\secret.mp4 https://x/?token=abc'), { code: 7, signal: 'SIGTERM', stderr: 'Invalid data found when processing input PRIVATE' });
    const normalizer = new Normalizer(settings, async () => { throw error; }, log);
    await assert.rejects(normalizer.run('private-path', ['private-arguments']), value => value === error);
    assert.equal(log.rows.length, 1);
    assert.equal(log.rows[0].detail.tool, 'ffmpeg');
    assert.equal(log.rows[0].extra.exitCode, 7);
    assert.equal(log.rows[0].extra.signal, 'SIGTERM');
    assert.equal(log.rows[0].extra.errorExcerpt, 'decode');
    assert.ok(!JSON.stringify([log.rows[0].detail, log.rows[0].extra]).includes('PRIVATE'));
});

test('ffmpeg discovery retains numeric version and original runner output', async () => {
    const log = logger(), output = { stdout: 'ffmpeg version 7.1.2-full_build PRIVATE', stderr: 'private' };
    const normalizer = new Normalizer(settings, async () => output, log);
    assert.equal(await normalizer.ffmpeg(), 'ffmpeg');
    assert.equal(log.rows[0].extra.version, '7.1.2');
    assert.equal(log.rows[0].extra.available, true);
    assert.equal(await normalizer.run('ffmpeg', ['-i', 'private']), output);
    assert.equal(log.rows[1].detail.version, '7.1.2');
});

test('ffmpeg production runner preserves process metadata and cancellation remains a cancellation', async () => {
    const log = logger();
    const { Normalizer: FakeNormalizer } = toolModule('normalize', { execFile(bin, args, opts, callback) {
        queueMicrotask(() => callback({ code: 4, signal: 'SIGSEGV', killed: false }, '', 'private file: Invalid data found when processing input'));
        return {};
    } });
    const normalizer = new FakeNormalizer(settings, undefined, log);
    await assert.rejects(normalizer.run('ffmpeg', []), error => error.code === 4 && error.signal === 'SIGSEGV' && /ffmpeg failed/.test(error.message));
    assert.equal(log.rows[0].extra.errorExcerpt, 'decode');
    const cancelled = Object.assign(new Error('Download cancelled.'), { cancelled: true });
    const injected = new Normalizer(settings, async () => { throw cancelled; }, log);
    await assert.rejects(injected.run('ffmpeg', []), error => error === cancelled);
    assert.equal(log.rows[1].extra.cancelled, true);
});

test('yt-dlp exec retains tuple on exit/timeout and never logs stderr or arguments', async () => {
    for (const timeout of [false, true]) {
        const log = logger();
        const YtDlp = ytdlp({ execFile(bin, args, opts, callback) {
            const child = {};
            queueMicrotask(() => callback(Object.assign(new Error('private'), { code: timeout ? null : 9, signal: timeout ? 'SIGKILL' : null, killed: timeout }), 'same output', 'HTTP 429 https://private/?token=SECRET'));
            return child;
        } });
        const tool = new YtDlp(settings, undefined, log);
        const result = await tool.run('private-bin', ['private-url'], { what: 'lookup' });
        assert.equal(result[0], 'same output');
        assert.match(result[1], /SECRET/);
        assert.equal(tool.activity().running, 0);
        assert.equal(log.rows.length, 1);
        assert.equal(log.rows[0].extra.timeout, timeout);
        assert.equal(log.rows[0].extra.errorExcerpt, 'rate-limit');
        assert.ok(!JSON.stringify([log.rows[0].detail, log.rows[0].extra]).includes('SECRET'));
    }
});

test('yt-dlp discovery and updater retain outputs with safe telemetry', async () => {
    const log = logger();
    const YtDlp = ytdlp({ execFile(bin, args, opts, callback) {
        queueMicrotask(() => callback(null, args[0] === '--version' ? '2026.11.08\n' : 'Updated yt-dlp private\n', ''));
        return {};
    } });
    const tool = new YtDlp(settings, undefined, log);
    assert.equal(await tool.find(), 'yt-dlp');
    assert.equal(log.rows[0].extra.version, '2026.11.08');
    assert.equal(log.rows[0].extra.available, true);
    assert.equal((await tool.update()).ok, true);
    assert.equal(log.rows[1].detail.phase, 'update');
});

test('yt-dlp synchronous launch failures retain rejection and finish the stage', async () => {
    for (const method of ['run', 'find', 'update']) {
        const log = logger(), error = Object.assign(new Error('private executable'), { code: 'ENOENT' });
        const YtDlp = ytdlp({ execFile() { throw error; } });
        const tool = new YtDlp(settings, undefined, log);
        if (method === 'update') tool.bin = 'yt-dlp';
        await assert.rejects(method === 'run' ? tool.run('yt-dlp', []) : tool[method](), value => value === error);
        assert.equal(log.rows.length, 1);
        assert.equal(log.rows[0].error, error);
    }
});

test('yt-dlp spawned downloads finish once for cancellation, stall and nonzero exits', async () => {
    for (const outcome of ['cancel', 'stall', 'failure']) {
        const log = logger(), child = new EventEmitter();
        child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
        let watchdog;
        child.kill = () => queueMicrotask(() => child.emit('close', null, 'SIGKILL'));
        const YtDlp = ytdlp({ spawn: () => child }, { setTimeout: fn => { watchdog = fn; return 1; }, clearTimeout() {} });
        const tool = new YtDlp(settings, undefined, log);
        tool.find = async () => 'yt-dlp';
        const controller = new AbortController();
        const job = tool.download('private-url', 'private-path', { mode: 'audio' }, null, controller.signal);
        await new Promise(resolve => setImmediate(resolve));
        if (outcome === 'cancel') controller.abort();
        else if (outcome === 'stall') watchdog();
        else { child.stderr.emit('data', 'login required private-token'); child.emit('close', 3, null); }
        await assert.rejects(job, error => outcome === 'cancel' ? error.cancelled === true : outcome === 'stall' ? /stopped making progress/.test(error.message) : /signed-in/.test(error.message));
        child.emit('close', 3, null);
        assert.equal(log.rows.length, 1);
        assert.equal(log.rows[0].extra.cancelled, outcome === 'cancel');
        assert.equal(log.rows[0].extra.timeout, outcome === 'stall');
        if (outcome === 'failure') assert.equal(log.rows[0].extra.errorExcerpt, 'authentication');
        assert.equal(tool.activity().running, 0);
    }
});

test('yt-dlp successful spawn preserves final output path and safe completion', async t => {
    const dir = tempDir('tool-diagnostics-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'private.mp4');
    fs.writeFileSync(file, '');
    const log = logger(), child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    const YtDlp = ytdlp({ spawn: () => child });
    const tool = new YtDlp(settings, undefined, log);
    tool.find = async () => 'yt-dlp';
    const job = tool.download('private-url', path.join(dir, 'private'), { mode: 'av' });
    await new Promise(resolve => setImmediate(resolve));
    child.stdout.emit('data', `${file}\n`);
    child.emit('close', 0, null);
    assert.equal(await job, file);
    assert.equal(log.rows[0].error, null);
    assert.equal(log.rows[0].extra.exitCode, 0);
    assert.ok(!JSON.stringify(log.rows[0].extra).includes('private'));
});

test('yt-dlp: a finished file with an emoji title is kept even when its printed path is unreadable', async t => {
    const dir = tempDir('tool-emoji-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const stem = path.join(dir, 'Übung 🎵 [abc] 1080p');
    fs.writeFileSync(`${stem}.jpg`, 'here before');
    const child = new EventEmitter();
    child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
    let args;
    const tool = new (ytdlp({ spawn: (bin, list) => { args = list; return child; } }))(settings, undefined, logger());
    tool.find = async () => 'yt-dlp';
    const job = tool.download('private-url', stem, { mode: 'av' });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(args[args.indexOf('--encoding') + 1], 'utf-8');
    fs.writeFileSync(`${stem}.f137.mp4`, 'stream'); fs.writeFileSync(`${stem}.mp4`, 'video');
    child.stdout.emit('data', `${path.join(dir, 'bung  [abc] 1080p.mp4')}\n`);
    child.emit('close', 0, null);
    assert.equal(await job, `${stem}.mp4`);
    assert.equal(fs.readFileSync(`${stem}.mp4`, 'utf8'), 'video');
});
