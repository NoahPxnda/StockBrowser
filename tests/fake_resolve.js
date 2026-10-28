// A small fake of Resolve's object model, for ResolveBridge tests.
function fakeResolve({ clips = [], tracks = { video: [[]], audio: [[]] }, playhead = '01:00:10:00', fps = 24, clipFps = null } = {}) {
    const log = [];
    const mkClip = p => ({ path: p, GetClipProperty: async k => (k === 'File Path' ? p : k === 'FPS' ? clipFps : null) });
    const mkFolder = (name, clipList = [], subs = []) => ({
        name, clips: clipList, subs,
        GetName: async () => name, GetClipList: async () => clipList, GetSubFolderList: async () => subs,
    });
    const root = mkFolder('Master', clips.map(mkClip));
    let current = root;
    const tl = {
        tracks, playhead,
        GetName: async () => 'Timeline 1',
        GetSettings: async () => ({ timelineFrameRate: String(fps) }),
        GetCurrentTimecode: async () => tl.playhead,
        SetCurrentTimecode: async tc => { tl.playhead = tc; return true; },
        GetStartFrame: async () => 86400,
        GetTrackCount: async t => tracks[t].length,
        GetIsTrackLocked: async () => false,
        GetItemListInTrack: async (t, i) => tracks[t][i - 1].map(([s, e]) => ({ GetStart: async () => s, GetEnd: async () => e })),
        AddTrack: async t => { tracks[t].push([]); log.push(['AddTrack', t]); return true; },
    };
    const pool = {
        GetRootFolder: async () => root,
        GetCurrentFolder: async () => current,
        SetCurrentFolder: async f => { current = f; return true; },
        AddSubFolder: async (parent, name) => { const f = mkFolder(name); parent.subs.push(f); log.push(['AddSubFolder', name]); return f; },
        ImportMedia: async paths => { const c = paths.map(mkClip); current.clips.push(...c); log.push(['ImportMedia', current.name, paths[0]]); return c; },
        AppendToTimeline: async infos => {
            log.push(['Append', infos[0]]);
            const i = infos[0];
            const len = 240;
            tracks[i.mediaType === 2 ? 'audio' : 'video'][i.trackIndex - 1].push([i.recordFrame, i.recordFrame + len]);
            return [{ GetEnd: async () => i.recordFrame + len }];
        },
        CreateEmptyTimeline: async () => tl,
    };
    const project = {
        GetName: async () => 'My Project', GetUniqueId: async () => 'p1',
        GetMediaPool: async () => pool, GetCurrentTimeline: async () => tl, SetCurrentTimeline: async () => true,
    };
    const resolve = { GetProjectManager: async () => ({ GetCurrentProject: async () => project }) };
    const wi = { Initialize: async () => true, GetResolve: async () => resolve };
    return { wi, log, root, tl };
}

module.exports = { fakeResolve };
