// ResolveBridge against a small fake of Resolve's object model.
const test = require('node:test');
const assert = require('node:assert');
const { ResolveBridge, timecodeToFrames, framesToTimecode } = require('../plugin/core/resolve');
const { fakeResolve } = require('./fake_resolve');

async function switchableResolve() {
    const a = fakeResolve(), b = fakeResolve();
    const host = await a.wi.GetResolve();
    const manager = await host.GetProjectManager();
    const first = await manager.GetCurrentProject();
    const second = await (await (await b.wi.GetResolve()).GetProjectManager()).GetCurrentProject();
    second.GetUniqueId = async () => 'p2';
    second.GetName = async () => 'Second';
    b.tl.GetName = async () => 'B';
    let active = first;
    host.GetProjectManager = async () => ({ GetCurrentProject: async () => active });
    return { a, b, first, second, bridge: new ResolveBridge(a.wi, 'id'), switchTo: project => { active = project; } };
}

test('Add stops before the first write when a transfer outlives its Resolve project', async () => {
    const { a, b, second, bridge, switchTo } = await switchableResolve();
    const status = await bridge.status();
    switchTo(second);
    const result = await bridge.addToTimeline('C:/Lib/a.mp4', 'video', 10, { status });
    assert.deepEqual([...a.log, ...b.log], []);
    assert.equal(result.destinationChanged.projectId, 'p2');
    assert.equal(result.destinationChanged.timeline, 'B');
});

test('same names cannot hide a new project or Timeline, including during a pool walk', async () => {
    const { a, b, first, second, bridge, switchTo } = await switchableResolve();
    second.GetName = first.GetName;
    b.tl.GetName = a.tl.GetName;
    const status = await bridge.status();
    const add = () => bridge.addToTimeline('C:/Lib/a.mp4', 'video', 10, { status });
    switchTo(second);
    assert.equal((await add()).destinationChanged.projectId, 'p2');
    switchTo(first);
    b.tl.GetUniqueId = async () => 't2';
    a.root.GetClipList = async () => { first.GetCurrentTimeline = async () => b.tl; return []; };
    assert.equal((await add()).destinationChanged.timelineId, 't2');
    assert.deepEqual([...a.log, ...b.log], []);
});

test('Add rechecks after selecting a bin and immediately before append', async () => {
    for (const [object, method, imports] of [['pool', 'SetCurrentFolder', 0], ['tl', 'GetIsTrackLocked', 1]]) {
        const { a, b, second, bridge, switchTo } = await switchableResolve();
        const original = a[object][method];
        a[object][method] = async (...args) => { switchTo(second); return original(...args); };
        const result = await bridge.addToTimeline('C:/Lib/a.mp4', 'video', 10, { status: await bridge.status() });
        assert.equal(result.destinationChanged.projectId, 'p2');
        assert.equal(a.log.filter(([name]) => name === 'ImportMedia').length, imports);
        assert.ok(!a.log.some(([name]) => name === 'Append'));
        assert.deepEqual(b.log, []);
    }
});

// Exercise the real Add IPC handler with in-memory downloads, conversion, dialog and usage.
function timelineHandler(bridge, { transfer, confirm, convert = false, partOnly = false, full = false }) {
    const src = require('node:fs').readFileSync(require.resolve('../plugin/main.js'), 'utf8');
    const usage = [], records = [], files = [], prompts = [];
    const handlers = {};
    require('node:vm').runInNewContext(src.slice(src.indexOf('const resolveKind ='), src.indexOf("ipcMain.handle('stock:showInFolder'")), {
        bridge, ipcMain: { handle(name, fn) { handlers[name] = fn; } }, wrap: fn => fn,
        settings: { all: () => ({}), get: k => ({ partOnlyDownload: partOnly, projectBins: { p2: { bins: { video: 'Second bin' } } } })[k] },
        fullAsset: async key => ({ key, kind: 'video', source: 'link', ytdlp: true }),
        library: { findExisting: () => full && { path: 'C:/Lib/a.mp4' } }, ytdlpVariant: () => ({ opts: { mode: 'av' } }),
        ensure: async (key, opts) => {
            const file = { path: opts?.section ? 'C:/Lib/part.mp4' : 'C:/Lib/a.mp4', asset: { key, kind: 'video', duration: 10 }, quality: 'HD', section: opts?.section };
            files.push(file);
            await transfer?.();
            return file;
        },
        chooseProfile: () => convert ? 'copy' : null, cancellable: (_, fn) => fn(),
        converter: { convert: async () => ({ path: 'C:/Lib/copy.mp4' }) },
        conversions: { record: (_, info, project) => records.push({ ...project }) },
        saveGroup: () => 'video', DEFAULT_BINS: { video: 'Videos' }, timelineNormalize: () => null,
        mainWindow: {}, dialog: { showMessageBox: async (_, options) => {
            prompts.push(options);
            return { response: await confirm(options, prompts.length) };
        } },
        markUsedSafely: (key, project) => usage.push([key, { ...project }]),
    });
    return { add: handlers['stock:addToTimeline'], importClip: handlers['stock:importToPool'], usage, records, files, prompts };
}

test('part-only Add uses the full file and one pool item across Marks, without changing its saved range', async () => {
    const { a, bridge } = await switchableResolve();
    const [item] = await a.pool.ImportMedia(['C:/Lib/a.mp4']);
    await item.SetMarkInOut(2, 7);
    a.log.length = 0;
    const h = timelineHandler(bridge, { partOnly: true, full: true });
    for (const start of [0.5, 1.5]) await h.add('clip', { part: { start, end: start + 0.5 } });
    assert.ok(h.files.every(f => !f.section));
    const edits = a.log.filter(([op]) => op !== 'AddTrack');
    assert.deepEqual(edits.map(([op, info]) => [op, info.startFrame, info.endFrame]), [['Append', 12, 24], ['Append', 36, 48]]);
    assert.ok(edits.every(([, info]) => info.mediaPoolItem === item));
    assert.deepEqual((await item.GetMarkInOut()).video, { in: 2, out: 7 });
    assert.equal(h.prompts.length, 0);
});

test('part-only without a full file still downloads the section and converts once without trimming twice', async () => {
    const { a, bridge } = await switchableResolve();
    const h = timelineHandler(bridge, { partOnly: true, convert: true });
    const part = { start: 1, end: 3 };
    await h.add('clip', { part, convert: 'copy' });
    assert.deepEqual(h.files.map(f => f.section), [part]);
    assert.equal(h.records.length, 1);
    const info = a.log.find(([op]) => op === 'Append')[1];
    assert.equal(info.mediaPoolItem.path, 'C:/Lib/copy.mp4');
    assert.equal(info.startFrame, undefined);
});

test('marked import asks before replacing saved Marks, including in part-only mode', async () => {
    const { a, bridge } = await switchableResolve();
    const [item] = await a.pool.ImportMedia(['C:/Lib/a.mp4']);
    await item.SetMarkInOut(2, 7);
    a.log.length = 0;
    const h = timelineHandler(bridge, { full: true, partOnly: true, confirm: (o, n) => n === 1 ? o.cancelId : 0 });
    const opts = { part: { start: 0.5, end: 1 } };
    assert.ok((await h.importClip('clip', opts)).cancelled);
    assert.deepEqual([...a.log, ...h.usage], []);
    assert.ok((await h.importClip('clip', opts)).marked);
    assert.ok((await h.importClip('clip', opts)).marked);
    assert.equal(h.prompts.length, 2);
    assert.deepEqual(a.log, [['MarkInOut', 'C:/Lib/a.mp4', 12, 23]]);
});

test('unchanged Add needs no prompt and reports the live name after a rename', async () => {
    const { a, bridge } = await switchableResolve();
    const h = timelineHandler(bridge, { transfer: () => { a.tl.GetName = async () => 'Renamed'; } });
    const result = await h.add('clip');
    assert.equal(result.timeline, 'Renamed');
    assert.equal(h.prompts.length, 0);
    assert.deepEqual(h.usage, [['clip', { id: 'p1', name: 'My Project' }]]);
});

test('cancel after a destination switch retains the file without placing or marking it used', async () => {
    const { a, b, second, bridge, switchTo } = await switchableResolve();
    const h = timelineHandler(bridge, { transfer: () => switchTo(second), confirm: options => options.cancelId });
    const result = await h.add('clip');
    assert.equal(result.cancelled, true);
    assert.equal(result.quality, 'HD');
    assert.equal(h.files.length, 1);
    assert.deepEqual([...a.log, ...b.log, ...h.usage], []);
});

test('import reconfirms a switched destination before any pool write, keeping one transfer', async () => {
    const { a, b, second, bridge, switchTo } = await switchableResolve();
    const h = timelineHandler(bridge, { transfer: () => switchTo(second), confirm: options => {
        assert.deepEqual([...a.log, ...b.log], []);
        assert.match(options.detail, /Second/);
        return 0;
    } });
    assert.ok((await h.importClip('clip')).imported);
    assert.equal(h.files.length, 1);
    assert.equal(h.prompts.length, 1);
    assert.deepEqual(a.log, []);
    assert.deepEqual(b.log.find(([op]) => op === 'ImportMedia'), ['ImportMedia', 'Second bin', 'C:/Lib/a.mp4']);
    assert.deepEqual(h.usage, [['clip', { id: 'p2', name: 'Second' }]]);
});

test('batch import checks the pre-download destination and cancels before writing', async () => {
    const { a, b, second, bridge, switchTo } = await switchableResolve();
    const destination = await bridge.status();
    switchTo(second);
    const h = timelineHandler(bridge, { confirm: o => o.cancelId });
    assert.ok((await h.importClip('clip', { destination })).cancelled);
    assert.equal(h.prompts.length, 1);
    assert.deepEqual([...a.log, ...b.log, ...h.usage], []);
});

test('confirm reuses the transfer, selects the new bin and attributes conversion and placement to the confirmed project', async () => {
    const { a, b, second, bridge, switchTo } = await switchableResolve();
    const h = timelineHandler(bridge, { transfer: () => switchTo(second), convert: true, confirm: options => {
        assert.deepEqual([...a.log, ...b.log], []);
        assert.match(options.detail, /Second.*B/s);
        assert.equal(options.defaultId, options.cancelId);
        return 0;
    } });
    const result = await h.add('clip');
    assert.equal(h.files.length, 1);
    assert.equal(h.prompts.length, 1);
    assert.equal(result.timeline, 'B');
    assert.equal(result.destination.projectId, 'p2');
    assert.deepEqual(a.log, []);
    assert.deepEqual(b.log.find(([name]) => name === 'ImportMedia'), ['ImportMedia', 'Second bin', 'C:/Lib/copy.mp4']);
    assert.equal(b.log.filter(([name]) => name === 'Append').length, 1);
    assert.deepEqual(h.usage, [['clip', { id: 'p2', name: 'Second' }]]);
    assert.deepEqual(h.records, [{ id: 'p2', name: 'Second' }]);
});

test('a batch switch before Add and another switch during confirmation each require consent', async () => {
    const { a, b, first, second, bridge, switchTo } = await switchableResolve();
    const destination = await bridge.status();
    switchTo(second);
    const h = timelineHandler(bridge, { confirm: (options, count) => {
        if (count === 1) { switchTo(first); return 0; }
        return options.cancelId;
    } });
    assert.equal((await h.add('clip', { destination, sequence: true })).cancelled, true);
    assert.equal(h.prompts.length, 2);
    assert.deepEqual([...a.log, ...b.log, ...h.usage], []);
});

test('a Timeline without a stable ID blocks Add, but a pool item ID is sufficient', async () => {
    const { a, bridge } = await switchableResolve();
    a.tl.GetUniqueId = async () => { throw new Error('Unsupported method'); };
    await assert.rejects(bridge.addToTimeline('C:/Lib/a.mp4', 'video', 10), /verify/);
    assert.deepEqual(a.log, []);
    a.tl.GetMediaPoolItem = async () => ({ GetUniqueId: async () => 'pool-id' });
    const result = await bridge.addToTimeline('C:/Lib/a.mp4', 'video', 10, { status: await bridge.status() });
    assert.equal(result.destination.timelineId, 'pool-id');
});

test('a pending pool walk cannot supply a clip from the previous project', async () => {
    const { a, b, bridge, second, switchTo } = await switchableResolve();
    const file = 'C:/Lib/a.mp4';
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    a.root.GetClipList = () => pending;
    await bridge.poolMap();
    switchTo(second);
    const add = bridge.addToTimeline(file, 'video', 10, { status: await bridge.status() });
    await new Promise(resolve => setImmediate(resolve));
    finish([{ GetClipProperty: async () => file }]);
    assert.equal((await add).imported, true);
    assert.ok(b.log.some(([name]) => name === 'ImportMedia'));
});

test('Add asks once before creating a Timeline and accepts the new destination', async () => {
    const { a, first, bridge } = await switchableResolve();
    let active = null;
    first.GetCurrentTimeline = async () => active;
    first.SetCurrentTimeline = async tl => { active = tl; return true; };
    const h = timelineHandler(bridge, { confirm: o => {
        assert.deepEqual(a.log, []);
        assert.deepEqual([...o.buttons], ['Create Timeline', 'Media Pool only', 'Cancel']);
        assert.equal(o.defaultId, o.cancelId);
        return 0;
    } });
    assert.equal((await h.add('clip')).destination.timelineId, 't1');
    assert.equal(active, a.tl);
    assert.equal(h.prompts.length, 1);
});

test('Fusion page without a Timeline offers the Timeline choice and places visuals on the new Timeline', async () => {
    const { a, first, bridge } = await switchableResolve();
    (await a.wi.GetResolve()).GetCurrentPage = async () => 'fusion';
    let active = null;
    first.GetCurrentTimeline = async () => active;
    first.SetCurrentTimeline = async tl => { active = tl; return true; };
    const h = timelineHandler(bridge, { confirm: o => {
        assert.deepEqual([...o.buttons], ['Create Timeline', 'Media Pool only', 'Cancel']);
        return 0;
    } });
    assert.equal((await h.add('clip')).destination.timelineId, 't1');
    assert.equal(h.prompts.length, 1);
    assert.ok(a.log.some(([op]) => op === 'Append'));
});

test('no Timeline allows cancel before any write, or Media Pool only without creating a Timeline', async () => {
    const { a, first, bridge } = await switchableResolve();
    first.GetCurrentTimeline = async () => null;
    a.pool.CreateEmptyTimeline = async () => assert.fail('unexpected creation');
    const h = timelineHandler(bridge, { confirm: (o, n) => n === 1 ? o.cancelId : 1 });
    assert.ok((await h.add('clip')).cancelled);
    assert.deepEqual([...a.log, ...h.usage], []);
    assert.ok((await h.add('clip')).poolOnly);
    assert.equal(h.usage.length, 1);
    assert.equal(a.log.filter(([op]) => op === 'ImportMedia').length, 1);
    assert.ok(!a.log.some(([op]) => op === 'Append'));
});

test('a project switch during the Timeline choice invalidates the choice before import', async () => {
    const { a, b, first, second, bridge, switchTo } = await switchableResolve();
    first.GetCurrentTimeline = async () => null;
    const h = timelineHandler(bridge, { confirm: (o, n) => {
        if (n === 1) { switchTo(second); return 1; }
        return o.cancelId;
    } });
    assert.ok((await h.add('clip')).cancelled);
    assert.equal(h.prompts.length, 2);
    assert.deepEqual([...a.log, ...b.log], []);
});

test('a switch just after append cannot replay the clip or lose its project usage', async () => {
    const { a, b, second, bridge, switchTo } = await switchableResolve();
    const append = a.pool.AppendToTimeline;
    a.pool.AppendToTimeline = async infos => {
        const [item] = await append(infos);
        switchTo(second);
        item.GetLinkedItems = item.GetEnd = async () => { throw new Error('Project closed'); };
        return [item];
    };
    let moved = false;
    a.tl.SetCurrentTimecode = async () => { moved = true; };
    const h = timelineHandler(bridge, {});
    assert.equal((await h.add('clip')).destination.projectId, 'p1');
    assert.deepEqual(h.usage, [['clip', { id: 'p1', name: 'My Project' }]]);
    assert.equal(moved, false);
    assert.deepEqual([...b.log, ...h.prompts], []);
});

test('basket snapshots before download, follows a confirmed destination and stops on Cancel', async () => {
    const src = require('node:fs').readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
    const section = (start, end) => src.slice(src.indexOf(start), src.indexOf(end, src.indexOf(start)));
    const a = { projectId: 'p1', timelineId: 'a' }, b = { projectId: 'p2', timelineId: 'b' };
    const items = ['one', 'two', 'three'].map(key => ({ key }));
    const state = { resolve: {}, settings: {}, busy: new Map() };
    const calls = [];
    let current = a;
    const ctx = {
        state, basket: {}, basketItems: () => items, ownFile: () => false, withPart: (_, opts) => opts,
        paintBasket() {}, repaint() {}, pollResolve() {}, toast() {}, plural: String, BASKET_PARALLEL: 3,
        Sel: { pool: (list, _, fn) => Promise.all(list.map(fn)) },
        api: {
            resolveStatus: async () => current,
            download: async () => { state.resolve = current = b; return { quality: 'HD' }; },
            addToTimeline: async (key, opts) => {
                calls.push([key, opts.destination, opts.keep?.video]);
                return key === 'one' ? { quality: 'HD', destination: b, trackType: 'video', track: 3 } : { cancelled: true, quality: 'HD' };
            },
        },
    };
    require('node:vm').runInNewContext([
        section('function keepTracks(', '\n'),
        section('function destinationChanged(', 'async function doAction('),
        section('async function runBasket(', '// Star everything'),
    ].join('\n'), ctx);
    await ctx.runBasket('add', 'sequence');
    assert.deepEqual(calls, [['one', a, undefined], ['two', b, 3]]);
    assert.ok(items[0].inProject && items[1].ready && !items[1].inProject && !items[2].inProject);
    assert.equal(ctx.basket.run, null);
});

test('timecode helpers', () => {
    assert.equal(timecodeToFrames('01:00:00:00', 24), 86400);
    assert.equal(timecodeToFrames('00:00:01:12', 24), 36);
    assert.equal(framesToTimecode(86400 + 36, 24), '01:00:01:12');
    assert.equal(timecodeToFrames('00:01:00;02', 29.97), 1800);
    // Drop frame writes back what it reads, so the playhead lands where the clip ends.
    for (const [tc, fps] of [['01:00:00;00', 29.97], ['00:01:00;02', 29.97], ['00:10:00;00', 29.97], ['01:23:45;16', 29.97], ['00:01:00;04', 59.94]]) {
        assert.equal(framesToTimecode(timecodeToFrames(tc, fps), fps, true), tc);
    }
});

test('clip already in the project is reused, not imported again', async () => {
    const f = fakeResolve({ clips: ['C:\\Lib\\Videos\\pexels\\sky_42_1080p.mp4'] });
    const b = new ResolveBridge(f.wi, 'id');
    const r = await b.addToTimeline('c:\\lib\\videos\\pexels\\SKY_42_1080p.mp4', 'video', 10);
    assert.equal(r.imported, false);
    assert.equal(f.log.filter(l => l[0] === 'ImportMedia').length, 0);
});

test('new clip goes into Stock Library/Videos and lands at the playhead', async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    const r = await b.addToTimeline('C:\\Lib\\a.mp4', 'video', 10);
    assert.equal(r.imported, true);
    assert.deepEqual(f.log.find(l => l[0] === 'ImportMedia'), ['ImportMedia', 'Videos', 'C:\\Lib\\a.mp4']);
    const append = f.log.find(l => l[0] === 'Append')[1];
    assert.equal(append.recordFrame, timecodeToFrames('01:00:10:00', 24));
    assert.equal(append.trackIndex, 1);
    assert.equal(append.mediaType, undefined, 'picture and sound in one append');
    assert.equal(f.tl.playhead, framesToTimecode(append.recordFrame + 240, 24), 'playhead moved to clip end');

    // Second add of the same file: found in the bin, no second import.
    f.tl.playhead = '01:00:30:00';
    const r2 = await b.addToTimeline('C:\\Lib\\a.mp4', 'video', 10);
    assert.equal(r2.imported, false);
    assert.equal(f.log.filter(l => l[0] === 'ImportMedia').length, 1);
    assert.equal(f.log.filter(l => l[0] === 'AddSubFolder').length, 2, 'bins created once');
});

test('every add gets a new track unless the outermost one is entirely empty', async () => {
    const start = timecodeToFrames('01:00:10:00', 24);
    const far = [[start + 5000, start + 5100]]; // a clip nowhere near the playhead still makes the track used
    const f = fakeResolve({ tracks: { video: [[], far], audio: [[], []] } });
    const b = new ResolveBridge(f.wi, 'id');
    const v = await b.addToTimeline('C:\Lib\v.mp4', 'video', 3, { movePlayhead: false, media: 'video' });
    assert.equal(v.track, 3, 'V1 is free at the playhead, but only the outermost track counts and V2 has a clip');
    const a = await b.addToTimeline('C:\Lib\s.mp3', 'audio', 1, { movePlayhead: false });
    assert.deepEqual([a.track, a.trackType], [2, 'audio'], 'A2 is the outermost and entirely empty: no new track');
    const a2 = await b.addToTimeline('C:\Lib\s.mp3', 'audio', 1, { movePlayhead: false });
    assert.equal(a2.track, 3);
    assert.deepEqual(f.log.filter(l => l[0] === 'AddTrack').map(l => l[1]), ['video', 'audio']);
    assert.equal(f.log.filter(l => l[0] === 'Append')[1][1].mediaType, 2);
});

test('a sequence keeps its clips on the tracks its first clip got', async () => {
    const f = fakeResolve({ tracks: { video: [[[0, 10]]], audio: [[[0, 10]]] } });
    const b = new ResolveBridge(f.wi, 'id');
    const first = await b.addToTimeline('C:\Lib\1.mp4', 'video', 3);
    assert.deepEqual([first.track, first.audioTrack], [2, 2]);
    const next = await b.addToTimeline('C:\Lib\2.mp4', 'video', 3, { keep: { video: 2, audio: 2 } });
    assert.equal(next.track, 2);
    assert.equal(f.log.filter(l => l[0] === 'AddTrack').length, 2, 'no tracks beyond the first clip\'s');
});

// The panel keeps only the tracks each clip reported: a silent video reports no audio track.
test('videos one after another share a track, silent or not, without covering anything', async () => {
    for (const names of [['silent1', 'silent2', 'silent3'], ['a', 'b', 'c'], ['silent1', 'b', 'silent3'], ['a', 'silent2', 'c']]) {
        const f = fakeResolve({ tracks: { video: [[[0, 10]]], audio: [[[0, 10]]] } });
        const b = new ResolveBridge(f.wi, 'id');
        let keep = null;
        const tracks = [];
        for (const name of names) {
            const r = await b.addToTimeline(`C:\\Lib\\${name}.mp4`, 'video', 10, { keep });
            keep = { ...keep, video: r.track, ...(r.audioTrack ? { audio: r.audioTrack } : {}) };
            tracks.push(r.track);
        }
        assert.deepEqual(tracks, [2, 2, 2], names.join());
    }
    // Sound already on A2 in the range: a clip with sound must not land on it.
    const start = timecodeToFrames('01:00:10:00', 24);
    const f = fakeResolve({ tracks: { video: [[[0, 10]], []], audio: [[[0, 10]], [[start, start + 100]]] } });
    const r = await new ResolveBridge(f.wi, 'id').addToTimeline('C:\\Lib\\a.mp4', 'video', 10, { keep: { video: 2 } });
    assert.equal(r.track, 3);
});

test('inProject reports which library files the project has', async () => {
    const f = fakeResolve({ clips: ['C:\\Lib\\x.mp4'] });
    const b = new ResolveBridge(f.wi, 'id');
    // The first look doesn't wait for the (slow) Media Pool walk; the walk reports when it's done.
    let told = false;
    assert.deepEqual(await b.inProject(['C:\\Lib\\x.mp4'], { onFresh: () => { told = true; } }), []);
    await b.walking;
    assert.equal(told, true);
    assert.deepEqual(await b.inProject(['C:\\Lib\\x.mp4', 'C:\\Lib\\y.mp4']), ['C:\\Lib\\x.mp4']);
});

test('after a refused connection badges do not wait for another attempt; the status check reconnects', async () => {
    const f = fakeResolve({ clips: ['C:\\Lib\\x.mp4'] });
    let attempts = 0, up = false;
    const b = new ResolveBridge({ Initialize: async () => { attempts++; return up; }, GetResolve: () => f.wi.GetResolve() }, 'id');
    assert.equal((await b.status()).connected, false);
    assert.deepEqual(await b.inProject(['C:\\Lib\\x.mp4']), []);
    assert.equal(attempts, 1);
    up = true;
    assert.equal((await b.status()).connected, true);
    await b.inProject([]);
    await b.walking;
    assert.deepEqual(await b.inProject(['C:\\Lib\\x.mp4']), ['C:\\Lib\\x.mp4']);
});

test('uses Resolve\'s promise API when it has one, and connects only once', async () => {
    const f = fakeResolve();
    let inits = 0;
    const wi = {
        Initialize: async () => { throw new Error('blocking API used'); }, GetResolve: async () => { throw new Error('blocking API used'); },
        InitializePromise: async () => { inits++; return true; }, GetResolvePromise: () => f.wi.GetResolve(),
    };
    const b = new ResolveBridge(wi, 'id');
    const [s1, s2] = await Promise.all([b.status(), b.status()]);
    assert.equal(s1.project, 'My Project');
    assert.equal(s2.project, 'My Project');
    assert.equal(inits, 1);
});

test('no Resolve -> not connected, no crash', async () => {
    const b = new ResolveBridge(null, 'id');
    assert.deepEqual(await b.status(), { connected: false, project: null, timeline: null });
    assert.deepEqual(await b.inProject(['a']), []);
});

test('Credits distinguish empty, failed and matching Timeline reads from explicit Library scope', async () => {
    const src = require('node:fs').readFileSync(require.resolve('../plugin/main.js'), 'utf8');
    let credits;
    const f = fakeResolve(), bridge = new ResolveBridge(f.wi, 'id');
    require('node:vm').runInNewContext(src.slice(src.indexOf("ipcMain.handle('stock:timelineCredits'"), src.indexOf("ipcMain.handle('stock:checkUpdate'")), {
        ipcMain: { handle(_, fn) { credits = fn; } }, wrap: fn => fn, bridge, path: require('node:path'),
        library: { creditAssets: files => ['a', 'b'].map(title => ({ asset: { title }, onTimeline: files.includes(title) })) },
        SOURCES: {}, ytEarlier: new Map(), usageText: () => '',
    });
    assert.deepEqual((await credits()).list, []);
    f.tl.GetItemListInTrack = async () => [mediaItem('a')];
    assert.deepEqual((await credits()).list.map(c => c.title), ['a']);
    f.tl.GetItemListInTrack = async () => null;
    await assert.rejects(credits(), /track/i);
    f.tl.GetTrackCount = async () => { throw new Error('Host busy'); };
    await assert.rejects(credits(), /Host busy/);
    assert.deepEqual((await credits('library')).list.map(c => c.title), ['a', 'b']);
});

test('timeline credits skip titles, generators and other items that are not media', async () => {
    const f = fakeResolve();
    const clip = p => ({ GetMediaPoolItem: async () => ({ GetClipProperty: async () => p }) });
    const notMedia = { GetMediaPoolItem: async () => { throw new Error('GetMediaPoolItem: Error response (Item is not a media)'); } };
    f.tl.GetItemListInTrack = async t => (t === 'video' ? [clip('C:\Lib\a.mp4'), notMedia, { GetMediaPoolItem: async () => null }] : [clip('C:\Lib\b.wav')]);
    const r = await new ResolveBridge(f.wi, 'id').timelineFiles();
    assert.deepEqual(r.files, ['C:\Lib\a.mp4', 'C:\Lib\b.wav']);
});

// Items for the credits walk: media clips, Fusion clips/titles, nested and compound clips.
const mediaItem = (p, extra = {}) => ({ GetMediaPoolItem: async () => ({ GetClipProperty: async k => (k === 'File Path' ? p : ''), ...extra }) });
const compOf = (...attrs) => ({ GetToolList: async () => Object.fromEntries(attrs.map((a, i) => [i + 1, { GetAttrs: async () => a }])) });
const fusionTitle = comp => ({
    GetMediaPoolItem: async () => { throw new Error('Item is not a media'); },
    GetFusionCompCount: async () => 1, GetFusionCompByIndex: async () => comp,
});

test('timeline credits read Loader and MediaIn files inside Fusion comps', async () => {
    const f = fakeResolve();
    const comp = compOf({ TOOLST_Clip_Name: { 1: 'C:\\Lib\\l.png' } }, { TOOLST_Clip_Name: ['C:\\Lib\\m.mp4'] }, { TOOLB_Other: 1 });
    f.tl.GetItemListInTrack = async t => (t === 'video' ? [fusionTitle(comp)] : []);
    const r = await new ResolveBridge(f.wi, 'id').timelineFiles();
    assert.deepEqual(r.files, ['C:\\Lib\\l.png', 'C:\\Lib\\m.mp4']);
});

test('timeline credits follow nested timelines and survive a cycle', async () => {
    const uid = id => ({ GetUniqueId: async () => id, GetClipProperty: async () => '' });
    const inner = { GetName: async () => 'Inner', GetMediaPoolItem: async () => uid('t2'), GetTrackCount: async t => (t === 'video' ? 1 : 0),
        GetItemListInTrack: async () => [mediaItem('C:\\Lib\\n.mp4'), { GetMediaPoolItem: async () => uid('t1') }] };
    const main = { GetMediaPoolItem: async () => uid('t1') };
    const f = fakeResolve({ timelines: [main, inner] });
    f.tl.GetMediaPoolItem = main.GetMediaPoolItem;
    f.tl.GetItemListInTrack = async t => (t === 'video' ? [{ GetMediaPoolItem: async () => uid('t2') }] : []);
    const r = await new ResolveBridge(f.wi, 'id').timelineFiles();
    assert.deepEqual(r.files, ['C:\\Lib\\n.mp4']);
});

test('timeline credits read compound clips through an OTIO export, then delete it', async () => {
    const f = fakeResolve();
    const compound = mediaItem('', { GetClipProperty: async k => (k === 'Type' ? 'Compound' : '') });
    f.tl.GetItemListInTrack = async t => (t === 'video' ? [mediaItem('C:\\Lib\\top.mp4'), compound] : []);
    let exported = null;
    f.tl.Export = async (file, type, sub) => {
        exported = file;
        assert.deepEqual([type, sub], ['otio', 'none']);
        const ref = u => ({ OTIO_SCHEMA: 'ExternalReference.1', target_url: u });
        const clip = u => ({ OTIO_SCHEMA: 'Clip.2', media_references: { DEFAULT_MEDIA: ref(u) } });
        require('fs').writeFileSync(file, JSON.stringify({ tracks: { children: [{ children: [clip('C:\\Lib\\c one.mp4'), { children: [clip('file://localhost/C:/Lib/deep.wav')] }] }] } }));
        return true;
    };
    const r = await new ResolveBridge(f.wi, 'id').timelineFiles();
    assert.deepEqual(r.files.map(p => p.replace(/\\/g, '/')), ['C:/Lib/top.mp4', 'C:/Lib/c one.mp4', 'C:/Lib/deep.wav']);
    assert.equal(require('fs').existsSync(exported), false);

    // A failed export costs only the compound contents.
    f.tl.Export = async () => false;
    const partial = await new ResolveBridge(f.wi, 'id').timelineFiles();
    assert.deepEqual(partial.files, ['C:\\Lib\\top.mp4']);
    assert.ok(partial.incomplete);
});

test('timeline credits do not export when there is no compound clip', async () => {
    const f = fakeResolve();
    let exports = 0;
    f.tl.Export = async () => { exports++; return true; };
    f.tl.GetItemListInTrack = async t => (t === 'video' ? [mediaItem('C:\\Lib\\a.mp4')] : []);
    await new ResolveBridge(f.wi, 'id').timelineFiles();
    assert.equal(exports, 0);
});

test('a locked outermost track is never used, even when empty', async () => {
    const f = fakeResolve({ tracks: { video: [[]], audio: [[[0, 10]], []] } });
    f.tl.GetIsTrackLocked = async (t, i) => t === 'audio' && i === 2;
    const a = await new ResolveBridge(f.wi, 'id').addToTimeline('C:\Lib\hit.wav', 'audio', 1, { movePlayhead: false });
    assert.equal(a.track, 3);
});

test('videos: picture and sound in ONE linked append (one undo step), only the sound, or no sound', async () => {
    const f = fakeResolve();
    let linkCalls = 0;
    f.tl.SetClipsLinked = async () => { linkCalls++; return true; };
    const b = new ResolveBridge(f.wi, 'id');
    const av = await b.addToTimeline('C:\\Lib\\v.mp4', 'video', 3, { movePlayhead: false });
    assert.deepEqual([av.trackType, av.track, av.audioTrack], ['video', 1, 1]);
    const appends = f.log.filter(l => l[0] === 'Append');
    assert.equal(appends.length, 1);
    assert.equal(appends[0][1].mediaType, undefined);
    assert.equal(linkCalls, 0, 'Resolve links them itself; SetClipsLinked would be another undo step');
    const ao = await b.addToTimeline('C:\\Lib\\v.mp4', 'video', 3, { movePlayhead: false, media: 'audio' });
    assert.deepEqual([ao.trackType, ao.track, ao.audioTrack], ['audio', 2, null]);

    // A silent file: the picture goes on alone.
    const s = new ResolveBridge(fakeResolve().wi, 'id');
    const silent = await s.addToTimeline('C:\\Lib\\silent.mp4', 'video', 3, { movePlayhead: false });
    assert.deepEqual([silent.track, silent.audioTrack], [1, null]);
    await assert.rejects(s.addToTimeline('C:\\Lib\\silent.mp4', 'video', 3, { movePlayhead: false, media: 'audio' }), /no sound/);
});

test('picture + sound: one new index for both, reusing empty outermost tracks', async () => {
    const used = [[0, 10]];
    // V2 is the outermost and empty, A3 has a clip -> index 4 for both (V3, V4 and A4 added).
    const f = fakeResolve({ tracks: { video: [used, []], audio: [[], [], used] } });
    const r = await new ResolveBridge(f.wi, 'id').addToTimeline('C:\Lib\v.mp4', 'video', 3, { movePlayhead: false });
    assert.equal(r.track, 4);
    assert.deepEqual(f.log.filter(l => l[0] === 'AddTrack').map(l => l[1]), ['video', 'video', 'audio']);
    // V2 and A2 are both outermost and empty -> 2, nothing added.
    const g = fakeResolve({ tracks: { video: [used, []], audio: [used, []] } });
    const r2 = await new ResolveBridge(g.wi, 'id').addToTimeline('C:\Lib\v.mp4', 'video', 3, { movePlayhead: false });
    assert.equal(r2.track, 2);
    assert.equal(g.log.filter(l => l[0] === 'AddTrack').length, 0);
});

test('track scan stays logarithmic on a long track', async () => {
    const { trackFree } = require('../plugin/core/resolve');
    const items = Array.from({ length: 1000 }, (_, i) => [i * 100, i * 100 + 90]);
    const f = fakeResolve({ tracks: { video: [items, []], audio: [[]] } });
    assert.strictEqual(await trackFree(f.tl, 'video', 1, 50095, 50099), true); // in the gap after item 500
    assert.ok(f.tl.calls <= 25, `calls: ${f.tl.calls}`);
    f.tl.calls = 0;
    assert.strictEqual(await trackFree(f.tl, 'video', 1, 50050, 50060), false); // on a busy clip
    assert.ok(f.tl.calls <= 25, `calls: ${f.tl.calls}`);
});

// Every Resolve scripting call costs real time: count them through a proxy on a 20-clip timeline.
function counted(obj, n) {
    return new Proxy(obj, {
        get(t, k) {
            const v = t[k];
            if (typeof v !== 'function') return v;
            return async (...a) => { n.count++; const r = await v.apply(t, a); return r && typeof r === 'object' && !Array.isArray(r) && !('path' in r) ? counted(r, n) : r; };
        },
    });
}

test('adding one clip to a busy timeline stays under the Resolve call budget', async () => {
    const busy = Array.from({ length: 20 }, (_, i) => [i * 100, i * 100 + 90]);
    const f = fakeResolve({ clips: ['C:\Lib\a.mp4'], tracks: { video: [busy.map(c => c.map(x => x + 1e6))], audio: [[]] } });
    const n = { count: 0 };
    const b = new ResolveBridge(counted(f.wi, n), 'id');
    const status = await b.status();
    n.count = 0;
    const placed = await b.addToTimeline('C:\Lib\a.mp4', 'video', 10, { status });
    assert.equal(placed.track, 2);
    // Four live ID checks (V/A track creation, append, playhead), initial timeline ID and both display names.
    const safetyCalls = 4 * 5 + 3;
    assert.ok(n.count <= 22 + safetyCalls, `Resolve calls: ${n.count}`);
});

// A drag onto the timeline keeps the In/Out of the clip in the open Media Pool bin: that clip gets the marks.
test('markClip: the original file goes into the open bin and gets In/Out; clearing takes them off', async () => {
    const f = fakeResolve({ clipFps: 30 });
    const b = new ResolveBridge(f.wi, 'id');
    await b.markClip('k', 'C:\Lib\s.wav', { start: 5, end: 10 });
    await b.markClip('k', 'C:\Lib\s.wav', { start: 1, end: 2 });
    assert.deepEqual(f.log, [
        ['ImportMedia', 'Master', 'C:\Lib\s.wav'],
        ['MarkInOut', 'C:\Lib\s.wav', 150, 299],
        ['MarkInOut', 'C:\Lib\s.wav', 30, 59],
    ]);
    await b.clearMarks('k');
    await b.clearMarks('k');
    assert.deepEqual(f.log.slice(3), [['ClearMarkInOut', 'C:\Lib\s.wav']]);
});

test('markClip: two calls reuse a full source already in another bin', async () => {
    const f = fakeResolve({ clips: ['C:\Lib\s.wav'], clipFps: 30 });
    const open = { name: 'Open', clips: [], GetName: async () => 'Open', GetClipList: async () => open.clips, GetSubFolderList: async () => [] };
    const pool = await (await (await f.wi.GetResolve()).GetProjectManager().then(m => m.GetCurrentProject())).GetMediaPool();
    await pool.SetCurrentFolder(open);
    const b = new ResolveBridge(f.wi, 'id');
    const part = { start: 0, end: 1 };
    await Promise.all([b.markClip('k', 'C:\Lib\s.wav', part), b.markClip('k', 'c:\lib\S.WAV', part)]);
    assert.deepEqual(f.log.filter(l => l[0] === 'ImportMedia'), []);
});

test('marked drag cancels safely, restores the original split Marks and leaves later edits alone', async () => {
    const f = fakeResolve({ clips: ['a.mp4'] });
    const item = f.root.clips[0], b = new ResolveBridge(f.wi, 'id');
    await item.SetMarkInOut(2, 7, 'video');
    await item.SetMarkInOut(3, 8, 'audio');
    const saved = await item.GetMarkInOut();
    const drag = yes => b.markClip('k', 'a.mp4', { start: 0.5, end: 1 }, async () => yes);
    assert.ok((await drag(false)).cancelled);
    await b.clearMarks('k');
    assert.deepEqual(await item.GetMarkInOut(), saved);
    await drag(true);
    assert.deepEqual((await item.GetMarkInOut()).video, { in: 12, out: 23 });
    await b.clearMarks('k');
    assert.deepEqual(await item.GetMarkInOut(), saved);
    await drag(true);
    await item.SetMarkInOut(50, 80);
    await b.clearMarks('k');
    assert.deepEqual((await item.GetMarkInOut()).video, { in: 50, out: 80 });
});

test('unreadable Marks or edits during consent block a write', async () => {
    const f = fakeResolve({ clips: ['a.mp4'] });
    const item = f.root.clips[0], b = new ResolveBridge(f.wi, 'id');
    await item.SetMarkInOut(2, 7);
    const part = { start: 1, end: 2 };
    await assert.rejects(b.markClip('k', 'a.mp4', part, async () => item.SetMarkInOut(8, 11)), /changed/i);
    assert.deepEqual((await item.GetMarkInOut()).video, { in: 8, out: 11 });
    item.GetMarkInOut = async () => null;
    await assert.rejects(b.importOnly('a.mp4', 'video', { part }), /marks/i);
    assert.equal(f.log.length, 2);
});

test('importing temporary drag Marks needs consent to make a saved replacement permanent', async () => {
    const f = fakeResolve({ clips: ['a.mp4'] });
    const item = f.root.clips[0], b = new ResolveBridge(f.wi, 'id');
    const part = { start: 1, end: 2 };
    await item.SetMarkInOut(2, 7);
    await b.markClip('k', 'a.mp4', part, async () => true);
    assert.ok((await b.importOnly('a.mp4', 'video', { part, confirm: async () => false })).cancelled);
    await b.clearMarks('k');
    assert.deepEqual((await item.GetMarkInOut()).video, { in: 2, out: 7 });
    await b.markClip('k', 'a.mp4', part, async () => true);
    assert.ok((await b.importOnly('a.mp4', 'video', { part, confirm: async () => true })).marked);
    await b.clearMarks('k');
    assert.deepEqual((await item.GetMarkInOut()).video, { in: 24, out: 47 });
});

test('playhead stays put when it should not move, though Resolve moves it on append', async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    const first = await b.addToTimeline('C:\Lib\v.mp4', 'video', 10, { movePlayhead: false });
    assert.equal(f.tl.playhead, '01:00:10:00');
    // So the next clip stacks on the next free track at the same spot.
    const second = await b.addToTimeline('C:\Lib\w.mp4', 'video', 10, { movePlayhead: false });
    assert.deepEqual([first.track, second.track], [1, 2]);
});

// Synchronous graph handles on the promise-based fake Resolve bridge.
async function fusionGraph(selected = false) {
    const f = fakeResolve({ clips: ['C:/Lib/a.mp4'] });
    const clip = f.root.clips[0];
    clip.GetMediaId = () => 'pool-id';
    const host = await f.wi.GetResolve();
    const bridge = new ResolveBridge(f.wi, 'id');
    const nodes = [], undo = [];
    function input(id, source) {
        return {
            GetAttrs: () => ({ INPS_ID: id }),
            GetConnectedOutput: () => source,
            ConnectTo(output) { source = output; return true; },
        };
    }
    function tool(name) {
        const values = {};
        const inputs = [input('Background'), input('Foreground')];
        const output = {
            GetAttrs: () => ({ OUTS_DataType: 'Image', OUTS_ID: 'Output' }),
            GetTool: () => node,
            GetConnectedInputs: () => ({}),
        };
        const node = {
            name, values, output, inputs,
            GetAttrs: () => ({ TOOLS_Name: name }),
            SetInput(k, v) { values[k] = v; },
            GetInput: k => values[k],
            FindMainOutput: () => output,
            FindMainInput: i => inputs[i - 1],
            Delete() { nodes.splice(nodes.indexOf(node), 1); },
        };
        return node;
    }
    const base = tool('Background1');
    const sinks = [input('Input', base.output), input('EffectMask', base.output)];
    base.output.GetConnectedInputs = () => ({ 1: sinks[0], 2: sinks[1] });
    const comp = {
        active: selected ? base : null, locked: false,
        GetAttrs: () => ({ COMPS_Name: 'Composition2' }),
        GetToolList: () => comp.active ? { 1: comp.active } : {},
        SetActiveTool(t) { comp.active = t; },
        Lock() { comp.locked = true; }, Unlock() { comp.locked = false; },
        StartUndo(label) { undo.push(label); }, EndUndo(keep) { undo.push(keep); },
        AddTool(id, defaults, x, y, connect, merge) {
            assert.deepEqual([comp.locked, comp.active, connect, merge], [true, null, false, false]);
            const node = tool(id + '1');
            nodes.push(node);
            comp.active = node;
            return node;
        },
    };
    const state = { comp, page: 'fusion', itemId: 'item-1' };
    host.GetCurrentPage = () => state.page;
    host.Fusion = () => ({ GetCurrentComp: () => state.comp });
    f.tl.GetCurrentVideoItem = () => ({
        GetUniqueId: () => state.itemId,
        GetFusionCompByIndex() { throw new Error('Wrong composition'); },
    });
    return { ...f, clip, bridge, base, sinks, comp, nodes, undo, state };
}

test('Fusion binds standalone MediaIn to the full Pool source in the active composition', async () => {
    const f = await fusionGraph();
    await f.clip.SetMarkInOut(2, 7);
    const h = timelineHandler(f.bridge, { full: true, partOnly: true });
    const r = await h.add('clip', { part: { start: 1, end: 3 } });
    assert.equal(r.fusion, 'MediaIn1');
    assert.equal(r.imported, false);
    assert.deepEqual(f.nodes.map(n => n.values), [{ MediaSource: 'MediaPool', MediaID: 'pool-id' }]);
    assert.deepEqual(f.log, [['MarkInOut', 'C:/Lib/a.mp4', 2, 7]]);
    assert.deepEqual(f.undo, ['Add stock clip', true]);
    assert.equal(f.comp.locked, false);
});

test('Fusion binds a newly imported still by Media ID and retries without another import', async () => {
    const f = await fusionGraph();
    const file = 'C:/Lib/new.png';
    const importMedia = f.pool.ImportMedia;
    let id = '';
    f.pool.ImportMedia = async paths => {
        const clips = await importMedia(paths);
        clips[0].GetMediaId = () => id;
        return clips;
    };
    await assert.rejects(f.bridge.addToTimeline(file, 'image', 5), /Media Pool/);
    assert.deepEqual(f.undo, []);
    id = 'still-id';
    await f.bridge.addToTimeline(file, 'image', 5);
    assert.equal(f.nodes[0].values.MediaID, id);
    assert.equal(f.log.filter(([op]) => op === 'ImportMedia').length, 1);
    assert.ok(!f.log.some(([op]) => op === 'Append'));
});

test('Fusion puts MediaIn over the selected output and routes every existing consumer through Merge', async () => {
    const f = await fusionGraph(true);
    // The host can return a different wrapper for the same port.
    const source = f.sinks[0].GetConnectedOutput;
    f.sinks[0].GetConnectedOutput = () => ({ ...source() });
    await f.bridge.addToTimeline(f.clip.path, 'video', 10);
    assert.deepEqual(f.nodes.map(n => n.name), ['MediaIn1', 'Merge1']);
    const [media, merge] = f.nodes;
    assert.equal(merge.inputs[0].GetConnectedOutput(), f.base.output);
    assert.equal(merge.inputs[1].GetConnectedOutput(), media.output);
    for (const sink of f.sinks) assert.equal(sink.GetConnectedOutput().GetTool(), merge);
    assert.deepEqual(f.undo, ['Add stock clip', true]);
    assert.equal(f.comp.locked, false);
    assert.deepEqual(f.log, []);
});

test('Fusion refuses inaccessible comps and ambiguous or non-image selections before importing', async () => {
    for (const change of [
        f => { f.state.comp = null; },
        f => { f.comp.Unlock = undefined; },
        f => { f.comp.IsLocked = () => true; },
        f => { f.comp.GetToolList = () => null; },
        f => { f.comp.GetToolList = () => [f.base, f.base]; },
        f => { f.base.FindMainOutput = () => null; },
        f => { f.base.output.GetAttrs = () => ({ OUTS_DataType: 'DataType3D' }); },
        f => { f.base.output.GetConnectedInputs = () => null; },
    ]) {
        const f = await fusionGraph(true);
        change(f);
        await assert.rejects(f.bridge.addToTimeline('C:/Lib/new.png', 'image', 5), /Fusion/);
        assert.deepEqual([...f.log, ...f.undo], []);
    }
});

test('Fusion restores the graph on failed binding, readback or partial downstream rewiring', async () => {
    for (const fault of ['refuse', 'ignore', 'disconnect', 'throw']) {
        const f = await fusionGraph(true);
        const add = f.comp.AddTool;
        f.comp.AddTool = (...args) => {
            const node = add(...args);
            if (fault === 'refuse') node.SetInput = () => false;
            if (fault === 'ignore') node.GetInput = () => '';
            return node;
        };
        const connect = f.sinks[1].ConnectTo;
        f.sinks[1].ConnectTo = output => {
            if (output === f.base.output) return connect(output);
            if (fault === 'disconnect') return true; // silent no-op
            connect(output);
            throw new Error('Host lost connection');
        };
        await assert.rejects(f.bridge.addToTimeline(f.clip.path, 'video', 10), /Fusion|Host lost connection/);
        for (const sink of f.sinks) assert.equal(sink.GetConnectedOutput(), f.base.output);
        assert.deepEqual(f.nodes, []);
        assert.equal(f.comp.active, f.base);
        assert.equal(f.comp.locked, false);
        assert.deepEqual(f.undo, ['Add stock clip', false]);
        assert.deepEqual(f.log, []);
    }
});

test('Fusion keeps an undo step and warns if the host refuses rollback', async () => {
    const f = await fusionGraph(true);
    f.sinks[1].ConnectTo = () => false;
    await assert.rejects(f.bridge.addToTimeline(f.clip.path, 'video', 10), /undo Add stock clip/);
    assert.equal(f.sinks[0].GetConnectedOutput(), f.base.output);
    assert.equal(f.comp.locked, false);
    assert.deepEqual(f.undo, ['Add stock clip', true]);
});

test('Fusion rejects a page, clip or composition switch during download without a fallback write', async () => {
    for (const transfer of [
        f => { f.state.page = 'edit'; },
        f => { f.state.itemId = 'item-2'; },
        f => { f.state.comp = { ...f.comp, GetAttrs: () => ({ COMPS_Name: 'Composition3' }) }; },
    ]) {
        const f = await fusionGraph();
        const h = timelineHandler(f.bridge, { transfer: () => transfer(f) });
        await assert.rejects(h.add('clip'), /Fusion/);
        assert.deepEqual([...f.log, ...f.undo, ...h.usage], []);
    }
});

test('Fusion leaves a selection changed just before locking untouched', async () => {
    const f = await fusionGraph(true);
    f.comp.Lock = () => { f.comp.locked = true; f.comp.active = null; };
    await assert.rejects(f.bridge.addToTimeline(f.clip.path, 'video', 10), /selection changed/);
    assert.equal(f.comp.locked, false);
    assert.equal(f.comp.active, null);
    assert.deepEqual([...f.undo, ...f.nodes, ...f.log], []);
});

test('Fusion unwinds a partial edit before reporting a changed Timeline', async () => {
    const f = await fusionGraph(true);
    const add = f.comp.AddTool;
    f.comp.AddTool = (...args) => {
        f.tl.GetUniqueId = () => 't2';
        return add(...args);
    };
    const r = await f.bridge.addToTimeline(f.clip.path, 'video', 10);
    assert.equal(r.destinationChanged.timelineId, 't2');
    assert.deepEqual([...f.nodes, ...f.log], []);
    assert.deepEqual(f.undo, ['Add stock clip', false]);
    assert.equal(f.comp.locked, false);
});

test('Fusion leaves sound and audio-only video on the Timeline even without an open comp', async () => {
    const f = fakeResolve();
    (await f.wi.GetResolve()).GetCurrentPage = async () => 'fusion';
    const b = new ResolveBridge(f.wi, 'id');
    await b.addToTimeline('C:/Lib/a.wav', 'audio', 5);
    await b.addToTimeline('C:/Lib/a.mp4', 'video', 5, { media: 'audio' });
    assert.deepEqual(f.log.filter(([op]) => op === 'Append').map(([, info]) => info.mediaType), [2, 2]);
});

test('a sound is normalized by Resolve on the timeline, not by a copy on disk', async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    const r = await b.addToTimeline('C:\Lib\s.mp3', 'audio', 1, { normalize: { mode: 'loudness', target: -16 } });
    assert.equal(r.normalized, true);
    assert.deepEqual(f.log.find(l => l[0] === 'Normalize'), ['Normalize', 1, { normalizationMode: 'ITU-R BS.1770-4', targetLoudness: -16, setLevelMode: 'independent' }]);
    await b.addToTimeline('C:\Lib\p.mp3', 'audio', 1, { normalize: { mode: 'peak', target: -1 } });
    assert.equal(f.log.filter(l => l[0] === 'Normalize')[1][2].normalizationMode, 'Sample Peak Program');
    await b.addToTimeline('C:\Lib\off.mp3', 'audio', 1);
    assert.equal(f.log.filter(l => l[0] === 'Normalize').length, 2, 'setting off: no normalizing');
});

test("a video's linked sound is normalized; silent and picture-only videos are left alone", async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    const normalize = { mode: 'peak', target: -1 };
    const count = () => f.log.filter(l => l[0] === 'Normalize').length;
    assert.equal((await b.addToTimeline('C:/Lib/v.mp4', 'video', 1, { normalize })).normalized, true);
    await b.addToTimeline('C:/Lib/v.mp4', 'video', 1, { normalize, media: 'audio' });
    assert.equal(count(), 2);
    await b.addToTimeline('C:/Lib/v.mp4', 'video', 1, { normalize, media: 'video' });
    await b.addToTimeline('C:/Lib/silent.mp4', 'video', 1, { normalize });
    assert.equal(count(), 2);
});

test('a new clip gets its color in the Media Pool and on the timeline, with its linked sound', async () => {
    const f = fakeResolve({ clips: ['C:/Lib/old.mp4'] });
    const b = new ResolveBridge(f.wi, 'id');
    const colors = () => f.log.splice(0).filter(l => l[0] === 'Color').map(l => l.slice(1));
    await b.addToTimeline('C:/Lib/v.mp4', 'video', 1, { color: 'Teal' });
    assert.deepEqual(colors(), [['C:/Lib/v.mp4', 'Teal'], ['video', 'Teal'], ['linked sound', 'Teal']]);
    await b.importOnly('C:/Lib/s.mp3', 'audio', { color: 'Yellow' });
    assert.deepEqual(colors(), [['C:/Lib/s.mp3', 'Yellow']]);
    await b.markClip('drag', 'C:/Lib/d.mp4', { start: 0, end: 1 }, null, 'Lime');
    assert.deepEqual(colors(), [['C:/Lib/d.mp4', 'Lime']]);
    await b.addClips([{ path: 'C:/Lib/r.mp4', bin: 'V', start: 0, length: 1, color: 'Pink' }], { audio: true });
    assert.deepEqual(colors(), [['C:/Lib/r.mp4', 'Pink'], ['video', 'Pink'], ['linked sound', 'Pink']]);
    // A clip the project already has is not recolored in the Media Pool.
    await b.importOnly('C:/Lib/old.mp4', 'video', { color: 'Teal' });
    await b.addToTimeline('C:/Lib/none.mp4', 'video', 1);
    assert.deepEqual(colors(), []);
});

test('a clip color Resolve refuses never fails the Add', async () => {
    const f = fakeResolve();
    const append = f.pool.AppendToTimeline;
    f.pool.AppendToTimeline = async infos => (await append(infos)).map(item => ({ ...item, SetClipColor: async () => { throw new Error('refused'); } }));
    const r = await new ResolveBridge(f.wi, 'id').addToTimeline('C:/Lib/s.mp3', 'audio', 1, { color: 'Yellow' });
    assert.equal(r.track, 1);
});

test('music, sounds and videos each use their own normalize setting', () => {
    const { timelineNormalize } = require('../plugin/core/normalize');
    const values = { normalizeMusic: 'loudness', normalizeSounds: 'peak', normalizeVideo: 'off' };
    const of = group => timelineNormalize({ get: k => values[k] }, group);
    assert.deepEqual(of('music'), { mode: 'loudness', target: -16 });
    assert.deepEqual(of('sfx'), { mode: 'peak', target: -1 });
    assert.equal(of('video'), null);
    assert.equal(of('image'), null);
});

test('two imports of the same file started together import it once', async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    const [a, c] = await Promise.all([b.importOnly('C:\Lib\a.mp4', 'video'), b.importOnly('C:\Lib\a.mp4', 'video')]);
    assert.equal(f.log.filter(l => l[0] === 'ImportMedia').length, 1);
    assert.deepEqual([a.imported, c.imported].sort(), [false, true]);
});

test('a failed import puts the open Media Pool bin back', async () => {
    const f = fakeResolve();
    const b = new ResolveBridge(f.wi, 'id');
    const open = await f.pool.GetCurrentFolder();
    f.pool.ImportMedia = async () => { throw new Error('import failed'); };
    await assert.rejects(b.importOnly('C:\Lib\a.mp4', 'video'), /import failed/);
    assert.equal(await f.pool.GetCurrentFolder(), open);
});

// A pool that refuses clips deleted from it, as Resolve does.
function deletable(f) {
    const append = f.pool.AppendToTimeline;
    f.pool.AppendToTimeline = async infos => {
        const there = await f.pool.GetRootFolder();
        const all = [...there.clips, ...there.subs.flatMap(s => [...s.clips, ...s.subs.flatMap(t => t.clips)])];
        if (infos.every(i => all.includes(i.mediaPoolItem))) return append(infos);
        f.log.push(['Refused']);
        throw new Error('AppendToTimeline: Error response (errorStr:Invalid items to append for timeline) (errorCode:2)');
    };
    const gone = async () => { throw new Error('Execute: GetClipProperty: Error response (errorStr:Item does not exist) (errorCode:6)'); };
    const wipe = async folder => { for (const c of folder.clips) c.GetClipProperty = gone; folder.clips.length = 0; for (const s of folder.subs) await wipe(s); };
    return () => wipe(f.root);
}

test('a clip deleted from the Media Pool is imported again and placed once', async () => {
    const f = fakeResolve(), empty = deletable(f), b = new ResolveBridge(f.wi, 'id');
    await b.addToTimeline('C:\\Lib\\a.mp4', 'video', 10);
    await empty();
    f.log.length = 0;
    const r = await b.addToTimeline('C:\\Lib\\a.mp4', 'video', 10);
    assert.equal(r.imported, true);
    assert.deepEqual(f.log.map(l => l[0]).filter(n => /Append|Refused|Import/.test(n)), ['ImportMedia', 'Append']);
    await empty();
    f.log.length = 0;
    const many = await b.addClips([{ path: 'C:\\Lib\\a.mp4', bin: 'Videos', start: 0, length: 2 }]);
    assert.equal(many.placed, 1);
    assert.deepEqual(f.log.map(l => l[0]).filter(n => /Append|Refused|Import/.test(n)), ['ImportMedia', 'Append']);
});

test('a clip deleted from the Media Pool: a marked part and Media Pool only import it again too', async () => {
    const f = fakeResolve(), empty = deletable(f), b = new ResolveBridge(f.wi, 'id');
    await b.addToTimeline('C:\\Lib\\a.mp4', 'video', 10);
    await empty();
    assert.equal((await b.addToTimeline('C:\\Lib\\a.mp4', 'video', 10, { part: { start: 1, end: 3 } })).imported, true);
    await empty();
    assert.equal((await b.importOnly('C:\\Lib\\a.mp4', 'video')).imported, true);
    assert.equal((await b.importOnly('C:\\Lib\\a.mp4', 'video')).imported, false, 'still there: reused');
});

test('a refused placement is reported and never retried', async () => {
    const f = fakeResolve(), b = new ResolveBridge(f.wi, 'id');
    let appends = 0;
    f.pool.AppendToTimeline = async () => { appends++; return [null]; };
    await assert.rejects(b.addToTimeline('C:\\Lib\\a.mp4', 'video', 10), /refused/);
    assert.equal(appends, 1);
    await assert.rejects(b.addToTimeline('C:\\Lib\\a.mp4', 'video', 10), /refused/);
    assert.equal(appends, 2);
});
