// A small fake of Resolve's object model, for ResolveBridge tests.
const { framesToTimecode } = require('../plugin/core/resolve');
function fakeResolve({ clips = [], tracks = { video: [[]], audio: [[]] }, playhead = '01:00:10:00', fps = 24, clipFps = null, timelines = [] } = {}) {
    const log = [];
    // Like Resolve: '' without a color.
    const colorable = (name, color = '') => ({
        GetClipColor: async () => color,
        SetClipColor: async c => { color = c; log.push(['Color', name, c]); return true; },
    });
    const mkClip = p => {
        let marks = {};
        return {
            ...colorable(p), path: p, GetClipProperty: async k => (k === 'File Path' ? p : k === 'FPS' ? clipFps : null),
            GetMarkInOut: async () => structuredClone(marks),
            SetMarkInOut: async (i, o, type) => {
                for (const track of type ? [type] : ['video', 'audio']) marks[track] = { in: i, out: o };
                log.push(['MarkInOut', p, i, o]); return true;
            },
            ClearMarkInOut: async type => {
                if (type) delete marks[type]; else marks = {};
                log.push(['ClearMarkInOut', p]); return true;
            },
        };
    };
    const mkFolder = (name, clipList = [], subs = []) => ({
        name, clips: clipList, subs,
        GetName: async () => name, GetClipList: async () => clipList, GetSubFolderList: async () => subs,
    });
    const root = mkFolder('Master', clips.map(mkClip));
    let current = root;
    const tl = {
        tracks, playhead, calls: 0,
        GetName: async () => 'Timeline 1',
        GetUniqueId: async () => 't1',
        GetSettings: async () => ({ timelineFrameRate: String(fps) }),
        GetCurrentTimecode: async () => tl.playhead,
        SetCurrentTimecode: async tc => { tl.playhead = tc; return true; },
        GetStartFrame: async () => 86400,
        GetTrackCount: async t => tracks[t].length,
        GetIsTrackLocked: async () => false,
        GetItemListInTrack: async (t, i) => tracks[t][i - 1].map(([s, e]) => ({ GetStart: async () => { tl.calls++; return s; }, GetEnd: async () => { tl.calls++; return e; } })),
        AddTrack: async t => { tracks[t].push([]); log.push(['AddTrack', t]); return true; },
        GetNormalizeAudioModes: async () => ['Sample Peak Program', 'True Peak', 'ITU-R BS.1770-4', 'EBU R128'],
        NormalizeAudioLevel: async (items, opts) => { log.push(['Normalize', items.length, opts]); return true; },
    };
    const pool = {
        GetRootFolder: async () => root,
        GetCurrentFolder: async () => current,
        SetCurrentFolder: async f => { current = f; return true; },
        AddSubFolder: async (parent, name) => { const f = mkFolder(name); parent.subs.push(f); log.push(['AddSubFolder', name]); return f; },
        ImportMedia: async paths => { const c = paths.map(mkClip); current.clips.push(...c); log.push(['ImportMedia', current.name, paths[0]]); return c; },
        // No mediaType = picture and sound on the same track index, linked (unless the clip is silent).
        AppendToTimeline: async infos => {
            log.push(['Append', infos[0]]);
            const i = infos[0];
            const len = 240;
            const silent = /silent/i.test(i.mediaPoolItem.path || '');
            if (i.mediaType === 2 && silent) return [null];
            const types = i.mediaType === 2 ? ['audio'] : i.mediaType === 1 || silent ? ['video'] : ['video', 'audio'];
            for (const t of types) tracks[t][i.trackIndex - 1].push([i.recordFrame, i.recordFrame + len]);
            // Like Resolve: the playhead jumps to the end of the appended clip on its own.
            tl.playhead = framesToTimecode(i.recordFrame + len, fps);
            return infos.map(() => ({ ...colorable(types[0]), GetEnd: async () => i.recordFrame + len, GetLinkedItems: async () => (types.length > 1 ? [colorable('linked sound')] : []) }));
        },
        CreateEmptyTimeline: async () => tl,
    };
    const project = {
        GetName: async () => 'My Project', GetUniqueId: async () => 'p1',
        GetMediaPool: async () => pool, GetCurrentTimeline: async () => tl, SetCurrentTimeline: async () => true,
    };
    // Other project timelines (nested-timeline tests): each needs GetMediaPoolItem, like Resolve's.
    project.GetTimelineCount = async () => timelines.length;
    project.GetTimelineByIndex = async i => timelines[i - 1];
    const resolve = { EXPORT_OTIO: 'otio', EXPORT_NONE: 'none', NORMALIZE_AUDIO_SET_LEVEL_INDEPENDENT: 'independent', GetProjectManager: async () => ({ GetCurrentProject: async () => project }) };
    resolve.GetCurrentPage = async () => 'edit';
    const wi = { Initialize: async () => true, GetResolve: async () => resolve };
    return { wi, log, root, tl, pool };
}

module.exports = { fakeResolve };
