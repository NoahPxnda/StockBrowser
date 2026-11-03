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
    assert.equal(shouldLoad({ ...at, site: 'library', youtube: false, byScroll: true, sentinelTop: 300 }), false);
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

test('bot check: pauses lookups fetched ahead, tells the panel once, hovers still ask', async () => {
    const y = fakeYtdlp({ botAfter: 1 });
    const told = [];
    y.onBotCheck = until => told.push(until);
    await y.streamUrl('aaaaaaaaaaa', 'audio');
    await assert.rejects(y.streamUrl('bbbbbbbbbbb', 'audio'), /bot/);
    assert.ok(y.paused());
    const runs = y.calls.lookup;
    await assert.rejects(y.streamUrl('ccccccccccc', 'audio'), e => e.botCheck === true);
    assert.equal(y.calls.lookup, runs, 'no yt-dlp run while paused');
    await assert.rejects(y.streamUrl('ddddddddddd', 'audio', { urgent: true }), /bot/);
    assert.equal(y.calls.lookup, runs + 1, 'a hover still asks');
    assert.equal(told.length, 1);
    assert.ok(told[0] > Date.now() + 4 * 60 * 1000);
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
