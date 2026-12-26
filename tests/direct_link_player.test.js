const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = file => fs.readFileSync(require.resolve('../plugin/' + file), 'utf8');

function panel() {
    const app = source('js/app.js');
    const requests = [], opened = [], searches = [];
    const q = { value: 'https://pexels.com/video/1' };
    const form = { addEventListener(_, fn) { this.submit = fn; }, classList: { toggle() {} } };
    const state = { site: 'folders', kind: 'video', query: 'orbit', searchText: 'orbit /hd', slashBad: [], reqId: 3, playerIndex: -1 };
    const ctx = {
        state, document: { activeElement: q }, $: s => s === '#q' ? q : s === '#searchForm' ? form : {},
        api: { resolveLink: () => new Promise(resolve => requests.push(resolve)) },
        isLink: s => s.startsWith('https://'), searchQuery: () => q.value, beginSearchSession() {}, closeSaved() {}, paintStar() {},
        runSearch: (...args) => searches.push(args), openPlayer: (...args) => opened.push(args),
    };
    vm.runInNewContext(app.slice(app.indexOf("    $('#searchForm').addEventListener('submit'"), app.indexOf('    // ---------- saved searches')), ctx);
    return { state, q, requests, opened, searches, submit: () => form.submit({ preventDefault() {} }) };
}

test('disabled Site video opens over Library with the original query and focus target intact', async () => {
    const p = panel();
    const item = { key: 'pexels:1', kind: 'video', localFile: 'fixture.mp4' };
    const done = p.submit();
    assert.equal(p.requests.length, 1);
    p.requests[0]({ items: [item] });
    await done;
    assert.equal(p.opened[0][1][0], item);
    assert.equal(p.opened[0][2], p.q);
    assert.equal(p.q.value, 'orbit /hd');
    assert.equal(p.state.query, 'orbit');
    assert.equal(p.state.site, 'folders');
    assert.equal(p.searches.length, 0);
});

test('late video cannot replace newer playlist results', async () => {
    const p = panel();
    const first = p.submit();
    p.q.value = 'https://example.org/list';
    const second = p.submit();
    const list = { items: [{ kind: 'video', playlist: {} }] };
    p.requests[1](list);
    await second;
    p.requests[0]({ items: [{ kind: 'video' }] });
    await first;
    assert.equal(p.opened.length, 0);
    assert.equal(p.searches.length, 1);
    assert.equal(p.searches[0][2], list);
});

test('pasted yt-dlp pages can request video streams, playlists cannot', async () => {
    const main = source('main.js');
    const stream = vm.runInNewContext('(' + main.slice(main.indexOf('async function streamOf'), main.indexOf("ipcMain.handle('stock:previewStream'")).trim() + ')',
        { ytdlp: { streamUrl: async url => ({ url }) } });
    const page = { kind: 'video', source: 'link', ytdlp: true, ytdlpUrl: 'https://example.org/video' };
    assert.equal(await stream(page, 'video'), page.ytdlpUrl);
    assert.equal(await stream({ ...page, playlist: {} }, 'video'), null);
});

test('Player skips lazy preview requests for disabled sites and plays fresh full downloads locally', async () => {
    const src = source('js/player.js');
    const requests = [], videos = [];
    const el = { addEventListener() {}, classList: { toggle() {} }, replaceChildren() {}, focus() {} };
    const item = { key: 'v', kind: 'video', source: 'nasa', lazy: true, preview: 'https://example.invalid/preview' };
    const state = { items: [item], settings: { noPreview: ['nasa'] } };
    const ctx = {
        state, ui: {}, items: () => state.items, current: () => item, $: () => el,
        stopHover() {}, showPlayer() {}, paintPlayer() {}, paintYtRow() {}, paintPlayerMarks() {},
        playerMedia: null, playerRaf: 0, cancelAnimationFrame() {}, canMark: () => false,
        h(tag, props) { if (tag === 'video') videos.push(props.src); return el; },
        trackPreview: node => node, playPlain() {}, togglePlay() {}, levelLocalVideo() {}, buildTransport: () => [],
        fileUrl: file => 'file:///' + file, unloadMedia() {},
        async lookUpFiles() { requests.push('remote'); return false; },
        api: { async previewFile(key, which) { requests.push(which); return 'disk.mp4'; } },
    };
    const app = source('js/app.js');
    vm.runInNewContext(app.slice(app.indexOf('    function previewsOff('), app.indexOf('    // Play on hover off, or this site')) +
        src.slice(src.indexOf('    function openPlayer('), src.indexOf('    function closePlayer(')) +
        src.slice(src.indexOf('    function buildStage('), src.indexOf("    // ---------- the player's transport")), ctx);
    ctx.openPlayer('v');
    assert.deepEqual(requests, []);
    Object.assign(item, { ready: true, downloaded: '1080p' });
    ctx.openPlayer('v');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(requests, ['local']);
    assert.deepEqual(videos, ['file:///disk.mp4']);
    ctx.api.previewFile = async () => null;
    ctx.openPlayer('v');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(videos.length, 1, 'a missing download never falls back to streaming');
});
