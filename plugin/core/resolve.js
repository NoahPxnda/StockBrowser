// Everything that talks to DaVinci Resolve. Works with both the sync and the
// promise flavour of WorkflowIntegration.node because every call is awaited.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { fileURLToPath } = require('url');
const { isDeepStrictEqual } = require('util');
const { fusionTarget, checkFusionComp, addFusionNode } = require('./fusion');

// Where imports go in the Media Pool, per type (Settings -> Where files go -> Media Pool bins).
// A path like "Stock Library/Videos" is made when it's missing; '' = the bin open in the Media Pool.
const DEFAULT_BINS = { video: 'Stock Library/Videos', sfx: 'Stock Library/Sounds', music: 'Stock Library/Music', image: 'Stock Library/Images', gif: 'Stock Library/GIFs' };
const STILL_SECONDS = 5; // Resolve's default still duration, used to find a free track
const POOL_REFRESH_MS = 60000; // how often the Media Pool map is refreshed in the background

// Media files named by Loader / MediaIn tools of a Fusion comp. TOOLST_Clip_Name is a Lua table
// ({1: path}), which arrives as an object or an array.
async function compFiles(comp) {
    const out = [];
    const tools = comp && comp.GetToolList ? await comp.GetToolList(false) : null;
    for (const tool of tools ? Object.values(tools) : []) {
        const name = tool && tool.GetAttrs ? (await tool.GetAttrs() || {}).TOOLST_Clip_Name : null;
        for (const p of name && typeof name === 'object' ? Object.values(name) : [name]) if (typeof p === 'string' && p) out.push(p);
    }
    return out;
}

// File paths from an OTIO timeline export (Resolve 21 writes plain paths in `target_url`, compound
// clip contents included; the FCP7 XML export leaves compound contents out).
function otioFiles(text) {
    const out = [];
    const walk = v => {
        if (Array.isArray(v)) return v.forEach(walk);
        if (!v || typeof v !== 'object') return;
        for (const [k, x] of Object.entries(v)) {
            if (k !== 'target_url') { walk(x); continue; }
            if (typeof x !== 'string' || !x) continue;
            try { out.push(/^file:/i.test(x) ? fileURLToPath(x.replace(/^file:\/\/localhost\//i, 'file:///')) : x); } catch { /* not a usable URL */ }
        }
    };
    walk(JSON.parse(text));
    return out;
}

// "01:00:10:12" (or ";" for drop frame) -> frame number at `fps`.
function timecodeToFrames(tc, fps) {
    const m = /^(\d+)[:;](\d+)[:;](\d+)[:;](\d+)$/.exec((tc || '').trim());
    if (!m) return null;
    const [h, mi, s, f] = m.slice(1).map(Number);
    const base = Math.round(fps);
    let frames = ((h * 60 + mi) * 60 + s) * base + f;
    if (/;/.test(tc) && (base === 30 || base === 60)) {
        const drop = base === 30 ? 2 : 4;
        const totalMinutes = h * 60 + mi;
        frames -= drop * (totalMinutes - Math.floor(totalMinutes / 10));
    }
    return frames;
}

// `drop`: write drop-frame timecode (";"), the inverse of timecodeToFrames, for 29.97/59.94 timelines.
function framesToTimecode(frames, fps, drop = false) {
    const base = Math.round(fps);
    if (drop && (base === 30 || base === 60)) {
        const d = base === 30 ? 2 : 4, perMin = base * 60 - d, per10 = base * 600 - d * 9;
        const m = frames % per10;
        frames += d * 9 * Math.floor(frames / per10) + (m > d ? d * Math.floor((m - d) / perMin) : 0);
    } else drop = false;
    const f = frames % base;
    const s = Math.floor(frames / base);
    const pad = n => String(n).padStart(2, '0');
    return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}${drop ? ';' : ':'}${pad(f)}`;
}

// Names can repeat or change. Older hosts may expose the ID only through the Timeline's pool item.
async function timelineId(tl) {
    if (!tl) return null;
    try {
        const id = await tl.GetUniqueId?.();
        if (id) return id;
    } catch { /* try the Media Pool item */ }
    try {
        const item = await tl.GetMediaPoolItem?.();
        return await item?.GetUniqueId?.() || undefined;
    } catch { return undefined; } // allow status reads, block writes
}

async function describeTarget({ project, tl, projectId, timelineId, resolve }, fusionKey) {
    // Keep status and audio available when Fusion is inaccessible. A visual Add
    // must verify the same destination after the file transfer.
    if (fusionKey === undefined) fusionKey = await fusionTarget(resolve, tl).then(t => t.key, () => false);
    return { connected: true, project: await project.GetName(), projectId, timeline: tl ? await tl.GetName() : null, timelineId, fusionKey };
}

class DestinationChanged extends Error {
    constructor(destination) {
        super('The Resolve destination changed.');
        this.destination = destination;
    }
}

function reportDestinationChange(error) {
    if (error instanceof DestinationChanged) return { destinationChanged: error.destination };
    throw error;
}

// Resolve reports video and audio independently. A single In or Out is a saved Mark too.
async function readMarks(item) {
    const raw = await item.GetMarkInOut?.();
    const valid = value => value && typeof value === 'object' && !Array.isArray(value);
    const error = new Error('Cannot read saved Media Pool Marks. Check them in Resolve and try again.');
    if (!valid(raw)) throw error;
    const marks = {};
    for (const [type, range] of Object.entries(raw)) {
        if (!['video', 'audio'].includes(type) || !valid(range)) throw error;
        for (const [key, frame] of Object.entries(range)) {
            if (!['in', 'out'].includes(key) || !Number.isInteger(frame)) throw error;
            (marks[type] ||= {})[key] = frame;
        }
    }
    return marks;
}

function matchesRange(marks, start, end) {
    const ranges = Object.values(marks);
    return ranges.length > 0 && ranges.every(r => r.in === start && r.out === end);
}

class ResolveBridge {
    // `wi` is the WorkflowIntegration module (or a fake in tests).
    constructor(wi, pluginId) {
        this.wi = wi;
        this.pluginId = pluginId;
        this.resolve = null;
        this.pathCache = null; // { projectId, at, map: lowercased path -> MediaPoolItem }
        this.marked = new Map(); // Media Pool item -> temporary drag Marks and the ranges they replaced
        this.queue = Promise.resolve();
    }

    // Uses Resolve's promise API when it has one: the plain one blocks the whole panel while
    // Resolve answers (seconds for a big Media Pool), the promise one doesn't.
    connect() {
        if (this.resolve) return Promise.resolve(this.resolve);
        if (!this.wi) return Promise.resolve(null);
        if (!this.connecting) {
            this.connecting = (async () => {
                try {
                    const promises = !!(this.wi.InitializePromise && this.wi.GetResolvePromise);
                    const ok = promises ? await this.wi.InitializePromise(this.pluginId) : await this.wi.Initialize(this.pluginId);
                    if (!ok) return null;
                    this.resolve = promises ? await this.wi.GetResolvePromise() : await this.wi.GetResolve();
                } catch {
                    this.resolve = null;
                }
                return this.resolve;
            })().then(r => { this.refused = !r; return r; }).finally(() => { this.connecting = null; });
        }
        return this.connecting;
    }

    async project(manager) {
        const pm = manager || await (await this.connect())?.GetProjectManager();
        return pm ? await pm.GetCurrentProject() : null;
    }

    async currentTarget(manager) {
        const project = await this.project(manager).catch(() => null);
        if (!project) return null;
        const tl = await project.GetCurrentTimeline();
        return { resolve: this.resolve, project, tl, projectId: await project.GetUniqueId(), timelineId: await timelineId(tl) };
    }

    async status() {
        const target = await this.currentTarget();
        return target ? describeTarget(target) : { connected: !!this.resolve, project: null, timeline: null };
    }

    async checkTarget(expected, manager) {
        const target = await this.currentTarget(manager);
        if (!target) throw new Error('No project is open in Resolve.');
        if (!target.projectId || target.timelineId === undefined) throw new Error('Cannot verify the Resolve destination. Check the open project and timeline, then try again.');
        if (expected && (expected.projectId !== target.projectId || expected.timelineId !== target.timelineId)) {
            throw new DestinationChanged(await describeTarget(target));
        }
        return target;
    }

    // Map of every file in the current project's Media Pool. Walking a big project (thousands of
    // clips) through the plugin bridge takes seconds, so the map is kept per project and only
    // refreshed in the background; searches never wait for it.
    async walkPool(project) {
        return new Map((await this.poolFiles(project)).map(c => [path.normalize(c.path).toLowerCase(), c.clip]));
    }

    // Every Media Pool clip with its file path, uncached (the health check wants the live state).
    async poolFiles(known) {
        const project = known || await this.project();
        if (!project) throw new Error('No current project.');
        const out = [];
        const walk = async folder => {
            for (const clip of await folder.GetClipList()) {
                const p = await clip.GetClipProperty('File Path');
                if (typeof p !== 'string') throw new Error('Could not read Media Pool clip path.');
                if (p) out.push({ clip, path: p });
            }
            for (const sub of await folder.GetSubFolderList()) await walk(sub);
        };
        await walk(await (await project.GetMediaPool()).GetRootFolder());
        return out;
    }

    // One scripting call (= one undo step) for all clips that now live in `folder`.
    async relinkPool(paths, folder) {
        const want = new Set(paths.map(p => path.normalize(p).toLowerCase()));
        const project = await this.project();
        const clips = (await this.poolFiles(project)).filter(c => want.has(path.normalize(c.path).toLowerCase())).map(c => c.clip);
        if (!clips.length) return 0;
        return (await (await project.GetMediaPool()).RelinkClips(clips, folder)) ? clips.length : 0;
    }

    // The cached map right away (null while the first walk runs); a stale one triggers a refresh.
    // onFresh() is called when a new walk finishes, so badges can be updated then.
    async poolMap({ onFresh, project: known, wait = false } = {}) {
        const project = known || (await this.project());
        if (!project) return null;
        const projectId = await project.GetUniqueId();
        // An Add must never reuse the previous project's clip while its background walk finishes.
        if (wait && this.walking && this.walkingProjectId !== projectId) await this.walking;
        const c = this.pathCache && this.pathCache.projectId === projectId ? this.pathCache : null;
        const stale = !c || Date.now() - c.at > POOL_REFRESH_MS;
        if (stale && !this.walking) {
            this.walkingProjectId = projectId;
            this.walking = this.walkPool(project)
                .then(map => { this.pathCache = { projectId, at: Date.now(), map }; if (onFresh) onFresh(); return map; })
                .catch(() => null)
                .finally(() => { this.walking = null; });
        }
        if (c) return c.map;
        return wait && this.walkingProjectId === projectId ? this.walking : null;
    }

    // Which of these files are already in this project, from the cached map (never waits).
    async inProject(filePaths, opts) {
        if (this.refused && !this.resolve) return []; // Resolve did not answer last time: the status poll retries, badges do not wait
        const map = await this.poolMap(opts).catch(() => null);
        if (!map) return [];
        return filePaths.filter(p => map.has(path.normalize(p).toLowerCase()));
    }

    // The map for using these files' clips. One deleted from the Media Pool since the last walk: the pool is read again.
    async livePool(project, keys) {
        const map = await this.poolMap({ project, wait: true });
        for (const key of keys) {
            if (!map?.has(key) || await clipExists(map.get(key))) continue;
            if (this.walking) await this.walking;
            this.pathCache = { projectId: await project.GetUniqueId(), at: Date.now(), map: await this.walkPool(project) };
            return this.pathCache.map;
        }
        return map;
    }

    // The bin a path names ("Stock Library/Videos"), made where missing. '' = the bin open right now.
    async binAt(pool, binPath, check) {
        const parts = String(binPath || '').split(/[\\/]+/).map(x => x.trim()).filter(Boolean);
        if (!parts.length) return (await pool.GetCurrentFolder()) || pool.GetRootFolder();
        let folder = await pool.GetRootFolder();
        for (const name of parts) {
            const child = await childFolder(folder, name);
            if (!child) await check?.();
            folder = child || (await pool.AddSubFolder(folder, name)) || folder;
        }
        return folder;
    }

    // The Media Pool clip for this file: the existing one if the project has it (wherever it is),
    // otherwise a new import into `binPath`.
    async mediaPoolItem(filePath, kind, binPath = DEFAULT_BINS[kind === 'audio' ? 'sfx' : kind] || DEFAULT_BINS.video, known = null, check = null, color = '') {
        const project = known || (await this.project());
        if (!project) throw new Error('No project is open in Resolve.');
        const key = path.normalize(filePath).toLowerCase();
        const map = await this.livePool(project, [key]);
        const existing = map && map.get(key);
        if (existing) return { item: existing, imported: false };

        const pool = await project.GetMediaPool();
        const bin = await this.binAt(pool, binPath, check);
        // The map can be a minute old: check the target bin right now before importing a second copy.
        const there = await clipIn(bin, key);
        if (there) {
            if (map) map.set(key, there);
            return { item: there, imported: false };
        }
        const before = await pool.GetCurrentFolder();
        await check?.();
        await pool.SetCurrentFolder(bin);
        let items;
        try {
            await check?.();
            items = await pool.ImportMedia([filePath]);
        } finally {
            if (before) {
                await check?.();
                await pool.SetCurrentFolder(before);
            }
        }
        const item = items && items[0];
        if (!item) throw new Error('Resolve could not import the file.');
        await colorClip(item, color);
        if (map) map.set(key, item);
        return { item, imported: true };
    }

    // Only explicit import and drag use source Marks. Timeline placement uses sourceFrames directly.
    async setPoolMarks(item, target, part, confirm, dragId = null) {
        const fps = await frameRate(target.tl || {}, target.project);
        const { startFrame, endFrame } = await sourceFrames(item, part, fps);
        const last = endFrame - 1; // Media Pool Out is inclusive
        const before = await readMarks(item);
        const uid = await item.GetUniqueId?.();
        const key = uid ? JSON.stringify([target.projectId, uid]) : item;
        const previous = this.marked.get(key);
        const owned = previous && isDeepStrictEqual(previous.written, before);
        if (!owned) this.marked.delete(key);
        const same = matchesRange(before, startFrame, last);
        const saved = owned ? previous.saved : before;
        const partial = Object.values(saved).some(r => r.in == null || r.out == null);
        const replacesSaved = Object.keys(saved).length && !matchesRange(saved, startFrame, last);
        if (replacesSaved && (!owned || dragId === null)) {
            if (!await confirm?.({ startFrame, last, partial, drag: dragId !== null })) return { cancelled: true };
            if (!isDeepStrictEqual(await readMarks(item), before)) throw new Error('Media Pool Marks changed. Try again.');
        }
        await this.checkTarget(target);
        if (same) {
            if (dragId === null) this.marked.delete(key); // an explicit import keeps these Marks
            return { marked: true };
        }
        if (!await item.SetMarkInOut(startFrame, last)) return { marked: false };
        this.marked.delete(key);
        // Resolve can only restore complete pairs. A confirmed replacement of a single endpoint stays saved.
        if (dragId !== null && !partial) {
            const written = await readMarks(item);
            if (!matchesRange(written, startFrame, last)) throw new Error('Could not verify the new Media Pool Marks.');
            this.marked.set(key, { id: dragId, item, projectId: target.projectId, saved, written });
        }
        return { marked: true };
    }

    // Reuse a project clip across selections. Only new files go into the open bin.
    markClip(id, filePath, part, confirm, color) {
        return this.inTurn(async () => {
            const target = await this.checkTarget();
            const { item } = await this.mediaPoolItem(filePath, null, '', target.project, () => this.checkTarget(target), color);
            const result = await this.setPoolMarks(item, target, part, confirm, id);
            if (result.marked === false) throw new Error('Resolve could not set the In/Out marks.');
            return result;
        });
    }

    // Restore only our own unchanged drag Marks, never edits made subsequently in Resolve.
    clearMarks(id) {
        return this.inTurn(async () => {
            for (const [key, entry] of this.marked) {
                if (entry.id !== id) continue;
                const { item, saved, written, projectId } = entry;
                const target = await this.checkTarget();
                if (target.projectId !== projectId) continue;
                if (isDeepStrictEqual(await readMarks(item), written)) {
                    if (!Object.keys(saved).length) {
                        await this.checkTarget(target);
                        if (!await item.ClearMarkInOut()) throw new Error('Could not clear drag Marks.');
                    } else {
                        for (const type of Object.keys(written)) {
                            await this.checkTarget(target);
                            const r = saved[type];
                            const ok = r ? await item.SetMarkInOut(r.in, r.out, type) : await item.ClearMarkInOut(type);
                            if (!ok) throw new Error('Could not restore saved Media Pool Marks.');
                        }
                    }
                }
                this.marked.delete(key);
            }
        });
    }

    // Swap clip (core/swap.js, required late: it uses helpers of this file). The selection is read
    // outside the queue: it must not wait behind an Add.
    timelineSelection() {
        return require('./swap').timelineSelection(this);
    }

    swapClip(filePath, kind, opts) {
        return this.inTurn(() => require('./swap').swapClip(this, filePath, kind, opts).catch(reportDestinationChange));
    }

    removeOldSound() {
        return this.inTurn(() => require('./swap').removeOldSound(this));
    }

    swapBack() {
        return this.inTurn(() => require('./swap').swapBack(this));
    }

    inTurn(job) {
        const run = this.queue.then(async () => {
            const release = this.releasePlayhead; // set by a swap, see holdPlayhead in swap.js
            this.releasePlayhead = null;
            await release?.();
            return job();
        });
        this.queue = run.catch(() => {});
        return run;
    }

    // Every source file used on the current timeline, for credits: clips on video and audio
    // tracks, Loader/MediaIn nodes in Fusion comps (clips, titles, generators), nested timelines
    // and compound clips.
    // shortcut: Fusion comps on clips inside a compound clip are not reached (Resolve has no API
    // for compound contents; the OTIO export only lists media files). Effects-library Fusion
    // effects are not scanned either. Upgrade when Resolve exposes compound contents.
    async timelineFiles() {
        const project = await this.project();
        if (!project) throw new Error('No project is open in Resolve.');
        const tl = await project.GetCurrentTimeline();
        if (!tl) throw new Error('No timeline is open in Resolve.');
        const files = new Set();
        const ctx = { compound: false, timelines: new Map(), seen: new Set(), incomplete: false };
        // Media Pool item id -> timeline, to follow nested timeline clips.
        const count = project.GetTimelineCount ? (await project.GetTimelineCount()) || 0 : 0;
        for (let i = 1; i <= count; i++) {
            try {
                const other = await project.GetTimelineByIndex(i);
                const id = await (await other.GetMediaPoolItem()).GetUniqueId();
                ctx.timelines.set(id, other);
            } catch { ctx.incomplete = true; }
        }
        try { ctx.seen.add(await (await tl.GetMediaPoolItem()).GetUniqueId()); } catch { /* current timeline id unknown */ }
        await this.walkTimeline(tl, files, ctx);
        if (ctx.compound && tl.Export && this.resolve) {
            const tmp = path.join(os.tmpdir(), `stockbrowser-credits-${process.pid}.otio`);
            try {
                if (await tl.Export(tmp, this.resolve.EXPORT_OTIO, this.resolve.EXPORT_NONE)) {
                    for (const p of otioFiles(fs.readFileSync(tmp, 'utf8'))) files.add(p);
                } else ctx.incomplete = true;
            } catch { ctx.incomplete = true; }
            finally { try { fs.unlinkSync(tmp); } catch { /* no file written */ } }
        } else if (ctx.compound) ctx.incomplete = true;
        return { timeline: await tl.GetName(), files: [...files], incomplete: ctx.incomplete };
    }

    async walkTimeline(tl, files, ctx) {
        for (const type of ['video', 'audio']) {
            const count = await tl.GetTrackCount(type);
            if (!Number.isInteger(count) || count < 0) throw new Error(`Could not read the ${type} track count.`);
            for (let i = 1; i <= count; i++) {
                const items = await tl.GetItemListInTrack(type, i);
                if (!Array.isArray(items)) throw new Error(`Could not read ${type} track ${i}.`);
                for (const it of items) {
                    try {
                        const n = it.GetFusionCompCount ? (await it.GetFusionCompCount()) || 0 : 0;
                        for (let c = 1; c <= n; c++) for (const p of await compFiles(await it.GetFusionCompByIndex(c))) files.add(p);
                    } catch { ctx.incomplete = true; }
                    // Titles, generators, adjustment clips etc. have no media: Resolve answers
                    // "Item is not a media" with an error, so those are skipped.
                    try {
                        const mpi = it.GetMediaPoolItem ? await it.GetMediaPoolItem() : null;
                        if (!mpi) continue;
                        const p = await mpi.GetClipProperty('File Path');
                        if (p) { files.add(p); continue; }
                        if ((await mpi.GetClipProperty('Type')) === 'Compound') { ctx.compound = true; continue; }
                        const id = mpi.GetUniqueId ? await mpi.GetUniqueId() : null;
                        const nested = id && ctx.timelines.get(id);
                        if (nested && !ctx.seen.has(id)) {
                            ctx.seen.add(id);
                            await this.walkTimeline(nested, files, ctx);
                        }
                    } catch (error) {
                        if (!/item is not a media/i.test(error.message)) ctx.incomplete = true;
                    }
                }
            }
        }
    }

    // part: { start, end } in seconds: set as the clip's In / Out in the Media Pool (one undo step), so
    // dragging it from there or pressing Insert uses only that part.
    // Calls run one after another (with markClip and addToTimeline): two at once would import twice.
    importOnly(filePath, kind, { bin, part = null, status, confirm, color } = {}) {
        return this.inTurn(async () => {
            const target = await this.checkTarget(status);
            const { item, imported } = await this.mediaPoolItem(filePath, kind, bin, target.project, () => this.checkTarget(target), color);
            const result = part && kind !== 'image' && part.end > part.start
                ? await this.setPoolMarks(item, target, part, confirm) : { marked: false };
            return { imported, ...result };
        }).catch(reportDestinationChange);
    }

    // Puts the clip at the playhead on a track of its own (see clipTrack); keep: the tracks a sequence uses.
    // media (videos): 'av' picture and sound, linked (the sound is left out when the file has none),
    // 'video' picture only, 'audio' sound only.
    // part: { start, end } in seconds of the clip: only that part goes on the timeline (the whole file
    // stays in the Media Pool).
    // normalize: { mode: 'peak' | 'loudness', target } levels the placed sound (a video's linked sound too) on the timeline (Resolve's Normalize
    // Audio Levels), so the library keeps one file per sound.
    // color: the Resolve clip color for a newly imported clip and for what is placed ('' = none).
    addToTimeline(filePath, kind, durationSec, { movePlayhead = true, bin, part = null, keep = null, media = 'av', status = null, normalize = null, noTimeline, confirm, color = '' } = {}) {
        return this.inTurn(async () => {
            // Reuse the manager for this Add only. Each write still reads the live project and Timeline.
            const manager = await (await this.connect())?.GetProjectManager();
            const target = await this.checkTarget(status, manager);
            const soundOnly = kind === 'audio' || (kind === 'video' && media === 'audio');
            const poolOnly = !target.tl && noTimeline === 'pool';
            // Without a Timeline there is no composition to place into: the Timeline choice comes first.
            const visual = !soundOnly && !poolOnly && !!target.tl;
            const fusion = visual ? await fusionTarget(this.resolve, target.tl) : {};
            const verify = key => {
                if (key !== fusion.key) throw new Error('The Fusion destination changed. Check the active page and composition, then try Add again.');
            };
            if (visual && status?.fusionKey !== undefined) verify(status.fusionKey);
            if (!target.tl && !['create', 'pool'].includes(noTimeline)) return { needsTimeline: true };
            const { project } = target;
            const check = async () => {
                const current = await this.checkTarget(target, manager);
                if (visual) verify((await fusionTarget(this.resolve, current.tl)).key);
            };
            const selected = fusion.comp && await checkFusionComp(fusion.comp);
            const { item, imported } = await this.mediaPoolItem(filePath, kind, bin, project, check, color);
            if (poolOnly) {
                const result = part && kind !== 'image' ? await this.setPoolMarks(item, target, part, confirm) : {};
                return { imported, poolOnly: true, destination: await describeTarget(target), markFailed: result.marked === false, ...result };
            }
            if (fusion.comp) {
                const destination = await describeTarget(target, fusion.key);
                const node = await addFusionNode(fusion.comp, item, selected, check);
                return { imported, fusion: node, timeline: destination.timeline, destination };
            }

            const pool = await project.GetMediaPool();
            let tl = target.tl;
            if (!tl) {
                await check();
                tl = await pool.CreateEmptyTimeline('Timeline 1');
                if (!tl) throw new Error('No timeline is open and Resolve could not create one.');
                const id = await timelineId(tl);
                if (!id) throw new Error('Cannot verify the new Resolve timeline.');
                const current = await this.checkTarget(null);
                if (current.projectId !== target.projectId || (current.tl && current.timelineId !== id)) {
                    throw new DestinationChanged(await describeTarget(current));
                }
                if (!current.tl) await project.SetCurrentTimeline(tl);
                target.tl = tl;
                target.timelineId = id;
            }
            const fps = await frameRate(tl, project);
            const timecode = await tl.GetCurrentTimecode();
            const playhead = timecodeToFrames(timecode, fps) ?? (await tl.GetStartFrame());
            const usePart = !!part && kind !== 'image' && part.end > part.start;
            const seconds = kind === 'image' ? STILL_SECONDS : usePart ? part.end - part.start : (durationSec || (await clipSeconds(item, fps)) || STILL_SECONDS);
            const length = Math.max(1, Math.ceil(seconds * fps));

            const trackType = soundOnly ? 'audio' : 'video';
            // Every Resolve API call that changes the project is its own undo step (checked in Resolve's
            // Edit > History). Picture and sound therefore go on in ONE AppendToTimeline without a media
            // type: Resolve places both on track N, already linked. Two appends + SetClipsLinked were 3 steps.
            const both = kind === 'video' && media === 'av';
            const track = both
                ? await pairTrack(tl, playhead, playhead + length, keep, check)
                : await clipTrack(tl, trackType, playhead, playhead + length, keep, check);

            const base = { mediaPoolItem: item, recordFrame: playhead };
            if (usePart) Object.assign(base, await sourceFrames(item, part, fps));
            // Resolve returns [null] instead of an error when it can't place the clip.
            const info = { ...base, trackIndex: track };
            if (!both) info.mediaType = soundOnly ? 2 : 1;
            const destination = await describeTarget(target, fusion.key);
            await check();
            const placed = await pool.AppendToTimeline([info]);
            const newItem = (placed && placed[0]) || null;
            if (!newItem) {
                throw new Error(kind === 'video' && soundOnly ? 'This video has no sound to place.' : 'Resolve refused to place the clip on the timeline.');
            }
            // Placement is committed. A closed project can invalidate even reads from the new item.
            let audioTrack = null;
            let sounds = soundOnly ? [newItem] : [];
            // Resolve returns only the picture; its linked sound (none for a silent file) sits on A<track>.
            try {
                if (both) sounds = (await newItem.GetLinkedItems?.()) || [];
                if (both && sounds.length) audioTrack = track;
            } catch { /* linked sound unknown */ }
            for (const placedItem of new Set([newItem, ...sounds])) await colorClip(placedItem, color);
            const normalized = normalize && sounds.length ? await normalizeLevel(this.resolve, tl, sounds, normalize, check) : undefined;
            // AppendToTimeline moves the playhead on its own: put it back when it should stay.
            try {
                const end = movePlayhead && newItem.GetEnd ? await newItem.GetEnd() : playhead + length;
                const drop = /;/.test(timecode || '');
                await check();
                await tl.SetCurrentTimecode(movePlayhead ? framesToTimecode(end, fps, drop) : timecode || framesToTimecode(playhead, fps, drop));
            } catch { /* never replay an append after a failed playhead update */ }
            return { imported, track, trackType, audioTrack, normalized, timeline: destination.timeline, destination };
        }).catch(reportDestinationChange);
    }

    // Media Pool clips for many files. Files the project lacks go in with one import per bin (= one undo step).
    async mediaPoolItems(files, project, check) {
        const norm = p => path.normalize(p).toLowerCase();
        const map = (await this.livePool(project, files.map(f => norm(f.path)))) || new Map(), out = new Map(), missing = new Map();
        const colors = new Map(files.map(f => [norm(f.path), f.color]));
        for (const { path: file, bin } of files) {
            const key = norm(file);
            if (map.has(key)) out.set(file, map.get(key));
            else if (![...missing.values()].some(list => list.includes(file))) missing.set(bin, [...(missing.get(bin) || []), file]);
        }
        const pool = await project.GetMediaPool();
        for (const [binPath, list] of missing) {
            const bin = await this.binAt(pool, binPath, check);
            // The map can be a minute old: check the target bin right now before importing second copies.
            const there = await clipsByPath((await bin.GetClipList()) || []);
            const fresh = list.filter(file => !there.has(norm(file)));
            if (fresh.length) {
                const before = await pool.GetCurrentFolder();
                await check();
                await pool.SetCurrentFolder(bin);
                try {
                    for (const [key, clip] of await clipsByPath((await pool.ImportMedia(fresh)) || [])) { there.set(key, clip); await colorClip(clip, colors.get(key)); }
                } finally {
                    if (before) { await check(); await pool.SetCurrentFolder(before); }
                }
            }
            for (const file of list) {
                const clip = there.get(norm(file));
                if (!clip) throw new Error(`Resolve could not import “${path.basename(file)}”.`);
                map.set(norm(file), clip);
                out.set(file, clip);
            }
        }
        return out;
    }

    // Custom Randomizer: parts of videos one after another on one track, all in ONE append (= one undo step).
    // clips: [{ path, bin, start, length, color }] in seconds. newTimeline: its name; without it they go at the playhead
    // of the open timeline (a new one named `fallbackName` when none is open).
    addClips(clips, { audio = false, newTimeline = '', fallbackName = 'Random clips', movePlayhead = true, status = null, normalize = null } = {}) {
        return this.inTurn(async () => {
            const manager = await (await this.connect())?.GetProjectManager();
            const target = await this.checkTarget(status, manager), { project } = target;
            const check = () => this.checkTarget(target, manager);
            const items = await this.mediaPoolItems(clips, project, check);
            const pool = await project.GetMediaPool();
            let tl = target.tl;
            const made = !!newTimeline || !tl;
            if (made) {
                const name = newTimeline || fallbackName;
                tl = null;
                // Resolve refuses a name the project already has.
                for (let n = 1; !tl && n <= 50; n++) {
                    await check();
                    tl = await pool.CreateEmptyTimeline(n > 1 ? `${name} ${n}` : name);
                }
                if (!tl) {
                    await check();
                    throw new Error('Resolve could not create a new timeline.');
                }
                const id = await timelineId(tl);
                if (!id) throw new Error('Cannot verify the new Resolve timeline.');
                const current = await this.checkTarget(null, manager);
                if (current.projectId !== target.projectId || ![target.timelineId, id].includes(current.timelineId)) {
                    throw new DestinationChanged(await describeTarget(current));
                }
                if (current.timelineId !== id) await project.SetCurrentTimeline(tl);
                target.tl = tl;
                target.timelineId = id;
            }
            const fps = await frameRate(tl, project);
            const timecode = made ? null : await tl.GetCurrentTimecode();
            const first = timecodeToFrames(timecode, fps) ?? (await tl.GetStartFrame());
            const { infos, indices, at } = await randomClipInfos(clips, items, first, fps);
            if (!infos.length) throw new Error('The selected clips do not have enough source frames to place.');
            const track = audio ? await pairTrack(tl, first, at, null, check) : await clipTrack(tl, 'video', first, at, null, check);
            const destination = await describeTarget(target);
            await check();
            for (const info of infos) Object.assign(info, { trackIndex: track }, audio ? {} : { mediaType: 1 });
            const appended = (await pool.AppendToTimeline(infos)) || [], placed = appended.filter(Boolean);
            if (!placed.length) throw new Error('Resolve refused to place the clips on the timeline.');
            const sounds = [];
            for (const [i, item] of appended.entries()) {
                if (!item) continue;
                let linked = [];
                try { if (audio) linked = (await item.GetLinkedItems?.()) || []; } catch { /* linked sound unknown */ }
                for (const part of [item, ...linked]) await colorClip(part, clips[indices[i]].color);
                sounds.push(...linked);
            }
            if (normalize) {
                if (sounds.length) await normalizeLevel(this.resolve, tl, sounds, normalize, check);
            }
            // AppendToTimeline moves the playhead on its own.
            try {
                const drop = /;/.test(timecode || '');
                await check();
                await tl.SetCurrentTimecode(made || !movePlayhead ? timecode || framesToTimecode(first, fps, drop) : framesToTimecode(at, fps, drop));
            } catch { /* the clips are placed */ }
            return { placed: placed.length, wanted: clips.length, made, track, timeline: destination.timeline, destination };
        }).catch(reportDestinationChange);
    }
}

/** @param {{ path: string, start: number, length: number }[]} clips */
async function randomClipInfos(clips, items, first, fps) {
    const sources = new Map();
    for (const item of new Set(items.values())) {
        sources.set(item, { fps: Number(await item.GetClipProperty('FPS')) || fps, frames: Number(await item.GetClipProperty('Frames')) || Infinity, cuts: [] });
    }
    const timelineLength = (frames, sourceFps) => Math.max(1, Math.floor(frames * fps / sourceFps + 1e-6));
    let seconds = 0, planned = 0;
    const parts = clips.map(c => {
        const item = items.get(c.path), source = sources.get(item);
        seconds += c.length;
        const want = Math.max(1, Math.round(seconds * fps) - planned);
        // Resolve rounds a source range's length down to whole timeline frames.
        const frames = Math.max(1, Math.ceil(want * source.fps / fps - 1e-6));
        planned += timelineLength(frames, source.fps);
        const part = { item, fps: source.fps, startFrame: Math.round(c.start * source.fps), frames };
        source.cuts.push(part);
        return part;
    });
    for (const { frames, cuts } of sources.values()) {
        cuts.sort((a, b) => a.startFrame - b.startFrame);
        let nextFrame = 0, remaining = cuts.reduce((sum, cut) => sum + cut.frames, 0);
        for (const [i, cut] of cuts.entries()) {
            // Shift rounded starts when neighboring cuts would share a frame. Reserve footage for later cuts.
            const latestStart = frames - remaining;
            remaining -= cut.frames;
            cut.startFrame = Math.max(nextFrame, Math.min(cut.startFrame, latestStart));
            cut.frames = Math.min(cut.frames, Math.max(0, frames - cut.startFrame - (cuts.length - i - 1)));
            nextFrame = cut.startFrame + cut.frames;
        }
    }
    const infos = [], indices = [];
    let at = first;
    for (const [i, { item, fps: sourceFps, startFrame, frames }] of parts.entries()) {
        if (!frames) continue;
        infos.push({ mediaPoolItem: item, startFrame, endFrame: startFrame + frames, recordFrame: at });
        indices.push(i);
        at += timelineLength(frames, sourceFps);
    }
    return { infos, indices, at };
}

// Every read of a clip deleted from the Media Pool throws "Item does not exist".
async function clipExists(item) {
    try { await item.GetClipProperty('File Path'); return true; } catch (e) {
        if (/does not exist/i.test(String(e?.message || e))) return false;
        throw e;
    }
}

// A clip that already shows a color keeps it (each write is its own undo step). A refused color never fails the Add.
async function colorClip(item, color) {
    try { if (color && !(await item.GetClipColor())) await item.SetClipColor(color); } catch { /* stays without a color */ }
}

// Resolve's Normalize Audio Levels on timeline items. False when this Resolve can't (before 21) or refuses:
// the clip stays placed at its own level.
async function normalizeLevel(resolve, tl, items, { mode, target }, check) {
    try {
        if (!tl.NormalizeAudioLevel || !tl.GetNormalizeAudioModes) return false;
        const modes = (await tl.GetNormalizeAudioModes()) || [];
        const name = modes.find(m => (mode === 'peak' ? /sample peak/i : /1770/i).test(m)) || (mode !== 'peak' && modes.find(m => /r ?128/i.test(m)));
        if (!name) return false;
        const opts = { normalizationMode: name, targetLoudness: target };
        const independent = resolve && await resolve.NORMALIZE_AUDIO_SET_LEVEL_INDEPENDENT;
        if (independent != null) opts.setLevelMode = independent;
        await check();
        return !!(await tl.NormalizeAudioLevel(items, opts));
    } catch { return false; }
}

// A part of a clip ({ start, end } in seconds) as source frames in the clip's own frame rate: the in
// frame, and the first frame left out (AppendToTimeline stops before endFrame).
async function sourceFrames(item, part, fallbackFps) {
    const srcFps = Number(await item.GetClipProperty('FPS')) || fallbackFps;
    const startFrame = Math.max(0, Math.round(part.start * srcFps));
    return { startFrame, endFrame: Math.max(startFrame + 1, Math.round(part.end * srcFps)) };
}

// Length of a Media Pool clip, for sites that don't say how long their files are.
// Video clips have Frames + FPS; audio clips only have a Duration timecode.
async function clipSeconds(item, timelineFps) {
    try {
        const frames = Number(await item.GetClipProperty('Frames'));
        const fps = Number(await item.GetClipProperty('FPS'));
        if (frames && fps) return frames / fps;
        const f = timecodeToFrames(await item.GetClipProperty('Duration'), timelineFps);
        return f ? f / timelineFps : 0;
    } catch {
        return 0;
    }
}

// Newer Resolve returns a settings dict from GetSettings(); older builds have GetSetting(name).
async function frameRate(tl, project) {
    for (const obj of [tl, project]) {
        try {
            if (obj.GetSettings) {
                const s = await obj.GetSettings();
                if (s && Number(s.timelineFrameRate)) return Number(s.timelineFrameRate);
            }
            if (obj.GetSetting) {
                const v = Number(await obj.GetSetting('timelineFrameRate'));
                if (v) return v;
            }
        } catch { /* try the next one */ }
    }
    return 24;
}

// The clip of this file (normalized, lower-case path) directly in `folder`.
async function clipIn(folder, key) {
    for (const clip of (await folder.GetClipList()) || []) {
        if (path.normalize((await clip.GetClipProperty('File Path')) || '').toLowerCase() === key) return clip;
    }
    return null;
}

// Normalized, lower-case file path -> clip.
async function clipsByPath(clips) {
    const out = new Map();
    for (const clip of clips) out.set(path.normalize((await clip.GetClipProperty('File Path')) || '').toLowerCase(), clip);
    return out;
}

async function childFolder(folder, name) {
    for (const sub of (await folder.GetSubFolderList()) || []) {
        if ((await sub.GetName()) === name) return sub;
    }
    return null;
}

const addTrack = (tl, trackType) => (trackType === 'audio' ? tl.AddTrack('audio', 'stereo') : tl.AddTrack('video'));

// Clips on one track never overlap and come back in timeline order, so only the last clip starting
// before `end` can overlap [start, end): binary-search it instead of reading every clip.
async function trackFree(tl, trackType, i, start, end) {
    if (await tl.GetIsTrackLocked(trackType, i)) return false;
    const list = (await tl.GetItemListInTrack(trackType, i)) || [];
    let lo = 0, hi = list.length; // first index whose start >= end
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((await list[mid].GetStart()) < end) lo = mid + 1; else hi = mid;
    }
    return lo === 0 || !((await list[lo - 1].GetEnd()) > start);
}

// Every clip goes on a track of its own, so nothing already on the timeline is covered: the outermost
// track when it holds no clips at all (and isn't locked), otherwise a new one added above it.
// keep: { video, audio } tracks a sequence ("Add all" one after another) already uses; its next clip
// stays on them when they are free there.
async function clipTrack(tl, trackType, start, end, keep, check) {
    const count = (await tl.GetTrackCount(trackType)) || 0;
    const want = keep && keep[trackType];
    if (want && want <= count && (await trackFree(tl, trackType, want, start, end))) return want;
    return (await outerEmpty(tl, trackType, count)) ? count : addTracks(tl, trackType, count, count + 1, check);
}

// Picture and sound of one linked append land on the same index N (V_N and A_N): the lowest N that is a
// new or entirely empty outermost track for both; missing tracks up to N are added.
async function pairTrack(tl, start, end, keep, check) {
    const counts = { video: (await tl.GetTrackCount('video')) || 0, audio: (await tl.GetTrackCount('audio')) || 0 };
    // A silent clip reports no sound track, so a sequence of them keeps only the video one.
    const want = keep && keep.video && (!keep.audio || keep.audio === keep.video) ? keep.video : 0;
    if (want && want <= counts.video && want <= counts.audio
        && (await trackFree(tl, 'video', want, start, end)) && (await trackFree(tl, 'audio', want, start, end))) return want;
    let pick = 0;
    for (const type of ['video', 'audio']) pick = Math.max(pick, (await outerEmpty(tl, type, counts[type])) ? counts[type] : counts[type] + 1);
    for (const type of ['video', 'audio']) await addTracks(tl, type, counts[type], pick, check);
    return pick;
}

async function outerEmpty(tl, trackType, count) {
    return count > 0 && !((await tl.GetItemListInTrack(trackType, count)) || []).length && !(await tl.GetIsTrackLocked(trackType, count));
}

async function addTracks(tl, trackType, count, upTo, check) {
    for (; count < upTo; count++) {
        await check();
        if (!(await addTrack(tl, trackType))) throw new Error(`Resolve could not add a ${trackType} track.`);
    }
    return upTo;
}

module.exports = { ResolveBridge, timecodeToFrames, framesToTimecode, trackFree, frameRate, clipSeconds, describeTarget, DEFAULT_BINS };
