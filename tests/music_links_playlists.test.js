const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const youtube = require('../plugin/core/sources/youtube');
const jamendo = require('../plugin/core/sources/jamendo');
const giphy = require('../plugin/core/sources/giphy');
const { Searcher } = require('../plugin/core/search');
const { Library, kindMatches } = require('../plugin/core/library');
const { resolveLink, isLink } = require('../plugin/core/links');
const { downloadPlaylist, safeName, trackStem } = require('../plugin/core/playlist');
const { formatArgs, linkFor } = require('../plugin/core/ytdlp');
const { testKey } = require('../plugin/core/keytest');
const { applyFilters } = require('../plugin/core/filters');
const { tempSettings, fakeFetch } = require('./helpers');

// fetch() that answers by URL pattern and records every URL.
function routed(routes) {
    const urls = [];
    const f = async (url, opts = {}) => {
        urls.push(url);
        const hit = routes.find(([re]) => re.test(url));
        const body = hit ? (typeof hit[1] === 'function' ? hit[1](url, opts) : hit[1]) : null;
        if (body == null) return { ok: false, status: 404, json: async () => ({}), text: async () => '' };
        return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
    };
    f.urls = urls;
    return f;
}

const det = (snippet, extra = {}) => ({ snippet: { title: '', channelTitle: '', description: '', ...snippet }, ...extra });

test('YouTube: music or sound effect, from what YouTube says (unclear = sound effect)', () => {
    assert.equal(youtube.classify(det({ channelTitle: 'Kalwi & Remi - Topic', title: 'Explosion' })), 'music', 'official "- Topic" channel');
    assert.equal(youtube.classify(det({ description: 'Provided to YouTube by Universal\n\nSong' })), 'music');
    assert.equal(youtube.classify(det({ title: 'Explosion sound effect', categoryId: '10' })), 'sfx', 'sound effect words beat the Music category');
    assert.equal(youtube.classify(det({ title: 'Whoosh', tags: ['SFX', 'transition'] })), 'sfx');
    assert.equal(youtube.classify(det({ title: 'Never Gonna Give You Up', categoryId: '10' })), 'music');
    assert.equal(youtube.classify(det({ title: 'Ape Escape - Spike' }, { topicDetails: { topicCategories: ['https://en.wikipedia.org/wiki/Video_game_music'] } })), 'music');
    assert.equal(youtube.classify(det({ title: 'Explosion in a café', categoryId: '25' })), 'sfx', 'not clearly music');
    assert.equal(youtube.classify(undefined), 'sfx');
});

test('YouTube search: Sound leans to sound effects, Music asks for the Music category, playlists on page 1', async () => {
    const f = routed([
        [/\/search\?.*type=playlist/, { items: [{ id: { playlistId: 'PL1' }, snippet: { title: 'Ape Escape OST', channelTitle: 'Fan', thumbnails: { high: { url: 'https://i.ytimg.com/pl.jpg' } } } }, { id: { playlistId: 'PL0' }, snippet: { title: 'Empty' } }] }],
        [/\/playlists\?/, { items: [{ id: 'PL1', contentDetails: { itemCount: 38 } }, { id: 'PL0', contentDetails: { itemCount: 0 } }] }],
        [/\/search\?/, { items: [{ id: { videoId: 'abcDEF12345' }, snippet: { title: 'Rain' } }] }],
        [/\/videos\?/, { items: [{ id: 'abcDEF12345', snippet: { title: 'Rain', categoryId: '10' }, contentDetails: { duration: 'PT3M' } }] }],
    ]);
    const sfx = await youtube.search({ query: 'rain', kind: 'audio', audioCategory: 'sound_effect', page: 1, perPage: 30 }, { key: 'K', fetchFn: f });
    assert.match(f.urls[0], /q=rain\+sound\+effect/);
    assert.ok(!f.urls.some(u => /type=playlist/.test(u)), 'no playlists unless asked');
    assert.equal(sfx.items[0].category, 'music', 'classified; the searcher then leaves it out of Sound');

    f.urls.length = 0;
    const music = await youtube.search({ query: 'ape escape', kind: 'audio', audioCategory: 'music', page: 1, perPage: 30, playlists: true }, { key: 'K', fetchFn: f });
    assert.match(f.urls.find(u => /type=video/.test(u)), /videoCategoryId=10/);
    assert.ok(!/sound\+effect/.test(f.urls.join(' ')));
    const pl = music.items[0];
    assert.equal(pl.key, 'youtube:playlist:PL1');
    assert.deepEqual(pl.playlist, { id: 'PL1', count: 38 });
    assert.equal(pl.category, 'music', 'found under Music');
    assert.equal(music.items.filter(i => i.playlist).length, 1, 'empty playlists are left out');

    f.urls.length = 0;
    await youtube.search({ query: 'x', kind: 'video', page: 1, perPage: 30, playlists: true, commercialOnly: true }, { key: 'K', fetchFn: f });
    assert.ok(!f.urls.some(u => /type=playlist/.test(u)), 'playlists have no license, so not with Creative Commons only');
});

test('Sound and Music: sorted by category, your corrections win', async () => {
    const settings = tempSettings({ youtubeKey: 'K', disabledSources: [], knownSources: Object.keys(require('../plugin/core/search').SOURCES), notInAll: [] });
    const videos = [
        { id: 'aaaaaaaaaa1', snippet: { title: 'Boom sound effect' } },
        { id: 'aaaaaaaaaa2', snippet: { title: 'Song', categoryId: '10' } },
        { id: 'aaaaaaaaaa3', snippet: { title: 'Hit', categoryId: '22' } },
    ];
    const f = routed([
        [/googleapis.*\/search\?/, { items: videos.map(v => ({ id: { videoId: v.id }, snippet: v.snippet })) }],
        [/googleapis.*\/videos\?/, { items: videos.map(v => ({ ...v, contentDetails: { duration: 'PT10S' } })) }],
    ]);
    const s = new Searcher(settings, f);
    let fixes = {};
    s.categoryOverrides = () => fixes;
    const titles = r => r.items.map(i => i.title).sort();
    assert.deepEqual(titles(await s.search({ site: 'youtube', kind: 'audio', query: 'a' })), ['Boom sound effect', 'Hit']);
    const m = await s.search({ site: 'youtube', kind: 'music', query: 'a' });
    assert.deepEqual(titles(m), ['Song']);
    assert.equal(m.hidden, 0, 'sorting into Sound/Music is not "hidden by filters"');
    fixes = { 'youtube:audio:aaaaaaaaaa3': 'music' };
    s.cache.clear();
    assert.deepEqual(titles(await s.search({ site: 'youtube', kind: 'audio', query: 'a' })), ['Boom sound effect']);
    assert.deepEqual(titles(await s.search({ site: 'youtube', kind: 'music', query: 'a' })), ['Hit', 'Song']);
    assert.ok(s.sourcesFor('all', 'music').includes('youtube') && !s.sourcesFor('all', 'music').includes('freesound'));
});

test('correcting a sound: label only, moved when unused, left alone when a project uses it', async () => {
    const settings = tempSettings();
    const lib = new Library(settings, fakeFetch({ 'https://x/a.mp3': Buffer.from('aaa'), 'https://x/b.mp3': Buffer.from('bbb') }));
    const sound = (id, url) => ({ key: `freesound:audio:${id}`, source: 'freesound', id, kind: 'audio', title: `S${id}`, variants: [{ quality: 'hq-mp3', url, ext: 'mp3' }] });

    // Not downloaded: just remembered, and used when it is.
    assert.deepEqual(lib.setCategory('freesound:audio:9', 'music'), { downloaded: false, moved: false, inUse: false });
    assert.equal(lib.categoryOverrides()['freesound:audio:9'], 'music');

    const a = await lib.ensure(sound('1', 'https://x/a.mp3'));
    assert.ok(a.path.includes(`${path.sep}Sound Effects${path.sep}`));
    const r = lib.setCategory('freesound:audio:1', 'music');
    assert.equal(r.moved, true);
    assert.ok(r.path.includes(`${path.sep}Music${path.sep}`) && fs.existsSync(r.path) && !fs.existsSync(a.path));
    assert.equal(lib.status(['freesound:audio:1'])['freesound:audio:1'].path, r.path, 'the index follows the file');
    const again = await lib.ensure(sound('1', 'https://x/a.mp3'));
    assert.equal(again.reused, true, 'still never downloaded twice');
    assert.equal(lib.list({ kind: 'music' }).length, 1);
    assert.equal(lib.list({ kind: 'audio' }).length, 0);

    const b = await lib.ensure(sound('2', 'https://x/b.mp3'));
    lib.markUsed('freesound:audio:2');
    const kept = lib.setCategory('freesound:audio:2', 'music');
    assert.equal(kept.inUse, true);
    assert.equal(kept.moved, false);
    assert.ok(fs.existsSync(b.path), 'a Resolve project points at it: it stays');
    assert.equal(lib.list({ kind: 'music' }).length, 2, 'but it shows under Music');
    assert.equal(lib.setCategory('freesound:audio:1', 'sfx', { inUse: true }).inUse, true, 'in the open project counts too');
});

test('Library types: GIFs and music have their own place', () => {
    assert.ok(kindMatches({ kind: 'video', gif: true }, 'gif'));
    assert.ok(!kindMatches({ kind: 'video', gif: true }, 'video'));
    assert.ok(kindMatches({ kind: 'audio', category: 'music' }, 'music'));
    assert.ok(!kindMatches({ kind: 'audio', category: 'music' }, 'audio'));
    assert.ok(kindMatches({ kind: 'audio' }, 'audio'));
});

test('Jamendo: tracks with cover, waveform and licence; only downloadable ones', async () => {
    const track = {
        id: '168', name: 'Calm', duration: 200, artist_id: '7', artist_name: 'Artist', album_name: 'LP', album_image: 'https://img/a.jpg',
        audio: 'https://stream/168.mp3', audiodownload: 'https://dl/168.mp3', audiodownload_allowed: true,
        license_ccurl: 'http://creativecommons.org/licenses/by-nc-sa/3.0/', shareurl: 'https://www.jamendo.com/track/168',
        waveform: JSON.stringify({ peaks: Array.from({ length: 500 }, (_, i) => (i < 250 ? 90 : 10)) }),
        musicinfo: { tags: { genres: ['ambient'], instruments: ['piano'], vartags: ['calm'] } },
    };
    const f = routed([[/api\.jamendo\.com/, { headers: { status: 'success', results_fullcount: 40 }, results: [track, { ...track, id: '169', audiodownload_allowed: false }] }]]);
    const r = await jamendo.search({ query: 'calm', page: 1, perPage: 30, maxDuration: 120, commercialOnly: true }, { key: 'C', fetchFn: f });
    assert.equal(r.items.length, 1, 'the artist allows downloading only for one');
    const a = r.items[0];
    assert.equal(a.key, 'jamendo:audio:168');
    assert.equal(a.category, 'music');
    assert.equal(a.nc, true);
    assert.equal(a.thumbIsArt, true);
    assert.equal(a.peaks.length, 160);
    assert.ok(a.peaks[0] > 200 && a.peaks[159] < 40);
    assert.match(f.urls[0], /search=calm/);
    assert.match(f.urls[0], /durationbetween=0_120/);
    assert.match(f.urls[0], /ccnc=false/);
    assert.equal(r.hasMore, true);
    const bad = routed([[/jamendo/, { headers: { status: 'failed', code: 5, error_message: 'Invalid client id' }, results: [] }]]);
    await assert.rejects(jamendo.search({ page: 1, perPage: 30 }, { key: 'C', fetchFn: bad }), e => e.needsKey);
});

test('GIPHY: GIFs and stickers download as GIF, hover still plays the MP4', async () => {
    const g = id => ({
        id, title: 'Cat Dance GIF by Someone', url: `https://giphy.com/gifs/${id}`, user: { display_name: 'Someone' },
        images: {
            original: { url: `https://media.giphy.com/${id}.gif`, mp4: `https://media.giphy.com/${id}.mp4`, webp: `https://media.giphy.com/${id}.webp`, width: '480', height: '270' },
            fixed_width: { url: 'https://g/s.gif', mp4: 'https://g/s.mp4', webp: 'https://g/s.webp' }, fixed_width_still: { url: 'https://g/still.gif' },
        },
    });
    const f = routed([[/api\.giphy\.com/, { data: [g('a1')], pagination: { total_count: 100, count: 1, offset: 0 }, meta: { status: 200 } }]]);
    const r = await giphy.search({ query: 'cat', page: 1, perPage: 30, gifType: 'gifs' }, { key: 'K', fetchFn: f });
    const a = r.items[0];
    assert.match(f.urls[0], /\/gifs\/search\?.*q=cat/);
    assert.equal(a.title, 'Cat Dance');
    assert.equal(a.kind, 'video');
    assert.equal(a.gif, true);
    assert.equal(a.variants[0].ext, 'gif');
    assert.equal(a.variants[0].url, 'https://media.giphy.com/a1.gif');
    const k = require('../plugin/core/sources/klipy').asset({ id: 1, file: { hd: { gif: { url: 'https://k/b.gif' }, mp4: { url: 'https://k/b.mp4' } } } }, false);
    assert.deepEqual([k.variants[0].ext, k.variants[0].url, k.previewLarge], ['gif', 'https://k/b.gif', 'https://k/b.mp4']);
    assert.equal(a.preview, 'https://g/s.mp4');
    assert.equal(a.rightsUnknown, true);
    assert.equal(r.hasMore, true);
    await giphy.search({ page: 1, perPage: 30, gifType: 'stickers' }, { key: 'K', fetchFn: f });
    assert.match(f.urls[1], /\/stickers\/trending\?/);
    const st = giphy.asset(g('b2'), true);
    assert.equal(st.variants[0].ext, 'gif');
    assert.equal(st.hoverImage, 'https://g/s.webp');
    assert.equal(st.stillPreview, 'https://media.giphy.com/b2.webp');
    assert.equal(applyFilters([st], { commercialOnly: true }).length, 0, 'unknown rights are not "commercial use allowed"');
});

test('pasted links: known sites by ID, YouTube video + playlist, files, anything else via yt-dlp', async () => {
    assert.ok(isLink(' https://youtu.be/abc ') && !isLink('rain sounds'));
    const f = routed([
        [/freesound\.org\/apiv2\/sounds\/123\//, { id: 123, name: 'Door.wav', username: 'u', license: 'http://creativecommons.org/publicdomain/zero/1.0/', previews: { 'preview-hq-mp3': 'https://cdn.freesound.org/p.mp3' }, url: 'https://freesound.org/s/123/' }],
        [/api\.pexels\.com\/videos\/videos\/456/, { id: 456, url: 'https://www.pexels.com/video/456/', width: 1920, height: 1080, duration: 5, user: { name: 'P' }, image: 'https://img', video_files: [{ id: 1, quality: 'hd', width: 1920, height: 1080, link: 'https://v/1.mp4', file_type: 'video/mp4' }], video_pictures: [] }],
        [/googleapis.*\/videos\?/, { items: [{ id: 'dQw4w9WgXcQ', snippet: { title: 'Rick', categoryId: '10', channelTitle: 'RA' }, contentDetails: { duration: 'PT3M33S' } }] }],
        [/googleapis.*\/playlists\?/, { items: [{ id: 'PLabc', snippet: { title: 'Mix', channelTitle: 'X' }, contentDetails: { itemCount: 12 } }] }],
    ]);
    const calls = [];
    const ytdlp = {
        info: async url => {
            calls.push(url);
            if (/vimeo/.test(url)) return { id: '76979871', extractor_key: 'Vimeo', title: 'The New Vimeo Player', uploader: 'Vimeo Staff', vcodec: 'h264', width: 1280, height: 720, duration: 62, webpage_url: url, thumbnail: 'https://i.vimeocdn.com/t.jpg' };
            if (/soundcloud/.test(url)) return { id: '1', extractor_key: 'Soundcloud', title: 'Beat', vcodec: 'none', duration: 120, webpage_url: url };
            return { id: 'dQw4w9WgXcQ', title: 'Rick (yt-dlp)', channel: 'RA', categories: ['Music'], duration: 213, width: 1920, height: 1080 };
        },
        playlist: async () => ({ title: 'Mix', author: 'X', thumb: '', entries: [{ id: 'a' }, { id: 'b' }] }),
    };
    const keys = { freesound: 'F', pexels: 'P', youtube: 'Y' };
    const fs1 = await resolveLink('https://freesound.org/people/u/sounds/123/', { kind: 'audio', keys, fetchFn: f, ytdlp });
    assert.equal(fs1[0].key, 'freesound:audio:123', 'the same result as in search: downloaded once');
    const px = await resolveLink('https://www.pexels.com/video/waves-on-a-beach-456/', { kind: 'video', keys, fetchFn: f, ytdlp });
    assert.equal(px[0].key, 'pexels:video:456');

    const both = await resolveLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLabc&index=2', { kind: 'music', keys, fetchFn: f, ytdlp });
    assert.deepEqual(both.map(i => i.key), ['youtube:audio:dQw4w9WgXcQ', 'youtube:playlist:PLabc']);
    assert.equal(both[0].category, 'music');
    assert.equal(both[1].category, 'music');
    assert.equal(both[1].playlist.count, 12);

    const noKey = await resolveLink('https://youtu.be/dQw4w9WgXcQ', { kind: 'video', keys: {}, fetchFn: f, ytdlp });
    assert.equal(noKey[0].key, 'youtube:video:dQw4w9WgXcQ', 'no key: yt-dlp fills in, still the same video');
    assert.equal(noKey[0].title, 'Rick (yt-dlp)');
    assert.equal(noKey[0].category, 'music');
    const mix = await resolveLink('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=RDdQw4w9WgXcQ', { kind: 'video', keys: {}, fetchFn: f, ytdlp });
    assert.equal(mix.length, 1, 'YouTube auto-mixes are not playlists');

    const file = await resolveLink('https://example.com/sounds/big%20boom.wav', { kind: 'audio', keys, fetchFn: f, ytdlp });
    assert.equal(file[0].kind, 'audio');
    assert.equal(file[0].title, 'big boom');
    assert.equal(file[0].variants[0].url, 'https://example.com/sounds/big%20boom.wav');
    assert.equal(file[0].rightsUnknown, true);

    const vimeo = await resolveLink('https://vimeo.com/76979871', { kind: 'video', keys, fetchFn: f, ytdlp });
    assert.equal(vimeo[0].key, 'link:video:vimeo-76979871');
    assert.equal(vimeo[0].ytdlpUrl, 'https://vimeo.com/76979871');
    assert.equal(vimeo[0].rightsUnknown, true);
    const sc = await resolveLink('https://soundcloud.com/a/beat', { kind: 'video', keys, fetchFn: f, ytdlp });
    assert.equal(sc[0].kind, 'audio', 'no picture: a sound');
    await assert.rejects(resolveLink('not a link', { kind: 'video', keys, fetchFn: f, ytdlp }), /doesn't look like a link/);
});

test('playlists: one folder named after it, tracks already there skipped, failures listed', async () => {
    const settings = tempSettings();
    const lib = new Library(settings, fakeFetch({ 'https://i.ytimg.com/pl.jpg': Buffer.from('jpg') }));
    const downloaded = [];
    const ytdlp = {
        playlist: async () => ({ title: 'Ape Escape: Soundtrack?', author: 'Fan', thumb: '', entries: [
            { id: 'id000000001', title: 'Spike', duration: 55, url: 'https://www.youtube.com/watch?v=id000000001' },
            { id: 'id000000002', title: 'Gone', duration: 60, url: 'https://www.youtube.com/watch?v=id000000002' },
            { id: 'id000000003', title: 'Mine', duration: 70, url: 'https://www.youtube.com/watch?v=id000000003' },
        ] }),
        download: async (url, stem) => {
            if (/002/.test(url)) throw new Error('This video is private or no longer available.');
            downloaded.push(url);
            fs.mkdirSync(path.dirname(stem), { recursive: true });
            fs.writeFileSync(`${stem}.mp3`, 'mp3');
            return `${stem}.mp3`;
        },
    };
    const pl = { key: 'youtube:playlist:PL1', source: 'youtube', id: 'PL1', kind: 'audio', playlist: { id: 'PL1', count: 3 }, title: 'Ape Escape', category: 'music', thumb: 'https://i.ytimg.com/pl.jpg', license: 'Standard', nc: true };
    const variantFor = t => ({ quality: 'audio-mp3', downloader: 'ytdlp', ext: 'mp3', opts: { mode: 'audio' }, reuseGroup: 'audio-' });
    const progress = [];
    const deps = { library: lib, ytdlp, variantFor, earlierFile: k => (k === 'youtube:audio:id000000003' ? 'C:/old/Mine [id000000003].mp3' : null), progress: f => progress.push(f) };
    const r = await downloadPlaylist(pl, {}, deps);
    assert.equal(r.folder, path.join(settings.get('libraryDir'), 'Music', 'Ape Escape Soundtrack'));
    assert.deepEqual([r.downloaded, r.already, r.failed.length], [1, 1, 1]);
    assert.ok(fs.existsSync(path.join(r.folder, 'Spike [id000000001].mp3')));
    assert.ok(fs.existsSync(path.join(r.folder, 'folder.jpg')), 'the playlist cover becomes the folder picture');
    assert.ok(progress.every(p => p === null || (p >= 0 && p < 1)));
    // Again: nothing new is downloaded.
    downloaded.length = 0;
    const again = await downloadPlaylist(pl, {}, deps);
    assert.equal(again.downloaded, 0);
    assert.equal(downloaded.length, 0);
    assert.equal(lib.status(['youtube:audio:id000000001'])['youtube:audio:id000000001'].path, path.join(r.folder, 'Spike [id000000001].mp3'), 'each track is its own library entry');
    // As sound effects, it goes to Sound Effects.
    const sfx = await downloadPlaylist({ ...pl, id: 'PL2', category: 'sfx' }, {}, deps);
    assert.ok(sfx.folder.includes(`${path.sep}Sound Effects${path.sep}`));
    assert.equal(safeName('a<b>:c?. '), 'a b c');
});

test('yt-dlp: covers are embedded (not into WAV), any site link works', () => {
    assert.match(formatArgs({ mode: 'audio', audioFormat: 'mp3', cover: true }).join(' '), /--embed-thumbnail --convert-thumbnails jpg --embed-metadata/);
    assert.match(formatArgs({ mode: 'av', quality: '1080p', cover: true }).join(' '), /--embed-thumbnail/);
    assert.doesNotMatch(formatArgs({ mode: 'audio', audioFormat: 'wav', cover: true }).join(' '), /embed-thumbnail/);
    assert.doesNotMatch(formatArgs({ mode: 'av', quality: '1080p' }).join(' '), /embed-thumbnail/);
    assert.equal(linkFor('dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    assert.equal(linkFor('https://vimeo.com/1'), 'https://vimeo.com/1');
});

test('key tests: Jamendo says "failed" with HTTP 200', async () => {
    const ok = async () => ({ ok: true, status: 200, json: async () => ({ headers: { status: 'success' } }) });
    const bad = async () => ({ ok: true, status: 200, json: async () => ({ headers: { status: 'failed', code: 5 } }) });
    assert.equal((await testKey('jamendo', 'abc', ok)).ok, true);
    assert.equal((await testKey('jamendo', 'abc', bad)).ok, false);
    assert.equal((await testKey('giphy', 'abc', async () => ({ ok: true, status: 200 }))).ok, true);
});

test('opened playlist: videos as normal cards, 3 picked ones land in the playlist folder', async () => {
    const { listTracks, trackStem } = require('../plugin/core/playlist');
    const settings = tempSettings();
    const lib = new Library(settings, fakeFetch({}));
    const entries = [1, 2, 3, 4, 5].map(n => ({ id: `vid00000000${n}`, title: `Level ${n}`, duration: 60 + n, url: `https://www.youtube.com/watch?v=vid00000000${n}` }));
    const ytdlp = {
        playlist: async url => { assert.match(url, /list=PL9$/); return { title: 'Ape Escape 3', author: 'Fan', thumb: '', entries }; },
        download: async (url, stem) => { fs.mkdirSync(path.dirname(stem), { recursive: true }); fs.writeFileSync(`${stem}.mp4`, 'mp4'); return `${stem}.mp4`; },
    };
    const pl = { key: 'youtube:playlist:PL9', source: 'youtube', id: 'PL9', kind: 'video', playlist: { id: 'PL9', count: 5 }, title: 'Ape Escape 3', license: 'Standard', nc: true };
    const r = await listTracks(pl, ytdlp);
    assert.equal(r.title, 'Ape Escape 3');
    assert.deepEqual(r.tracks.map(t => t.key), entries.map(e => `youtube:video:${e.id}`), 'same keys a search gives');
    assert.ok(r.tracks.every(t => t.ytdlp && !t.playlist && t.inPlaylist.key === pl.key && t.inPlaylist.name === 'Ape Escape 3'));
    // What main.js does for a picked track: <Videos>\<playlist>\<title> [ID]
    const folder = path.join(lib.saveDir(r.tracks[0]), r.tracks[0].inPlaylist.name);
    const variant = { quality: '1080p', downloader: 'ytdlp', ext: 'mp4', opts: { mode: 'av' }, reuseGroup: 'av-' };
    for (const t of [r.tracks[0], r.tracks[2], r.tracks[4]]) {
        await lib.ensure({ ...t, variants: [variant] }, { stem: trackStem(folder, t), externalDownload: (v, stem) => ytdlp.download(t.ytdlpUrl, stem) });
    }
    assert.deepEqual(fs.readdirSync(folder).sort(), ['Level 1 [vid000000001].mp4', 'Level 3 [vid000000003].mp4', 'Level 5 [vid000000005].mp4']);
    // Sound playlists: tracks are sounds with the playlist's "Save as" choice.
    const music = await listTracks({ ...pl, id: 'PL9', kind: 'audio' }, ytdlp, { category: 'music' });
    assert.ok(music.tracks.every(t => t.kind === 'audio' && t.category === 'music' && t.thumbIsArt));
});

test('chunk 43: game soundtracks on YouTube are music; a short Gaming clip and sound-effect words stay sfx', () => {
    const youtube = require('../plugin/core/sources/youtube');
    const dur = d => ({ contentDetails: { duration: d } });
    assert.equal(youtube.classify(det({ title: 'Undertale OST - Megalovania', categoryId: '20' }, dur('PT2M36S'))), 'music');
    assert.equal(youtube.classify(det({ title: 'Boss fight', categoryId: '20' }, dur('PT30S'))), 'sfx', 'a 30 s Gaming upload');
    assert.equal(youtube.classify(det({ title: 'Explosion sound effect', categoryId: '20' }, dur('PT3M'))), 'sfx');
    assert.equal(youtube.classify(det({ title: 'Hollow Knight full soundtrack' })), 'music');
});

test('chunk 219: a list of kinds matches any of them', () => {
    const texture = { kind: 'image', texture: true };
    assert.ok(kindMatches(texture, ['image', 'texture']));
    assert.ok(!kindMatches(texture, 'image'));
    assert.ok(kindMatches({ kind: 'image' }, ['image', 'texture']));
});

test('a playlist entry id cannot leave the playlist folder or break a Windows name', () => {
    const folder = path.join(path.parse(process.cwd()).root, 'pl');
    const stem = trackStem(folder, { title: 'a', inPlaylist: { fileId: '..\../x:y' } });
    assert.strictEqual(path.dirname(stem), folder);
    assert.ok(!stem.slice(folder.length).includes(':'), stem);
});
