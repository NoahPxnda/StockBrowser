// A fake Resolve timeline for Swap clip: real items per track that behave as Resolve 21.2.2 does
// (a move replaces and cuts what it lands on, placing rounds lengths up, locks, links, transitions).
// Every call that changes the project goes into `log`; `failAt` makes one of them fail.
const fs = require('fs');

function fakeTimeline({ fps = 60, version = [21, 2, 2], videoTracks = 2, audioTracks = 2 } = {}) {
    const state = {
        log: [], failAt: null, locked: new Set(), page: 'edit', version, selected: [], timelineId: 't1', playhead: '00:00:02:00',
        tracks: { video: Array.from({ length: videoTracks }, () => []), audio: Array.from({ length: audioTracks }, () => []) },
    };
    const pool = [];
    let ids = 0;
    const note = (...entry) => state.log.push(entry);
    const fails = name => state.failAt === name;
    const trackOf = item => state.tracks[item.d.type][item.d.track - 1];
    const lockedAt = (type, track) => state.locked.has(`${type}${track}`);
    const all = () => [...state.tracks.video, ...state.tracks.audio].flat();
    const sort = list => list.sort((a, b) => a.d.start - b.d.start);
    const unlink = item => { for (const other of item.links) other.links.delete(item); item.links.clear(); };
    const remove = item => {
        const list = trackOf(item);
        if (list.includes(item)) list.splice(list.indexOf(item), 1);
    };
    const copy = d => structuredClone({ ...d, pool: null });

    // Whatever lies in [start, end) makes way: covered items go, others are cut (the end keeps the id),
    // and transitions on an edge that changed vanish.
    function cut(type, track, start, end) {
        const list = state.tracks[type][track - 1];
        for (const item of [...list]) {
            const d = item.d;
            if (d.start >= end || d.end <= start) continue;
            if (d.type_ === 'transition' || (d.start >= start && d.end <= end)) { remove(item); unlink(item); continue; }
            if (d.start < start && d.end > end) {
                const left = mk({ ...copy(d), pool: d.pool, end: start });
                list.push(left);
                d.from += (end - d.start) * d.rate;
                d.start = end;
            } else if (d.start < start) d.end = start;
            else { d.from += (end - d.start) * d.rate; d.start = end; }
        }
        sort(list);
    }

    function mk(data) {
        const d = { color: '', flags: [], markers: {}, look: {}, sound: {}, fades: { FadeIn: 0, FadeOut: 0 }, speed: 100, fusion: [], rate: 1, from: 0, ...data };
        const item = {
            d, links: new Set(), uid: `item${++ids}`,
            GetUniqueId: async () => item.uid,
            GetType: async () => (d.type_ || d.type),
            GetName: async () => d.name,
            GetStart: async () => d.start,
            GetEnd: async () => d.end,
            GetTrackTypeAndIndex: async () => [d.type, d.track],
            GetMediaPoolItem: async () => d.pool || null,
            GetLinkedItems: async () => [...item.links],
            GetSourceStartFrame: async () => Math.round(d.from),
            GetSourceEndFrame: async () => Math.round(d.from + (d.end - d.start) * d.rate),
            GetSpeed: async () => ({ Percentage: d.speed }),
            SetSpeed: async ({ Percentage }) => {
                note('SetSpeed', item.uid, Percentage);
                if (fails('SetSpeed')) return false;
                d.rate *= Percentage / d.speed;
                d.speed = Percentage;
                return true;
            },
            GetFades: async () => ({ ...d.fades }),
            SetFades: async f => { note('SetFades', item.uid, f); d.fades = { ...f }; return !fails('SetFades'); },
            GetClipColor: async () => d.color,
            SetClipColor: async c => { d.color = c; return true; },
            ClearClipColor: async () => { note('ClearClipColor', item.uid); d.color = ''; return true; },
            GetFlagList: async () => [...d.flags],
            GetMarkers: async () => structuredClone(d.markers),
            // Frames of the file before the clip. Resolve 21.2.2 answers 216000 (one hour) for a still.
            GetLeftOffset: async () => d.rate ? Math.round(d.from / d.rate) : 216000,
            DeleteMarkersByColor: async () => { d.markers = {}; return true; },
            AddMarker: async (frame, color, name, text, duration, customData) => {
                d.markers[frame] = { color, name, note: text, duration, customData };
                return true;
            },
            GetProperty: async () => ({ ...d.props, ...(d.type === 'audio' ? d.sound : {}) }),
            SetProperty: async (k, v) => { note('SetProperty', item.uid, k, v); d.sound[k] = v; return true; },
            GetFusionCompCount: async () => d.fusion.length,
            ExportFusionComp: async (file, i) => { fs.writeFileSync(file, d.fusion[i - 1]); return !fails('ExportFusionComp'); },
            ImportFusionComp: async file => { note('ImportFusionComp', item.uid); d.fusion.push(fs.readFileSync(file, 'utf8')); return {}; },
            CopyAttributes: async (targets, opts) => {
                note('CopyAttributes', Object.keys(opts).join(','));
                if (fails('CopyAttributes') || (opts.allVideoAttributes && opts.allAudioAttributes)) return false;
                for (const t of targets) {
                    if (opts.allVideoAttributes) t.d.look = structuredClone(d.look);
                    if (opts.allAudioAttributes) t.d.sound = structuredClone(d.sound);
                    if (opts.allClipAttributes) Object.assign(t.d, { color: d.color || 'Blue', flags: [...d.flags], markers: structuredClone(d.markers) });
                }
                return true;
            },
            SetStart: async (frame, sub, linked = true) => {
                note('SetStart', item.uid, frame);
                if (fails('SetStart')) return false;
                for (const t of linked ? [item, ...item.links] : [item]) { t.d.from += (frame - t.d.start) * t.d.rate; t.d.start = frame; }
                return true;
            },
            SetEnd: async (frame, sub, linked = true) => {
                note('SetEnd', item.uid, frame);
                if (fails('SetEnd')) return false;
                for (const t of linked ? [item, ...item.links] : [item]) {
                    if (frame > t.d.end) { const own = trackOf(t); own.splice(own.indexOf(t), 1); cut(t.d.type, t.d.track, t.d.end, frame); own.push(t); sort(own); }
                    t.d.end = frame;
                }
                return true;
            },
            SetPosition: async ({ trackIndex, startFrame }, linked = true) => {
                note('SetPosition', item.uid, trackIndex, startFrame, linked);
                if (fails('SetPosition') || (fails('SetPosition2') && state.log.filter(e => e[0] === 'SetPosition').length === 2)) return false;
                const movers = linked ? [item, ...item.links] : [item];
                const dTrack = trackIndex - d.track, dStart = startFrame - d.start;
                if (movers.some(m => lockedAt(m.d.type, m.d.track) || lockedAt(m.d.type, m.d.track + dTrack))) return false;
                movers.forEach(remove);
                for (const m of movers) {
                    Object.assign(m.d, { track: m.d.track + dTrack, start: m.d.start + dStart, end: m.d.end + dStart });
                    cut(m.d.type, m.d.track, m.d.start, m.d.end);
                }
                for (const m of movers) { trackOf(m).push(m); sort(trackOf(m)); }
                return true;
            },
            AddTransition: async o => {
                note('AddTransition', item.uid, o.position, o.type);
                if (fails('AddTransition')) return null;
                const edge = o.position === 'start' ? d.start : d.end;
                const before = o.alignment === 'left' ? o.duration : o.alignment === 'right' ? 0 : Math.floor(o.duration / 2);
                const t = mk({
                    type: d.type, type_: 'transition', track: d.track, start: edge - before, end: edge - before + o.duration, name: o.type,
                    props: { TransitionType: o.type, TransitionCategory: o.category, TransitionAlignment: o.alignment, TransitionDuration: o.duration },
                });
                trackOf(t).push(t);
                sort(trackOf(t));
                return t;
            },
        };
        return item;
    }

    // A Media Pool clip. `frames` and `srcFps` as a video reports them; `seconds` for a sound.
    function clip(file, { srcFps = fps, frames = 0, seconds = 0, type = 'Video + Audio', audio = true, color = '' } = {}) {
        const still = type === 'Still', sound = type === 'Audio';
        const tc = s => new Date(Math.round(s) * 1000).toISOString().slice(11, 19) + ':00';
        const props = {
            'File Path': file, Type: type,
            FPS: still ? '' : sound ? fps : srcFps,
            Frames: sound || still ? '' : String(frames),
            Duration: tc(seconds || frames / srcFps || 0),
        };
        const c = {
            path: file, silent: !audio, still, sound, srcFps: sound ? fps : srcFps, frames: sound ? Math.round(seconds * fps) : frames, color,
            GetClipProperty: async k => props[k],
            GetClipColor: async () => c.color,
            SetClipColor: async x => { c.color = x; return true; },
        };
        pool.push(c);
        return c;
    }

    // Puts a clip on the timeline as the tests' starting point.
    function place(mpi, { track = 1, soundTrack = track, start, end, from = 0, soundStart = start, soundEnd = end, only, ...rest }) {
        const make = (type, at, to, stop) => {
            const item = mk({ type, track: type === 'video' ? track : soundTrack, start: to, end: stop, from, rate: mpi.still ? 0 : mpi.srcFps / fps, pool: mpi, name: mpi.path.split('/').pop(), color: mpi.color, ...rest, fusion: type === 'video' ? [...(rest.fusion || [])] : [], sound: type === 'audio' ? { ...rest.sound } : {} });
            trackOf(item).push(item);
            sort(trackOf(item));
            return item;
        };
        const video = !mpi.sound && only !== 'sound' ? make('video', from, start, end) : null;
        const audio = !mpi.silent && !mpi.still && only !== 'picture' ? make('audio', from, soundStart, soundEnd) : null;
        if (video && audio) { video.links.add(audio); audio.links.add(video); }
        return { video, audio };
    }

    function transition(type, track, start, end, name = type === 'audio' ? 'Cross Fade 0 dB' : 'Cross Dissolve') {
        const t = mk({ type, type_: 'transition', track, start, end, name, props: { TransitionType: name, TransitionCategory: type === 'audio' ? 'audio' : 'simple', TransitionAlignment: 'center', TransitionDuration: end - start } });
        state.tracks[type][track - 1].push(t);
        sort(state.tracks[type][track - 1]);
        return t;
    }

    const tl = {
        GetName: async () => 'Timeline 1',
        GetUniqueId: async () => state.timelineId,
        GetSettings: async () => ({ timelineFrameRate: String(fps) }),
        GetCurrentTimecode: async () => state.playhead,
        SetCurrentTimecode: async tc => { state.playhead = tc; return true; },
        GetStartFrame: async () => 0,
        GetEndFrame: async () => Math.max(0, ...all().map(i => i.d.end)),
        GetTrackCount: async t => state.tracks[t].length,
        GetIsTrackLocked: async (t, i) => lockedAt(t, i),
        GetItemListInTrack: async (t, i) => [...state.tracks[t][i - 1]],
        GetItemsByUniqueIds: async list => list.map(id => all().find(i => i.uid === id) || null),
        GetSelectedClips: async () => [...state.selected],
        DeleteClips: async items => {
            note('DeleteClips', items.map(i => i.uid));
            if (fails('DeleteClips')) return false;
            for (const item of items) {
                if (!trackOf(item).includes(item)) continue;
                for (const t of [...trackOf(item)]) if (t.d.type_ === 'transition' && t.d.start < item.d.end && t.d.end > item.d.start) remove(t);
                remove(item);
                unlink(item);
            }
            return true;
        },
        SetClipsLinked: async (items, linked) => {
            note('SetClipsLinked', items.map(i => i.uid), linked);
            items.forEach(unlink);
            if (linked) for (const a of items) for (const b of items) if (a !== b) a.links.add(b);
            return true;
        },
    };

    const root = { GetName: async () => 'Master', GetClipList: async () => [...pool], GetSubFolderList: async () => [] };
    const mediaPool = {
        GetRootFolder: async () => root,
        GetCurrentFolder: async () => root,
        SetCurrentFolder: async () => true,
        // Like Resolve: rounds lengths up, does not stop at the end of a file, leaves the sound out on a locked track.
        AppendToTimeline: async ([i]) => {
            note('Append', i.mediaType || 0, i.recordFrame, i.startFrame, i.endFrame);
            if (fails('Append')) return [null];
            const mpi = i.mediaPoolItem, track = i.trackIndex;
            const nameless = { GetName: async () => '', GetStart: async () => null, GetLinkedItems: async () => [] };
            if (fails('Nameless')) return [nameless];
            const rate = mpi.still ? 0 : mpi.srcFps / fps;
            const from = i.startFrame ?? 0;
            const length = mpi.still ? 5 * fps : Math.ceil(((i.endFrame ?? mpi.frames) - from) / rate - 1e-6);
            const types = [];
            if (i.mediaType !== 2 && !mpi.sound) types.push('video');
            if (i.mediaType !== 1 && !mpi.silent && !mpi.still && !lockedAt('audio', track)) types.push('audio');
            const made = [];
            for (const type of types) {
                if (lockedAt(type, track)) continue;
                const list = state.tracks[type][track - 1];
                if (list.some(x => x.d.start < i.recordFrame + length && x.d.end > i.recordFrame)) return [nameless];
                const item = mk({ type, track, start: i.recordFrame, end: i.recordFrame + length, from, rate, pool: mpi, name: mpi.path.split('/').pop(), color: mpi.color });
                list.push(item);
                sort(list);
                made.push(item);
            }
            if (made.length === 2) { made[0].links.add(made[1]); made[1].links.add(made[0]); }
            state.playhead = 'moved';
            state.page = 'edit'; // Resolve 21.2.2 leaves the Cut page on an append
            return [made[0] || null];
        },
    };
    const project = {
        GetName: async () => 'My Project', GetUniqueId: async () => 'p1',
        GetMediaPool: async () => mediaPool, GetCurrentTimeline: async () => tl,
    };
    const resolve = {
        GetProjectManager: async () => ({ GetCurrentProject: async () => project }),
        GetCurrentPage: async () => state.page,
        OpenPage: async page => { state.page = page; return true; },
        GetVersion: async () => state.version,
    };
    const wi = { Initialize: async () => true, GetResolve: async () => resolve };

    // Everything on the timeline, without ids: what two states of it must have in common.
    const pieces = () => ['video', 'audio'].flatMap(type => state.tracks[type].flatMap((list, i) => list.map(item => {
        const d = item.d;
        const linked = [...item.links].map(o => `${o.d.type}${o.d.track}@${o.d.start}`).sort();
        return d.type_ ? { type, track: i + 1, transition: d.name, start: d.start, end: d.end }
            : { type, track: i + 1, file: d.pool.path, start: d.start, end: d.end, from: Math.round(d.from), speed: d.speed, color: d.color, flags: d.flags, markers: d.markers, look: d.look, sound: d.sound, fades: d.fades, fusion: d.fusion, linked };
    })));
    const ids_ = () => all().map(i => i.uid);
    return { state, wi, tl, clip, place, transition, pieces, ids: ids_ };
}

module.exports = { fakeTimeline };
