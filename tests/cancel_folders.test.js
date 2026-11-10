// Chunk 3: cancelling downloads, and files that are in both folder lists.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { Library } = require('../plugin/core/library');
const { downloadPlaylist } = require('../plugin/core/playlist');
const { stemFiles, removeLeftovers } = require('../plugin/core/ytdlp');
const folders = require('../plugin/core/sources/folders');
const youtube = require('../plugin/core/sources/youtube');
const { Searcher } = require('../plugin/core/search');
const { tempSettings, tempDir, fakeFetch } = require('./helpers');

const asset = () => ({
    key: 'pexels:video:7', source: 'pexels', id: '7', kind: 'video', title: 'slow file', tags: '', author: 'A', thumb: '',
    variants: [{ quality: '1080p', width: 1920, height: 1080, url: 'https://x/slow.mp4', ext: 'mp4' }],
});

// A response that sends one chunk, then waits until the request is aborted (like a slow site).
function slowFetch() {
    return async (url, { signal } = {}) => ({
        ok: true, status: 200,
        headers: { get: h => ({ 'content-type': 'video/mp4', 'content-length': '1000' })[h.toLowerCase()] ?? null },
        body: {
            getReader() {
                let n = 0;
                return {
                    read: () => (n++ === 0
                        ? Promise.resolve({ done: false, value: new Uint8Array(100) })
                        : new Promise((res, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true }))),
                };
            },
        },
    });
}

test('cancel: a running download stops, its half file is removed, nothing goes into the library', async () => {
    const settings = tempSettings();
    const lib = new Library(settings, slowFetch());
    const ctl = new AbortController();
    let progressed;
    const seen = new Promise(r => { progressed = r; });
    const job = lib.ensure(asset(), { signal: ctl.signal, onProgress: () => progressed() });
    await seen;
    ctl.abort();
    await assert.rejects(job, e => e.cancelled === true && /cancelled/i.test(e.message));
    const dir = path.join(settings.get('libraryDir'), 'Videos', 'pexels');
    assert.deepEqual(fs.existsSync(dir) ? fs.readdirSync(dir) : [], [], 'no .part or file left');
    assert.equal(lib.status(['pexels:video:7'])['pexels:video:7'], undefined);
    // Cancelled before it starts: no request at all.
    let asked = 0;
    const lib2 = new Library(settings, async () => { asked++; throw new Error('should not fetch'); });
    const pre = new AbortController(); pre.abort();
    await assert.rejects(lib2.ensure({ ...asset(), key: 'pexels:video:8', id: '8' }, { signal: pre.signal }), e => e.cancelled);
    assert.equal(asked, 0);
});

test('cancel: thumbnail fetch stops and does not index the completed media file', { timeout: 2000 }, async () => {
    const settings = tempSettings();
    const ctl = new AbortController();
    let thumbnailStarted;
    const started = new Promise(resolve => { thumbnailStarted = resolve; });
    const mediaFetch = fakeFetch({ 'https://x/slow.mp4': Buffer.from('video') });
    const lib = new Library(settings, async (url, { signal } = {}) => {
        if (url.endsWith('.jpg')) {
            let reads = 0;
            return {
                ok: true, status: 200, headers: { get: () => null },
                body: { getReader: () => ({ read: () => reads++ === 0
                    ? Promise.resolve({ done: false, value: Buffer.from('partial thumbnail') })
                    : (thumbnailStarted(), new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }))) }) },
            };
        }
        return mediaFetch(url, { signal });
    });
    const item = { ...asset(), thumb: 'https://x/preview.jpg' };
    const job = lib.ensure(item, { signal: ctl.signal });
    await started;
    ctl.abort();
    await assert.rejects(job, e => e.cancelled === true);
    assert.deepEqual(lib.status([item.key]), {});
    assert.deepEqual(lib.readIndex().items, {});
    assert.deepEqual(fs.readdirSync(path.join(settings.get('libraryDir'), 'Videos', 'pexels')), []);
    const thumbs = path.join(settings.get('libraryDir'), '.thumbs');
    assert.deepEqual(fs.existsSync(thumbs) ? fs.readdirSync(thumbs, { recursive: true }) : [], []);
});

test('cancel: yt-dlp leftovers of this run are removed, files from before stay', () => {
    const dir = tempDir();
    const stem = path.join(dir, 'Song [abcdefghijk]');
    fs.writeFileSync(`${stem}.mp3`, 'older finished download');
    fs.writeFileSync(path.join(dir, 'Other [zzzzzzzzzzz].mp4'), 'x');
    const before = new Set(stemFiles(stem));
    for (const f of ['.f251.webm.part', '.f251.webm.ytdl', '.temp.mp3']) fs.writeFileSync(stem + f, 'half');
    removeLeftovers(stem, before);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['Other [zzzzzzzzzzz].mp4', 'Song [abcdefghijk].mp3']);
});

test('cancel: a cancel pressed while yt-dlp is still being located stops the download before it starts', async () => {
    const { YtDlp } = require('../plugin/core/ytdlp');
    const ctl = new AbortController();
    const tool = new YtDlp(tempSettings());
    tool.find = async () => { ctl.abort(); return process.execPath; }; // the click lands during the await
    tool.ffmpegPath = async () => null;
    await assert.rejects(tool.download('abcdefghijk', path.join(tempDir(), 'x'), { mode: 'video' }, null, ctl.signal), e => e.cancelled === true);
    assert.equal(tool.calls.download, 0); // yt-dlp never started
    assert.equal(tool.children.size, 0);
});

test('cancel: a playlist stops after the running track; finished tracks are kept', async () => {
    const settings = tempSettings();
    const lib = new Library(settings, async () => { throw new Error('no network'); });
    const ctl = new AbortController();
    const done = [];
    const ytdlp = {
        playlist: async () => ({ title: 'List', entries: ['a', 'b', 'c'].map(x => ({ id: `id00000000${x}`.slice(-11), title: x, url: `https://www.youtube.com/watch?v=${x}` })) }),
        download: async (url, stem, opts, onProgress, signal) => {
            if (url.endsWith('b')) { ctl.abort(); if (signal.aborted) throw Object.assign(new Error('Download cancelled.'), { cancelled: true }); }
            fs.writeFileSync(`${stem}.mp3`, 'mp3'); done.push(url);
            return `${stem}.mp3`;
        },
    };
    const pl = { key: 'youtube:playlist:P', source: 'youtube', id: 'P', kind: 'audio', playlist: { id: 'P' }, title: 'List', category: 'music' };
    const variantFor = () => ({ quality: 'audio-mp3', downloader: 'ytdlp', ext: 'mp3', opts: { mode: 'audio' } });
    const r = await downloadPlaylist(pl, {}, { library: lib, ytdlp, variantFor, signal: ctl.signal });
    assert.equal(r.cancelled, true);
    assert.equal(r.downloaded, 1);
    assert.equal(r.failed.length, 0, 'a cancel is not a failure');
    assert.deepEqual(done, ['https://www.youtube.com/watch?v=a']);
});

test('a folder in both "Your folders" and "Already downloaded" stays searchable and is counted on both rows', async () => {
    for (const layout of ['same', 'parent', 'child']) {
        const d = tempDir();
        const media = path.join(d, 'Media');
        const yt = path.join(media, 'yt');
        fs.mkdirSync(yt, { recursive: true });
        fs.writeFileSync(path.join(yt, 'Cool clip [dQw4w9WgXcQ].mp4'), 'x');
        fs.writeFileSync(path.join(media, 'boom.wav'), 'x');
        const known = { same: media, parent: d, child: yt }[layout];
        const settings = tempSettings({ localFolders: [media], youtubeFolders: [known] });
        folders.rescan(); youtube.rescanExisting();
        const map = await youtube.existingFilesNow(settings);
        assert.ok(map.has('dQw4w9WgXcQ'), `${layout}: recognised as an earlier download`);
        const s = new Searcher(settings);
        const vids = await s.search({ site: 'folders', kind: 'video', query: 'cool', page: 1 });
        assert.equal(vids.items.length, 1, `${layout}: still found in Folders`);
        const sounds = await s.search({ site: 'folders', kind: 'audio', query: '', page: 1 });
        assert.equal(sounds.items.length, 1, `${layout}: the other files too`);
        const counts = youtube.countByFolder(settings, map);
        assert.equal(counts[media], 1, `${layout}: counted on the Your folders row`);
        assert.equal(counts[known], 1, `${layout}: and on the Already downloaded row`);
    }
});
