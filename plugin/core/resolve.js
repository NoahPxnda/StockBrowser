// Everything that talks to DaVinci Resolve. Works with both the sync and the
// promise flavour of WorkflowIntegration.node because every call is awaited.
const path = require('path');

// Where imports go in the Media Pool, per type (Settings -> Where files go -> Media Pool bins).
// A path like "Stock Library/Videos" is made when it's missing; '' = the bin open in the Media Pool.
const DEFAULT_BINS = { video: 'Stock Library/Videos', sfx: 'Stock Library/Sounds', music: 'Stock Library/Music', image: 'Stock Library/Images', gif: 'Stock Library/GIFs' };
const STILL_SECONDS = 5; // Resolve's default still duration, used to find a free track
const POOL_REFRESH_MS = 60000; // how often the Media Pool map is refreshed in the background

function samePath(a, b) {
    if (!a || !b) return false;
    return path.normalize(a).toLowerCase() === path.normalize(b).toLowerCase();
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

function framesToTimecode(frames, fps) {
    const base = Math.round(fps);
    const f = frames % base;
    const s = Math.floor(frames / base);
    const pad = n => String(n).padStart(2, '0');
    return `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(f)}`;
}

class ResolveBridge {
    // `wi` is the WorkflowIntegration module (or a fake in tests).
    constructor(wi, pluginId) {
        this.wi = wi;
        this.pluginId = pluginId;
        this.resolve = null;
        this.pathCache = null; // { projectId, at, map: lowercased path -> MediaPoolItem }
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
            })().finally(() => { this.connecting = null; });
        }
        return this.connecting;
    }

    async project() {
        const r = await this.connect();
        if (!r) return null;
        const pm = await r.GetProjectManager();
        return pm ? await pm.GetCurrentProject() : null;
    }

    async status() {
        const project = await this.project().catch(() => null);
        if (!project) return { connected: !!this.resolve, project: null, timeline: null };
        const tl = await project.GetCurrentTimeline();
        return { connected: true, project: await project.GetName(), projectId: await project.GetUniqueId(), timeline: tl ? await tl.GetName() : null };
    }

    // Map of every file in the current project's Media Pool. Walking a big project (thousands of
    // clips) through the plugin bridge takes seconds, so the map is kept per project and only
    // refreshed in the background; searches never wait for it.
    async walkPool(project) {
        const pool = await project.GetMediaPool();
        const map = new Map();
        const walk = async folder => {
            for (const clip of (await folder.GetClipList()) || []) {
                const p = await clip.GetClipProperty('File Path');
                if (p) map.set(path.normalize(p).toLowerCase(), clip);
            }
            for (const sub of (await folder.GetSubFolderList()) || []) await walk(sub);
        };
        await walk(await pool.GetRootFolder());
        return map;
    }

    // The cached map right away (null while the first walk runs); a stale one triggers a refresh.
    // onFresh() is called when a new walk finishes, so badges can be updated then.
    async poolMap({ onFresh } = {}) {
        const project = await this.project();
        if (!project) return null;
        const projectId = await project.GetUniqueId();
        const c = this.pathCache && this.pathCache.projectId === projectId ? this.pathCache : null;
        const stale = !c || Date.now() - c.at > POOL_REFRESH_MS;
        if (stale && !this.walking) {
            this.walking = this.walkPool(project)
                .then(map => { this.pathCache = { projectId, at: Date.now(), map }; if (onFresh) onFresh(); return map; })
                .catch(() => null)
                .finally(() => { this.walking = null; });
        }
        return c ? c.map : null;
    }

    // Which of these files are already in this project, from the cached map (never waits).
    async inProject(filePaths, opts) {
        const map = await this.poolMap(opts).catch(() => null);
        if (!map) return [];
        return filePaths.filter(p => map.has(path.normalize(p).toLowerCase()));
    }

    // The bin a path names ("Stock Library/Videos"), made where missing. '' = the bin open right now.
    async binAt(pool, binPath) {
        const parts = String(binPath || '').split(/[\\/]+/).map(x => x.trim()).filter(Boolean);
        if (!parts.length) return (await pool.GetCurrentFolder()) || pool.GetRootFolder();
        let folder = await pool.GetRootFolder();
        for (const name of parts) folder = (await childFolder(folder, name)) || (await pool.AddSubFolder(folder, name)) || folder;
        return folder;
    }

    // The Media Pool clip for this file: the existing one if the project has it (wherever it is),
    // otherwise a new import into `binPath`.
    async mediaPoolItem(filePath, kind, binPath = DEFAULT_BINS[kind === 'audio' ? 'sfx' : kind] || DEFAULT_BINS.video) {
        const project = await this.project();
        if (!project) throw new Error('No project is open in Resolve.');
        const key = path.normalize(filePath).toLowerCase();
        let map = await this.poolMap();
        if (!map && this.walking) map = await this.walking; // first use in this project: wait once
        const existing = map && map.get(key);
        if (existing) return { item: existing, imported: false };

        const pool = await project.GetMediaPool();
        const bin = await this.binAt(pool, binPath);
        // The map can be a minute old: check the target bin right now before importing a second copy.
        for (const clip of (await bin.GetClipList()) || []) {
            if (path.normalize((await clip.GetClipProperty('File Path')) || '').toLowerCase() === key) {
                if (map) map.set(key, clip);
                return { item: clip, imported: false };
            }
        }
        const before = await pool.GetCurrentFolder();
        await pool.SetCurrentFolder(bin);
        const items = await pool.ImportMedia([filePath]);
        if (before) await pool.SetCurrentFolder(before);
        const item = items && items[0];
        if (!item) throw new Error('Resolve could not import the file.');
        if (map) map.set(key, item);
        return { item, imported: true };
    }

    // Every source file used on the current timeline (video and audio tracks), for credits.
    async timelineFiles() {
        const project = await this.project();
        if (!project) throw new Error('No project is open in Resolve.');
        const tl = await project.GetCurrentTimeline();
        if (!tl) throw new Error('No timeline is open in Resolve.');
        const files = new Set();
        for (const type of ['video', 'audio']) {
            const count = (await tl.GetTrackCount(type)) || 0;
            for (let i = 1; i <= count; i++) {
                for (const it of (await tl.GetItemListInTrack(type, i)) || []) {
                    // Titles, generators, adjustment clips etc. have no media: Resolve answers
                    // "Item is not a media" with an error, so those are skipped.
                    try {
                        const mpi = it.GetMediaPoolItem ? await it.GetMediaPoolItem() : null;
                        const p = mpi && (await mpi.GetClipProperty('File Path'));
                        if (p) files.add(p);
                    } catch { /* not a media item */ }
                }
            }
        }
        return { timeline: await tl.GetName(), files: [...files] };
    }

    async importOnly(filePath, kind, { bin } = {}) {
        const { imported } = await this.mediaPoolItem(filePath, kind, bin);
        return { imported };
    }

    // Puts the clip at the playhead on the first track that is free there; adds a track if none is.
    // outermost: the highest free track instead (sound effects stack outward, away from dialogue/music).
    // media (videos): 'av' picture and sound, linked (the sound is left out when the file has none),
    // 'video' picture only, 'audio' sound only.
    // part: { start, end } in seconds of the clip: only that part goes on the timeline (the whole file
    // stays in the Media Pool).
    async addToTimeline(filePath, kind, durationSec, { movePlayhead = true, bin, part = null, outermost = false, media = 'av' } = {}) {
        const project = await this.project();
        if (!project) throw new Error('No project is open in Resolve.');
        const { item, imported } = await this.mediaPoolItem(filePath, kind, bin);
        const pool = await project.GetMediaPool();

        let tl = await project.GetCurrentTimeline();
        if (!tl) {
            tl = await pool.CreateEmptyTimeline('Timeline 1');
            if (!tl) throw new Error('No timeline is open and Resolve could not create one.');
            await project.SetCurrentTimeline(tl);
        }
        const fps = await frameRate(tl, project);
        const playhead = timecodeToFrames(await tl.GetCurrentTimecode(), fps) ?? (await tl.GetStartFrame());
        const usePart = !!part && kind !== 'image' && part.end > part.start;
        const seconds = kind === 'image' ? STILL_SECONDS : usePart ? part.end - part.start : (durationSec || (await clipSeconds(item, fps)) || STILL_SECONDS);
        const length = Math.max(1, Math.ceil(seconds * fps));

        const soundOnly = kind === 'audio' || (kind === 'video' && media === 'audio');
        const trackType = soundOnly ? 'audio' : 'video';
        const track = await freeTrack(tl, trackType, playhead, playhead + length, { outermost });

        const base = { mediaPoolItem: item, recordFrame: playhead };
        if (usePart) {
            // Source in/out, counted in the clip's own frames.
            const srcFps = Number(await item.GetClipProperty('FPS')) || fps;
            base.startFrame = Math.max(0, Math.round(part.start * srcFps));
            base.endFrame = Math.max(base.startFrame, Math.round(part.end * srcFps) - 1);
        }
        // Resolve returns [null] instead of an error when it can't place the clip.
        const place = async (trackIndex, mediaType) => {
            const placed = await pool.AppendToTimeline([{ ...base, trackIndex, mediaType }]);
            return (placed && placed[0]) || null;
        };
        const newItem = await place(track, soundOnly ? 2 : 1);
        if (!newItem) {
            throw new Error(kind === 'video' && soundOnly ? 'This video has no sound to place.' : 'Resolve refused to place the clip on the timeline.');
        }
        // Picture and sound: the sound on the first free audio track, linked to the picture.
        let audioTrack = null;
        if (kind === 'video' && media === 'av') {
            const at = await freeTrack(tl, 'audio', playhead, playhead + length);
            const sound = await place(at, 2);
            if (sound) {
                audioTrack = at;
                if (tl.SetClipsLinked) await tl.SetClipsLinked([newItem, sound], true);
            }
        }
        const end = newItem.GetEnd ? await newItem.GetEnd() : playhead + length;
        if (movePlayhead) await tl.SetCurrentTimecode(framesToTimecode(end, fps));
        return { imported, track, trackType, audioTrack, timeline: await tl.GetName() };
    }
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

async function childFolder(folder, name) {
    for (const sub of (await folder.GetSubFolderList()) || []) {
        if ((await sub.GetName()) === name) return sub;
    }
    return null;
}

// First track with nothing between [start, end), skipping locked tracks (outermost: the highest such
// track). Adds a track when all are busy.
async function freeTrack(tl, trackType, start, end, { outermost = false } = {}) {
    const count = (await tl.GetTrackCount(trackType)) || 0;
    const order = Array.from({ length: count }, (_, k) => (outermost ? count - k : k + 1));
    for (const i of order) {
        if (await tl.GetIsTrackLocked(trackType, i)) continue;
        const items = (await tl.GetItemListInTrack(trackType, i)) || [];
        let busy = false;
        for (const it of items) {
            if ((await it.GetStart()) < end && (await it.GetEnd()) > start) { busy = true; break; }
        }
        if (!busy) return i;
    }
    const ok = trackType === 'audio' ? await tl.AddTrack('audio', 'stereo') : await tl.AddTrack('video');
    if (!ok) throw new Error(`Every ${trackType} track is busy at the playhead and Resolve could not add one.`);
    return count + 1;
}

module.exports = { ResolveBridge, timecodeToFrames, framesToTimecode, samePath, freeTrack, DEFAULT_BINS };
