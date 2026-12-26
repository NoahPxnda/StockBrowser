const test = require('node:test');
const assert = require('node:assert');
const { YtDlp } = require('../plugin/core/ytdlp');
const { shouldLoad, filteredRetries } = require('../plugin/core/loadmore');
const { tempSettings } = require('./helpers');

const at = { loading: false, hasMore: true, site: 'youtube', page: 1, viewport: 800, youtube: true };

test('next page: only a real scroll near the end, YouTube page 2 at most', () => {
    // A new search that fits on screen (end of the grid in view): nothing without a scroll.
    assert.equal(shouldLoad({ ...at, byScroll: false, sentinelTop: 300 }), false);
    assert.equal(shouldLoad({ ...at, byScroll: true, sentinelTop: 1100 }), true);
    // More than one page ahead of what's shown: not yet.
    assert.equal(shouldLoad({ ...at, byScroll: true, sentinelTop: 3000 }), false);
    // YouTube: page 3 and on only with "Load more"; other sites keep scrolling.
    assert.equal(shouldLoad({ ...at, page: 2, byScroll: true, sentinelTop: 300 }), false);
    assert.equal(shouldLoad({ ...at, site: 'pexels', youtube: false, page: 5, byScroll: true, sentinelTop: 300 }), true);
    assert.equal(shouldLoad({ ...at, site: 'collections', youtube: false, byScroll: true, sentinelTop: 300 }), false);
    assert.equal(shouldLoad({ ...at, loading: true, byScroll: true, sentinelTop: 300 }), false);
    assert.equal(filteredRetries(true), 1);
});

// A yt-dlp stand-in: answers each link after a moment, or with YouTube's bot check.
function fakeYtdlp({ botAfter = Infinity } = {}) {
    const y = new YtDlp(tempSettings());
    y.find = async () => 'yt-dlp';
    y.run = async (bin, args, { what }) => {
        y.calls[what]++;
        const n = y.calls.lookup;
        y.children.add(args);
        await new Promise(r => setTimeout(r, 2));
        y.children.delete(args);
        if (n > botAfter) return ['', 'ERROR: [youtube] abc: Sign in to confirm you’re not a bot.'];
        const links = args.filter(a => a.startsWith('https://www.youtube.com/'));
        return [links.map(l => `${l}\thttps://rr.googlevideo.com/x?expire=${Math.floor(Date.now() / 1000) + 3600}`).join('\n'), ''];
    };
    return y;
}

const id = (s, i) => `s${String(s).padStart(4, '0')}v${String(i).padStart(4, '0')}`.slice(0, 11);

test('long session: lookups stay bounded and nothing is left running or waiting', async () => {
    const y = fakeYtdlp();
    // "30 minutes": 60 searches of 20 results; about 8 cards near the screen each, 2 hovers, then a new search.
    for (let s = 0; s < 60; s++) {
        const near = Array.from({ length: 8 }, (_, i) => y.streamUrl(id(s, i), 'audio').catch(() => null));
        await y.streamUrl(id(s, 0), 'audio', { urgent: true });
        await y.streamUrl(id(s, 3), 'video', { urgent: true });
        await Promise.all(near);
        y.dropQueuedStreams();
    }
    const a = y.activity();
    assert.equal(a.running, 0, 'no yt-dlp left running');
    assert.equal(a.waiting, 0, 'queue drained');
    assert.equal(a.lookupsRunning, 0);
    // Batched 3 per run: well under one run per card.
    assert.ok(a.calls.lookup <= 60 * 5, `lookups: ${a.calls.lookup}`);
    assert.equal(a.calls.download + a.calls.info, 0);
});

function pausedYtdlp() {
    const y = fakeYtdlp({ botAfter: 0 });
    const clock = { t: 1e12 };
    y.now = () => clock.t;
    return { y, clock };
}
const MIN = 60000;
const YT = 'aaaaaaaaaaa';

test('bot check: pauses every YouTube lookup, tells the panel once, cached links still play', async () => {
    const y = fakeYtdlp({ botAfter: 1 });
    const told = [];
    y.onBotCheck = until => told.push(until);
    const first = await y.streamUrl(YT, 'audio');
    await assert.rejects(y.streamUrl('bbbbbbbbbbb', 'audio'), /bot/);
    assert.ok(y.paused());
    y.find = async () => { throw new Error('yt-dlp must not start while paused'); };
    const runs = y.calls.lookup;
    await assert.rejects(y.streamUrl('ccccccccccc', 'audio'), e => e.botCheck === true);
    await assert.rejects(y.streamUrl('ddddddddddd', 'audio', { urgent: true }), e => e.botCheck === true);
    await assert.rejects(y.info('https://www.youtube.com/watch?v=eeeeeeeeeee'), e => e.botCheck === true);
    assert.equal(y.calls.lookup, runs, 'no yt-dlp run while paused');
    assert.equal((await y.streamUrl(YT, 'audio')).url, first.url, 'a cached link still resolves');
    await assert.rejects(y.info('https://vimeo.com/1'), /yt-dlp must not start/, 'other sites are not paused');
    assert.equal(told.length, 1);
    assert.ok(told[0] > Date.now() + 4 * MIN);
});

test('bot check: a download still tries during a preview pause, until YouTube refuses a download', async () => {
    const { y, clock } = pausedYtdlp();
    y.find = async () => process.execPath; // node stands in for yt-dlp
    y.baseArgs = () => ['-e', "console.error('ERROR: [youtube] abc: Sign in to confirm you are not a bot'); process.exit(1)", '--'];
    const stem = require('path').join(require('os').tmpdir(), `sb-no-such-download-${process.pid}`);
    y.noteBotCheck('Sign in to confirm you are not a bot'); // a preview's reply
    const until = y.pausedUntil;
    await assert.rejects(y.download(YT, stem, {}), /requested a bot check/);
    assert.equal(y.calls.download, 1, 'the download was tried');
    assert.equal(y.pausedUntil, until, 'the pause is not made longer');
    clock.t += 6000;
    await assert.rejects(y.download('bbbbbbbbbbb', stem, {}), e => e.botCheck === true);
    assert.equal(y.calls.download, 1, 'no second try in this pause');
    clock.t = until;
    await assert.rejects(y.download('bbbbbbbbbbb', stem, {}), /requested a bot check/);
    assert.equal(y.calls.download, 2, 'tried again after the pause');
});

test('bot check: a reply while paused does not extend the pause', async () => {
    const { y } = pausedYtdlp();
    let told = 0;
    y.onBotCheck = () => told++;
    y.noteBotCheck('Sign in to confirm you’re not a bot');
    const until = y.pausedUntil;
    y.noteBotCheck('Sign in to confirm you’re not a bot');
    assert.equal(y.pausedUntil, until);
    assert.equal(y.pauseLevel, 0);
    assert.equal(told, 1);
});

test('bot check: pauses grow when it comes back soon, and reset after a quiet hour', () => {
    const { y, clock } = pausedYtdlp();
    const bot = () => y.noteBotCheck('Sign in to confirm you’re not a bot');
    bot();
    assert.equal(y.pausedUntil - clock.t, 5 * MIN);
    clock.t += 15 * MIN; // 10 minutes after it ended
    bot();
    assert.equal(y.pausedUntil - clock.t, 15 * MIN);
    clock.t += 15 * MIN + 61 * MIN;
    bot();
    assert.equal(y.pausedUntil - clock.t, 5 * MIN);
});

test('bot check: the pause survives a restart', () => {
    const file = require('path').join(require('./helpers').tempDir(), 'pause.json');
    const { y } = pausedYtdlp();
    y.usePauseFile(file);
    y.noteBotCheck('Sign in to confirm you’re not a bot');
    const again = new YtDlp(tempSettings());
    again.now = y.now;
    again.usePauseFile(file);
    assert.ok(again.paused());
    assert.equal(again.pausedUntil, y.pausedUntil);
    assert.equal(again.pauseLevel, y.pauseLevel);
});

test('budget: lookups fetched ahead wait after 15 in 10 minutes, hovers still ask', async () => {
    const y = fakeYtdlp();
    const clock = { t: 1e12 };
    y.now = () => clock.t;
    for (let i = 0; i < 15; i++) await y.streamUrl(id(1, i), 'audio');
    await assert.rejects(y.streamUrl(id(1, 15), 'audio'), e => e.deferred === true);
    const runs = y.calls.lookup;
    assert.equal(runs, 15, 'asked one by one: one run each, none for the 16th');
    await y.streamUrl(id(1, 15), 'audio', { urgent: true });
    clock.t += 11 * MIN;
    await y.streamUrl(id(1, 16), 'audio');
});

test('misses: a link with no result is not looked up again for 15 minutes', async () => {
    const y = fakeYtdlp();
    const clock = { t: 1e12 };
    y.now = () => clock.t;
    y.run = async (bin, args, { what }) => { y.calls[what]++; return ['', '']; };
    await assert.rejects(y.streamUrl(YT, 'audio'), /No audio/);
    const runs = y.calls.lookup;
    await assert.rejects(y.streamUrl(YT, 'audio', { urgent: true }), /No audio/);
    assert.equal(y.calls.lookup, runs);
    clock.t += 16 * MIN;
    await assert.rejects(y.streamUrl(YT, 'audio'), /No audio/);
    assert.equal(y.calls.lookup, runs + 1);
});

test('expired links leave memory when saved', async () => {
    const y = fakeYtdlp();
    y.streamFile = null;
    y.streams = new Map([['audio|old', { url: 'https://x', expires: Date.now() - 1000 }]]);
    y.streamFile = require('path').join(require('./helpers').tempDir(), 'links.json');
    y.saveStreams();
    await new Promise(r => setTimeout(r, 600));
    assert.equal(y.streams.has('audio|old'), false);
});

test('run: a real process is tracked while it runs and gone after', async () => {
    const y = new YtDlp(tempSettings());
    const p = y.run(process.execPath, ['-e', 'setTimeout(() => console.log("hi"), 50)'], { what: 'other' });
    assert.equal(y.activity().running, 1);
    const [out] = await p;
    assert.equal(out.trim(), 'hi');
    assert.equal(y.activity().running, 0);
});

test('player: a failed YouTube video lookup retries, explains the iframe fallback and is not permanent', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../plugin/js/player.js'), 'latin1');
    assert.match(src, /items\(\)\[idx\]\.noVideoStream = false/);
    assert.match(src, /videoStream\(item, true\), 12000\) \|\| \(session === ui\.playerSession && await quickly\(videoStream\(item, true\), 12000\)/);
    assert.match(src, /Playing on YouTube: the panel/);
    assert.match(src, /videoStreams\.delete\(item\.key\);\s*buildStage\(\)/);
});

test('player: a site video preview that cannot be seeked over https switches to its cached file', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../plugin/js/player.js'), 'latin1');
    assert.match(src, /if \(v\.seekable\.length && v\.seekable\.end\(0\) > 0\) return;/);
    assert.match(src, /api\.previewFile\(item\.key, item\.previewLarge \? 'previewLarge' : 'preview'\)/);
    assert.match(src, /v\.currentTime = t;/);
});

test('player: a pasted YouTube link falls back to YouTube\'s player like a card', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../plugin/js/player.js'), 'latin1');
    const embedded = /const embedded = ([^;]+);/.exec(src)[1];
    assert.doesNotMatch(embedded, /direct/);
    assert.match(embedded, /ytVideo \? item\.noVideoStream/);
});

test('browsing skips YouTube preview lookups but keeps other previews queued', () => {
    const src = require('fs').readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const queued = [], observed = [];
    const items = ['audio', 'video'].map(kind => ({ key: kind, kind, source: 'youtube', ytdlp: true }));
    items.push({ key: 'other', kind: 'audio', source: 'link', ytdlp: true });
    items.push({ key: 'direct', kind: 'video', preview: 'clip.mp4' });
    const fetchAll = require('node:vm').runInNewContext(
        src.slice(src.indexOf('const aheadWanted'), src.indexOf('const nearObserver')) + '\nfetchAllAhead',
        { aheadQueue: queued, pumpAhead() {}, tooLongAhead: () => false,
          document: { querySelectorAll: () => items.map(dataset => ({ dataset })) },
          nearObserver: { observe: card => observed.push(card.dataset.key) } });
    fetchAll(items);
    assert.deepStrictEqual(observed, ['other']);
    assert.deepStrictEqual(queued.map(i => i.key), ['direct']);
});

test('drawing a YouTube audio tile never requests a stream before playback', () => {
    const src = require('fs').readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const calls = [];
    const waveQueue = [{ source: 'youtube', kind: 'audio', ytdlp: true }];
    require('node:vm').runInNewContext(
        src.slice(src.indexOf('async function pumpWaves'), src.indexOf('function fmtGain')) + '\npumpWaves()',
        { waveQueue, waves: new Map(), waveBusy: 0, stream: item => calls.push(item) });
    assert.equal(waveQueue.length, 0);
    assert.equal(calls.length, 0);
});

test('previews turned off: nothing is fetched ahead, for every site or just one', async () => {
    const src = require('fs').readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const run = async settings => {
        const calls = [];
        const item = { key: 'v', kind: 'video', source: 'pixabay', preview: 'clip.mp4' };
        const link = { key: 'a', kind: 'audio', source: 'link', ytdlp: true };
        const fetchAhead = require('node:vm').runInNewContext(
            src.slice(src.indexOf('function previewsOff'), src.indexOf('// Levels already measured')) +
            src.slice(src.indexOf('async function pumpWaves'), src.indexOf('function fmtGain')) + '\npumpWaves(); fetchAhead',
            { state: { settings }, tooLongAhead: () => false, waveQueue: [link], waves: new Map(), waveBusy: 0,
              stream: async i => { calls.push(i.key); }, api: { previewFile: async key => { calls.push(key); } } });
        await fetchAhead(item);
        return calls.sort();
    };
    assert.deepEqual(await run({}), ['a', 'v']);
    assert.deepEqual(await run({ hoverPreviews: false }), []);
    assert.deepEqual(await run({ noPreview: ['pixabay', 'link'] }), []);
});

test('age verification stays local to the video and does not trigger a bot pause', async () => {
    const y = fakeYtdlp();
    y.run = async () => ['', 'ERROR: [youtube] abc: Sign in to confirm your age'];
    await assert.rejects(y.info('https://youtu.be/aaaaaaaaaaa'), /Site cookies/);
    assert.equal(y.paused(), false);
});

test('YouTube metadata and downloads share spacing, other sites and cancellation stay responsive', async t => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 10000 });
    const y = fakeYtdlp();
    y.find = async () => 'nonexistent-test-downloader';
    const starts = [];
    y.run = async () => { starts.push(Date.now()); return ['{}', '']; };
    await y.info('https://youtu.be/aaaaaaaaaaa');
    const next = y.info('https://youtu.be/bbbbbbbbbbb');
    const ac = new AbortController();
    const download = y.download(YT, 'x', {}, null, ac.signal);
    await y.info('https://vimeo.com/1');
    ac.abort();
    await assert.rejects(download, e => e.cancelled);
    t.mock.timers.tick(4999);
    assert.deepEqual(starts, [10000, 10000]);
    t.mock.timers.tick(1);
    await next;
    assert.deepEqual(starts, [10000, 10000, 15000]);
});

test('Windows bot message with a damaged apostrophe still pauses YouTube', () => {
    const y = fakeYtdlp();
    assert.equal(y.noteBotCheck('ERROR: [youtube] abc: Sign in to confirm you\ufffdre not a bot.'), true);
    assert.ok(y.paused());
});

test('bot notice opens Site cookies without enabling account access', () => {
    const src = require('fs').readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const actions = [];
    let notice;
    const field = { focus() { actions.push('focus'); }, scrollIntoView() {} };
    require('node:vm').runInNewContext(
        src.slice(src.indexOf('function paintBotNotice'), src.indexOf('api.onYtdlpNotice')) + '\npaintBotNotice()',
        { botUntil: Date.now() + 60000, notices: { set: (_, n) => { notice = n; } },
          openSettings: page => actions.push(page), $: selector => selector === '#setting-ytdlpCookies' && field });
    assert.equal(notice.action.label, 'Site cookies');
    notice.action.run();
    assert.deepEqual(actions, ['downloads', 'focus']);
});

test('player: a site with previews off shows its picture and can still be marked, but loads nothing', () => {
    const src = require('fs').readFileSync(require.resolve('../plugin/js/player.js'), 'utf8');
    const open = off => {
        const asked = [], transports = [], nodes = {};
        const item = { key: 'v', kind: 'video', source: 'youtube', ytdlp: true, embed: 'https://x.test/e', title: 'Clip', thumb: 'pic.jpg', duration: 90 };
        const $ = s => nodes[s] ||= { classList: { toggle() {} }, replaceChildren(...c) { this.children = c; } };
        require('node:vm').runInNewContext(
            src.slice(src.indexOf('function buildStage'), src.indexOf("// ---------- the player's transport")) + '\nbuildStage()',
            { $, state: { settings: { noPreview: off ? ['youtube'] : [] } }, ui: { playerSession: {} }, current: () => item, previewsOff: () => off, canMark: () => true, playerMedia: null, playerRaf: 0, shuttleRate: 0, cancelAnimationFrame() {}, paintYtRow() {}, paintPlayerMarks() {},
              buildTransport: (i, media) => { transports.push(media); return ['line']; },
              h: (tag, attrs) => ({ tag, ...attrs }), videoStream: i => { asked.push(i.key); return new Promise(() => {}); }, quickly: p => p });
        return { asked, transports, children: nodes['#pStage'].children };
    };
    assert.deepEqual(open(false).asked, ['v']);
    const held = open(true);
    assert.deepEqual(held.asked, []);
    assert.deepEqual(held.transports, [null]);
    assert.equal(held.children[0].src, 'pic.jpg');
    assert.equal(held.children[1], 'line');
});

test('misses: a network failure or a time-out is not remembered, expired ones are dropped', async () => {
    const y = fakeYtdlp();
    const clock = { t: 1e12 };
    y.now = () => clock.t;
    for (const err of ['ERROR: [youtube] abc: Unable to download API page: <urlopen error [Errno 11001] getaddrinfo failed>', 'timed out']) {
        y.run = async (bin, args, { what }) => { y.calls[what]++; return ['', err]; };
        const runs = y.calls.lookup;
        await assert.rejects(y.streamUrl(YT, 'audio', { urgent: true }));
        await assert.rejects(y.streamUrl(YT, 'audio', { urgent: true }));
        assert.equal(y.calls.lookup, runs + 2, err);
    }
    y.run = async () => ['', ''];
    await assert.rejects(y.streamUrl(YT, 'audio', { urgent: true }));
    clock.t += 16 * MIN;
    await assert.rejects(y.streamUrl(YT, 'video', { urgent: true }));
    assert.equal(y.misses.size, 1);
});
