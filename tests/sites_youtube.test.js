const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { Library, migrateIndex, saveGroup } = require('../plugin/core/library');
const { Searcher, applyNewSourceDefaults, SOURCES } = require('../plugin/core/search');
const { formatArgs, qualityLabel, videoIdFromName, explain } = require('../plugin/core/ytdlp');
const youtube = require('../plugin/core/sources/youtube');
const unsplash = require('../plugin/core/sources/unsplash');
const wikimedia = require('../plugin/core/sources/wikimedia');
const { met } = require('../plugin/core/sources/museums');
const { testKey } = require('../plugin/core/keytest');
const { Normalizer } = require('../plugin/core/normalize');
const { tempSettings, tempDir, fakeFetch } = require('./helpers');

const json = body => async () => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });

test('save folders: each type has its own, defaults inside the library', async () => {
    const custom = tempDir();
    const settings = tempSettings({ saveDirs: { video: '', sfx: custom, music: '', image: '' } });
    const lib = new Library(settings, fakeFetch({ 'https://x/a.mp3': Buffer.from('a'), 'https://x/v.mp4': Buffer.from('v') }));
    const sfx = await lib.ensure({ key: 'freesound:audio:1', source: 'freesound', id: '1', kind: 'audio', title: 'Boom', variants: [{ quality: 'hq-mp3', url: 'https://x/a.mp3', ext: 'mp3' }] });
    assert.ok(sfx.path.startsWith(custom), 'sound effect went to the chosen folder');
    const vid = await lib.ensure({ key: 'pexels:video:2', source: 'pexels', id: '2', kind: 'video', title: 'Sky', variants: [{ quality: '1080p', width: 1920, height: 1080, url: 'https://x/v.mp4', ext: 'mp4' }] });
    assert.ok(vid.path.startsWith(path.join(settings.get('libraryDir'), 'Videos')));
    // Stored relative when inside the library, absolute when outside.
    const idx = JSON.parse(fs.readFileSync(lib.indexFile, 'utf8'));
    assert.ok(!path.isAbsolute(idx.items['pexels:video:2'].files['1080p'].file));
    assert.ok(path.isAbsolute(idx.items['freesound:audio:1'].files['hq-mp3'].file));
    assert.equal((await lib.ensure({ key: 'freesound:audio:1', source: 'freesound', id: '1', kind: 'audio', title: 'Boom', variants: [{ quality: 'hq-mp3', url: 'https://x/a.mp3', ext: 'mp3' }] })).reused, true);
    assert.equal(saveGroup({ kind: 'audio', category: 'music', source: 'openverse' }), 'music');
    assert.equal(saveGroup({ kind: 'audio', source: 'freesound' }), 'sfx');
    // Not marked as music = a sound effect (also audio-only downloads of videos).
    assert.equal(saveGroup({ kind: 'audio', source: 'youtube' }), 'sfx');
    assert.equal(saveGroup({ kind: 'audio', source: 'archive' }), 'sfx');
    assert.equal(saveGroup({ kind: 'video', source: 'youtube', audioOnly: true, category: 'music' }), 'music');
    assert.equal(saveGroup({ kind: 'video', source: 'youtube', audioOnly: true }), 'sfx');
    assert.equal(saveGroup({ kind: 'video', source: 'youtube', category: 'music' }), 'video');
});

test('the old Documents library index moves; files stay and still count', async () => {
    const oldDir = tempDir();
    const settings = tempSettings({ libraryDir: oldDir });
    const lib = new Library(settings, fakeFetch({ 'https://x/s.mp3': Buffer.from('s'), 'https://x/t.jpg': Buffer.from('t') }));
    const r = await lib.ensure({ key: 'freesound:audio:9', source: 'freesound', id: '9', kind: 'audio', title: 'S', thumb: 'https://x/t.jpg', variants: [{ quality: 'hq-mp3', url: 'https://x/s.mp3', ext: 'mp3' }] });
    const newDir = path.join(tempDir(), 'Stock Library');
    fs.copyFileSync(lib.indexFile, path.join(oldDir, 'library.json')); // what an older version kept in the library folder
    assert.equal(migrateIndex(oldDir, newDir), true);
    assert.equal(migrateIndex(oldDir, newDir), false, 'only once');
    settings.update({ libraryDir: newDir });
    assert.deepEqual(require('../plugin/core/appdirs').migrateLibraryData(settings), ['library.json']);
    const st = lib.status(['freesound:audio:9'])['freesound:audio:9'];
    assert.equal(st.path, r.path, 'same file, still in the old folder');
    assert.ok(lib.thumbPath('freesound:audio:9'));
    assert.ok(fs.existsSync(path.join(oldDir, 'library.json.moved')), 'old index kept as a backup');
});

test('new sites start off once; your later choice stands', () => {
    const settings = tempSettings({ disabledSources: ['nasa'] });
    const s = new Searcher(settings, async () => { throw new Error('no network'); });
    assert.ok(!s.sourcesFor('all', 'image').includes('unsplash'), 'off before first start too');
    applyNewSourceDefaults(settings);
    const off = settings.get('disabledSources');
    for (const n of ['unsplash', 'youtube', 'wikimedia', 'met', 'nasa']) assert.ok(off.includes(n), n);
    assert.ok(!off.includes('pexels'));
    settings.update({ disabledSources: ['nasa'] }); // user switches the new ones on
    assert.equal(applyNewSourceDefaults(settings), false);
    assert.deepEqual(settings.get('disabledSources'), ['nasa']);
    assert.ok(new Searcher(settings).sourcesFor('all', 'image').includes('met'));
});

test('"In All" switch: tab stays, All skips it', () => {
    const settings = tempSettings({ notInAll: ['folders', 'pexels'], knownSources: Object.keys(SOURCES) });
    const s = new Searcher(settings);
    assert.ok(!s.sourcesFor('all', 'video').includes('pexels'));
    assert.ok(!s.sourcesFor('all', 'video').includes('folders'));
    assert.deepEqual(s.sourcesFor('pexels', 'video'), ['pexels']);
});

test('yt-dlp: formats for Resolve, labels, sections', () => {
    const av = formatArgs({ mode: 'av', quality: '1080p' }).join(' ');
    assert.match(av, /-f bv\*\+ba\/b -S res:1080,vcodec:h264,acodec:aac/);
    assert.match(av, /--merge-output-format mp4/);
    assert.match(formatArgs({ mode: 'video', quality: '4k' }).join(' '), /-f bv\*\/b .*res:2160.*--remux-video mp4/);
    assert.match(formatArgs({ mode: 'audio', audioFormat: 'wav' }).join(' '), /-x --audio-format wav/);
    assert.match(formatArgs({ mode: 'audio', section: { start: 80, end: 105 } }).join(' '), /--download-sections \*80-105/);
    assert.equal(qualityLabel({ mode: 'av', quality: '1080p' }), 'av-1080p');
    assert.equal(qualityLabel({ mode: 'audio', audioFormat: 'mp3', section: { start: 80, end: 105 } }), 'audio-mp3@80-105');
    assert.equal(qualityLabel({ mode: 'av', section: { start: 10.4, end: 19.6 } }), 'av-1080p@10.4-19.6', 'a slightly moved mark is another cut');
    assert.equal(explain('ERROR: [youtube] x: Sign in to confirm you’re not a bot').update, true);
    assert.equal(explain('ERROR: Video unavailable').update, false);
});

test('earlier yt-dlp downloads are recognised by the ID in the name', () => {
    assert.equal(videoIdFromName('Cool Song [dQw4w9WgXcQ].mp4'), 'dQw4w9WgXcQ');
    assert.equal(videoIdFromName('https___www.youtube.com_watch_v=dQw4w9WgXcQ.webm'), 'dQw4w9WgXcQ');
    assert.equal(videoIdFromName('youtu.be_a1B2c3D4e5F.m4a'), 'a1B2c3D4e5F');
    assert.equal(videoIdFromName('Explosion05.wav'), null, 'a plain 11-character name is not an ID');
    assert.equal(videoIdFromName('Alien_Music.wav'), null);
    assert.equal(videoIdFromName('My Compilation.mp4'), null, 'an 11-letter word is not an ID');
    assert.equal(videoIdFromName('holiday_footage.mp4'), null);
    assert.equal(videoIdFromName('Cool Song [dQw4w9WgXcQ] av-1080p.mp4'), 'dQw4w9WgXcQ');
    assert.equal(videoIdFromName('cool-song_dQw4w9WgXcQ_audio-mp3.mp3'), 'dQw4w9WgXcQ', 'older panel names');
    assert.equal(videoIdFromName('cool-song_dQw4w9WgXcQ_av-1080p-10-20.mp4'), null, 'older clip names');
    assert.equal(videoIdFromName('Cool Song (dQw4w9WgXcQ clip 10-20s).mp4'), null, 'clips are not the whole video');
});

test('Panel YouTube downloads are named with the ID and found again without the library index', async () => {
    const { youtubeStem } = require('../plugin/core/ytdlp');
    const settings = tempSettings();
    const dir = path.join(settings.get('libraryDir'), 'Videos', 'youtube');
    const asset = { id: 'dQw4w9WgXcQ', title: 'Rick: "Never" / Gonna?' };
    const stem = youtubeStem(dir, asset, { mode: 'av', quality: '1080p' });
    assert.equal(path.basename(stem), 'Rick Never Gonna [dQw4w9WgXcQ] 1080p');
    const silent = youtubeStem(dir, asset, { mode: 'video', quality: '4k' });
    assert.equal(path.basename(silent), 'Rick Never Gonna [dQw4w9WgXcQ] 4k video only');
    assert.equal(path.basename(youtubeStem(dir, asset, { mode: 'audio', audioFormat: 'mp3' })), 'Rick Never Gonna [dQw4w9WgXcQ]');
    assert.equal(path.basename(youtubeStem(dir, asset, { mode: 'av', quality: '1080p', section: { start: 10, end: 20 } })), 'Rick Never Gonna (dQw4w9WgXcQ clip 10-20s)');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${stem}.mp4`, 'v');
    fs.writeFileSync(`${silent}.mp4`, 'v');
    fs.writeFileSync(path.join(dir, 'old_dQw4w9WgXcQ_video-720p.mp4'), 'v');
    youtube.rescanExisting();
    const map = await youtube.existingFilesNow(settings);
    const found = Object.fromEntries(map.get('dQw4w9WgXcQ').map(f => [path.basename(f.path), f.videoOnly]));
    assert.deepEqual(found, { [`${path.basename(stem)}.mp4`]: false, [`${path.basename(silent)}.mp4`]: true, 'old_dQw4w9WgXcQ_video-720p.mp4': true });
});

test('yt-dlp downloads in Your folders are recognised by video ID and kind', async () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, 'Song [dQw4w9WgXcQ].mp4'), 'v');
    fs.writeFileSync(path.join(dir, 'Song [dQw4w9WgXcQ].m4a'), 'a');
    fs.writeFileSync(path.join(dir, 'other.mp4'), 'x');
    // Added under Settings → Your folders; nothing else to set up.
    const map = await youtube.existingFilesNow(tempSettings({ localFolders: [dir] }));
    assert.deepEqual(map.get('dQw4w9WgXcQ').map(f => f.kind).sort(), ['audio', 'video']);
    assert.equal(map.size, 1);
});

test('Already-downloaded folders: recognised and counted, but never searchable', async () => {
    const dir = tempDir();
    fs.mkdirSync(path.join(dir, 'sfx'));
    fs.writeFileSync(path.join(dir, 'sfx', 'Boom [a1B2c3D4e5F].mp3'), 'a');
    fs.writeFileSync(path.join(dir, 'https___www.youtube.com_watch_v=dQw4w9WgXcQ.webm'), 'v');
    fs.writeFileSync(path.join(dir, 'Explosion05.wav'), 'x');
    const settings = tempSettings({ localFolders: [], youtubeFolders: [dir] });
    youtube.rescanExisting();
    const map = await youtube.existingFilesNow(settings);
    assert.equal(map.get('a1B2c3D4e5F')[0].kind, 'audio');
    assert.equal(map.get('dQw4w9WgXcQ')[0].kind, 'video');
    assert.deepEqual(youtube.countByFolder(settings, map), { [dir]: 2 });
    const folders = require('../plugin/core/sources/folders');
    const r = await folders.search({ query: '', kind: 'any', page: 1, perPage: 30 }, { settings });
    assert.equal(r.items.length, 0, 'not part of the Folders site');
});

test('YouTube search: results, length, license, next pages by token', async () => {
    const urls = [];
    const f = async url => {
        urls.push(url);
        const body = url.includes('/search?')
            ? { nextPageToken: 'T2', pageInfo: { totalResults: 99 }, items: [{ id: { videoId: 'abcDEF12345' }, snippet: { title: 'Rain &amp; Thunder', channelTitle: 'Ch', thumbnails: { medium: { url: 'https://i.ytimg.com/x.jpg' } } } }] }
            : { items: [{ id: 'abcDEF12345', contentDetails: { duration: 'PT1M5S' }, status: { license: 'creativeCommon' }, player: { embedWidth: '360', embedHeight: '640' } }] };
        return { ok: true, status: 200, json: async () => body, text: async () => '' };
    };
    const r = await youtube.search({ query: 'rain', kind: 'audio', page: 1, perPage: 30, commercialOnly: true }, { key: 'K', fetchFn: f });
    const a = r.items[0];
    assert.equal(a.key, 'youtube:audio:abcDEF12345');
    assert.equal(a.title, 'Rain & Thunder');
    assert.equal(a.duration, 65);
    assert.equal(a.nc, false);
    assert.equal(a.short, true, 'vertical and under 3 minutes = a Short');
    assert.equal(a.height > a.width, true);
    assert.match(urls[1], /part=snippet%2CcontentDetails%2Cstatus%2Cplayer%2CtopicDetails/);
    const { applyFilters } = require('../plugin/core/filters');
    assert.equal(applyFilters([a], { hideShortForm: true }).length, 0);
    assert.equal(applyFilters([{ kind: 'video', width: 1080, height: 1920, title: '', tags: '' }, { kind: 'video', width: 1920, height: 1080, title: '', tags: '' }], { hideShortForm: true }).length, 1, 'vertical clips from any site');
    assert.equal(applyFilters([a], { minQuality: '1080p' }).length, 1, 'player size is not the resolution');
    assert.match(urls[0], /videoLicense=creativeCommon/);
    await youtube.search({ query: 'rain', kind: 'audio', page: 2, perPage: 30, commercialOnly: true }, { key: 'K', fetchFn: f });
    assert.match(urls[2], /pageToken=T2/);
    await assert.rejects(youtube.search({ query: 'x', kind: 'video', page: 1, perPage: 30 }, { key: '', fetchFn: f }), /YouTube API key/);
});

test('YouTube search: no live or upcoming streams; finished ones only as videos', async () => {
    const vids = { L: { snippet: { liveBroadcastContent: 'live' } }, U: { snippet: { liveBroadcastContent: 'upcoming' } },
        F: { snippet: { liveBroadcastContent: 'none' }, liveStreamingDetails: { actualEndTime: '2026-01-01T00:00:00Z' } }, N: { snippet: {} } };
    const f = async url => {
        const body = url.includes('/search?')
            ? { items: Object.keys(vids).map(id => ({ id: { videoId: id }, snippet: { title: id } })) }
            : { items: Object.entries(vids).map(([id, d]) => ({ id, ...d })) };
        return { ok: true, status: 200, json: async () => body, text: async () => '' };
    };
    const ids = async kind => (await youtube.search({ query: 'x', kind, page: 1, perPage: 30 }, { key: 'K', fetchFn: f })).items.map(a => a.id);
    assert.deepEqual(await ids('video'), ['F', 'N']);
    assert.deepEqual(await ids('audio'), ['N']);
});

test('library: a YouTube "video only" file is no answer to "video + audio"', async () => {
    const settings = tempSettings();
    const lib = new Library(settings, fakeFetch({}));
    let calls = 0;
    const dl = async (v, stem) => { calls++; fs.writeFileSync(`${stem}.mp4`, v.quality); return `${stem}.mp4`; };
    const asset = q => ({ key: 'youtube:video:abcDEF12345', source: 'youtube', id: 'abcDEF12345', kind: 'video', title: 'T',
        variants: [{ quality: q, downloader: 'ytdlp', opts: {}, ext: 'mp4', reuseGroup: `${q.split('-')[0]}-` }] });
    await lib.ensure(asset('video-1080p'), { externalDownload: dl });
    assert.equal((await lib.ensure(asset('video-720p'), { externalDownload: dl })).reused, true, 'other quality, same kind: reused');
    assert.equal((await lib.ensure(asset('av-1080p'), { externalDownload: dl })).reused, false, 'needs the audio too');
    assert.equal(calls, 2);
});

test('Unsplash, Wikimedia, The Met parsing', async () => {
    const u = unsplash.asset({ id: 'U1', width: 4000, height: 3000, alt_description: 'blue sky', urls: { regular: 'https://u/r.jpg', full: 'https://u/f.jpg', small: 'https://u/s.jpg' }, links: { html: 'https://unsplash.com/photos/U1', download_location: 'https://api.unsplash.com/photos/U1/download' }, user: { name: 'Ana', links: { html: 'https://unsplash.com/@ana' } } });
    assert.deepEqual(u.variants.map(v => v.quality), ['large', 'original']);
    let pinged = '';
    await unsplash.beforeDownload(u, 'KEY', async (url, o) => { pinged = `${url} ${o.headers.Authorization}`; return { ok: true }; });
    assert.equal(pinged, 'https://api.unsplash.com/photos/U1/download Client-ID KEY', 'download reported to Unsplash');

    const w = await wikimedia.search({ query: 'ocean', kind: 'video', page: 1, perPage: 30 }, { fetchFn: json({ continue: { gsroffset: 30 }, query: { pages: { 5: {
        pageid: 5, index: 1, title: 'File:Big_Wave.webm',
        imageinfo: [{ url: 'https://upload.wikimedia.org/x/Big_Wave.webm?utm_source=a', thumburl: 'https://thumb/x.jpg', width: 1920, height: 1080, duration: 12,
            descriptionurl: 'https://commons.wikimedia.org/wiki/File:Big_Wave.webm',
            extmetadata: { LicenseShortName: { value: 'CC BY-SA 4.0' }, LicenseUrl: { value: 'https://creativecommons.org/licenses/by-sa/4.0' }, Artist: { value: '<a href="x">Jo</a>' }, AttributionRequired: { value: 'true' } } }],
    } } } }) });
    const wa = w.items[0];
    assert.equal(wa.title, 'Big Wave');
    assert.equal(wa.author, 'Jo');
    assert.equal(wa.credit, true);
    assert.equal(wa.variants[0].url, 'https://upload.wikimedia.org/x/Big_Wave.webm', 'tracking junk removed');

    const calls = [];
    const mf = async url => {
        calls.push(url);
        const body = url.includes('/search') ? { total: 2, objectIDs: [1, 2] }
            : url.endsWith('/1') ? { objectID: 1, isPublicDomain: true, primaryImage: 'https://met/1.jpg', primaryImageSmall: 'https://met/1s.jpg', title: 'Old Paper' }
                : { objectID: 2, isPublicDomain: false, primaryImage: '' };
        return { ok: true, status: 200, json: async () => body, text: async () => '' };
    };
    const m = await met.search({ query: 'paper', page: 1, perPage: 30 }, { fetchFn: mf });
    assert.deepEqual(m.items.map(i => i.title), ['Old Paper'], 'only public domain with an image');
    assert.match(calls[0], /v1\.1\/search\?q=paper/);
});

test('key tests answer in plain words', async () => {
    assert.deepEqual(await testKey('pexels', ''), { ok: false, message: 'Paste a key first.' });
    const ok = await testKey('pexels', 'K', async () => ({ ok: true, status: 200 }));
    assert.equal(ok.message, 'Works');
    const bad = await testKey('pixabay', 'K', async () => ({ ok: false, status: 400, text: async () => '[ERROR 400] Invalid or missing API key' }));
    assert.match(bad.message, /Key not accepted/);
    const api = await testKey('youtube', 'K', async () => ({ ok: false, status: 403, text: async () => '{"error":{"errors":[{"reason":"accessNotConfigured"}]}}' }));
    assert.match(api.message, /YouTube Data API v3/);
    const off = await testKey('freesound', 'K', async () => { throw Object.assign(new Error('x'), { name: 'TypeError' }); });
    assert.match(off.message, /internet/);
});

function haveFfmpeg() {
    try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
}

test('WebM/Ogg are converted for Resolve (real ffmpeg)', { skip: !haveFfmpeg() && 'ffmpeg not installed' }, async () => {
    const dir = tempDir();
    const webm = path.join(dir, 'clip.webm');
    const ogg = path.join(dir, 'sound.ogg');
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=25', '-t', '1', '-c:v', 'libvpx-vp9', webm]);
    execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'sine=duration=0.5', '-c:a', 'libvorbis', ogg]);
    const n = new Normalizer(tempSettings());
    const v = await n.convertForResolve(webm, path.join(dir, 'clip_resolve'), 'video');
    const a = await n.convertForResolve(ogg, path.join(dir, 'sound_resolve'), 'audio');
    assert.match(v.path, /clip_resolve\.mp4$/);
    assert.match(a.path, /sound_resolve\.wav$/);
    const probe = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', v.path]).toString().trim();
    assert.equal(probe, 'h264');
});

test('timeline credits: library entries for the paths on the timeline', async () => {
    const settings = tempSettings();
    const lib = new Library(settings, fakeFetch({ 'https://x/b.mp3': Buffer.from('b') }));
    const r = await lib.ensure({ key: 'freesound:audio:3', source: 'freesound', id: '3', kind: 'audio', title: 'Boom', author: 'bob', credit: true, license: 'CC BY', pageUrl: 'https://fs/3', variants: [{ quality: 'hq-mp3', url: 'https://x/b.mp3', ext: 'mp3' }] });
    const found = lib.assetsForPaths([r.path.toUpperCase(), 'C:\\other\\clip.mov']);
    assert.deepEqual(found.map(a => a.title), ['Boom']);
});

test('yt-dlp leftovers of an unfinished merge count as one stream only, never as video with sound', () => {
    const { isVideoOnlyName } = require('../plugin/core/ytdlp');
    assert.ok(isVideoOnlyName('Song [dQw4w9WgXcQ].f137.mp4'));
    assert.ok(isVideoOnlyName('Song [dQw4w9WgXcQ].f399-1.mp4'));
    assert.ok(!isVideoOnlyName('Song [dQw4w9WgXcQ] 1080p.mp4'));
});

test('a video without a sound track is recognised (stock sites send silent clips)', async () => {
    const { Normalizer } = require('../plugin/core/normalize');
    const out = { silent: "Stream #0:0[0x1](und): Video: h264 (High), yuv420p, 1920x1080\n", sound: "Stream #0:0: Video: h264\n  Stream #0:1[0x2](und): Audio: aac (LC), 48000 Hz, stereo\n" };
    const n = new Normalizer({ get: () => null }, async (bin, args) => {
        if (args.includes('-version')) return { stdout: '', stderr: '' };
        return { stdout: '', stderr: out[args[args.indexOf('-i') + 1]] };
    });
    assert.equal(await n.hasAudio('silent'), false);
    assert.equal(await n.hasAudio('sound'), true);
    const none = new Normalizer({ get: () => null }, async () => { throw Object.assign(new Error('x'), { code: 'ENOENT' }); });
    assert.equal(await none.hasAudio('sound'), null);
});
