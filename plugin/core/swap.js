// Swap clip: the clip selected on the Resolve timeline is replaced by a file, in the same place and
// with the same look. The new clip is placed past the end of the timeline and only then moved onto
// the old one, so the old clip is never gone before the new one is there.
// The order and the odd steps come from how Resolve 21.2.2 behaves: see chunk 338.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { frameRate, clipSeconds, describeTarget, timecodeToFrames } = require('./resolve');

const MIN_VERSION = [21, 1, 2];
const MAX_SELECTED = 20;
const NOTHING = 'Nothing was swapped.';
const CHANGED = 'The timeline changed since the swap. Use Ctrl+Z in Resolve.';

// The source frames that go into a spot of `spot` timeline frames, and the frames they fill there.
// part: { start, end } in seconds (In / Out), or null for a random part.
function swapPart({ spot, fps, srcFps, srcFrames, part, random = Math.random }) {
    const a = part ? Math.max(0, Math.min(srcFrames - 1, Math.round(part.start * srcFps))) : 0;
    const b = part ? Math.max(a + 1, Math.min(srcFrames, Math.round(part.end * srcFps))) : srcFrames;
    const take = Math.min(b - a, Math.ceil(spot * srcFps / fps - 1e-6));
    const startFrame = part ? a : a + Math.floor(random() * (b - a - take + 1));
    return { startFrame, endFrame: startFrame + take, length: Math.min(spot, Math.max(1, Math.floor(take * fps / srcFps + 1e-6))) };
}

async function hostProblem(bridge) {
    bridge.version ||= await (await bridge.connect()).GetVersion?.();
    const v = bridge.version || [0];
    const at = MIN_VERSION.findIndex((n, i) => Number(v[i]) !== n);
    if (at >= 0 && !(Number(v[at]) > MIN_VERSION[at])) return 'Swap needs Resolve 21.1.2 or newer.';
    return ['edit', 'cut'].includes(await bridge.resolve.GetCurrentPage()) ? '' : 'Open the Edit or Cut page to swap.';
}

async function linked(item, type) {
    const out = [];
    for (const other of (await item.GetLinkedItems()) || []) if (await other.GetType() === type) out.push(other);
    return out;
}

async function timelineSelection(bridge) {
    try {
        const target = await bridge.currentTarget();
        const tl = target?.tl;
        const items = tl && await tl.GetSelectedClips();
        if (!items?.length) return { state: 'none' };
        const problem = await hostProblem(bridge);
        if (problem) return { state: 'blocked', why: problem };
        if (items.length > MAX_SELECTED) return { state: 'several' };

        // A picture and the sounds linked to it count as one clip.
        let main = items[0], type = await main.GetType();
        if (items.length > 1) {
            const types = [];
            for (const item of items) types.push(await item.GetType());
            const pictures = items.filter((_, i) => types[i] === 'video');
            if (pictures.length !== 1) return { state: 'several' };
            [main, type] = [pictures[0], 'video'];
            const own = new Set();
            for (const sound of await linked(main, 'audio')) own.add(await sound.GetUniqueId());
            for (const item of items) if (item !== main && !own.has(await item.GetUniqueId())) return { state: 'several' };
        }
        let file = null;
        if (type === 'video' || type === 'audio') {
            try { file = await (await main.GetMediaPoolItem())?.GetClipProperty('File Path'); } catch { /* "Item is not a media" */ }
        }
        if (!file) return { state: 'blocked', why: 'Only video, picture and sound clips can be swapped.' };

        const fps = await frameRate(tl, target.project);
        const picture = type === 'video';
        return {
            state: 'one', id: await main.GetUniqueId(), name: await main.GetName(),
            seconds: (await main.GetEnd() - await main.GetStart()) / fps,
            picture, sound: !picture || (await linked(main, 'audio')).length > 0,
            fusion: picture && (await main.GetFusionCompCount()) > 0,
            projectId: target.projectId, timelineId: target.timelineId,
        };
    } catch {
        return { state: 'none' };
    }
}

// The transitions that sit on the start or end edge of [start, end) on one track.
async function transitionsOn(tl, type, track, start, end) {
    const out = [];
    for (const item of (await tl.GetItemListInTrack(type, track)) || []) {
        if (await item.GetType() !== 'transition') continue;
        const from = await item.GetStart(), to = await item.GetEnd();
        for (const [position, edge] of [['start', start], ['end', end]]) {
            if (from > edge || to < edge) continue;
            const p = await item.GetProperty();
            out.push({ position, type: p.TransitionType, category: p.TransitionCategory, alignment: p.TransitionAlignment, duration: p.TransitionDuration });
        }
    }
    return out;
}

// Everything about one timeline item that the swap and the swap back need.
async function readPiece(tl, item) {
    const [type, track] = await item.GetTrackTypeAndIndex();
    const start = await item.GetStart(), end = await item.GetEnd();
    const pool = await item.GetMediaPoolItem();
    return {
        item, id: await item.GetUniqueId(), type, track, start, end,
        name: await item.GetName(), pool, left: await markerBase(item, pool),
        from: await item.GetSourceStartFrame(), to: await item.GetSourceEndFrame(),
        speed: (await item.GetSpeed?.())?.Percentage ?? 100,
        fades: (await item.GetFades?.()) || {},
        color: (await item.GetClipColor()) || '',
        flags: (await item.GetFlagList()) || [],
        markers: (await item.GetMarkers()) || {},
        transitions: await transitionsOn(tl, type, track, start, end),
        props: type === 'audio' ? (await item.GetProperty()) || {} : null,
    };
}

const hasMarks = p => !!(p.color || p.flags.length || Object.keys(p.markers).length);

// Resolve 21.2.2 draws a clip marker at (its number - GetLeftOffset()): the number belongs to the file,
// not to the clip. A still is the exception: it counts from the clip start.
async function markerBase(item, pool) {
    return await pool?.GetClipProperty('Type') === 'Still' ? 0 : item.GetLeftOffset();
}

// Copied markers keep their numbers, so they would move or vanish with another part of another file.
// length: take only the markers that showed on the old clip and fit in so many frames. 0 = take all.
async function setMarkers(item, old, length) {
    const markers = Object.entries(old.markers);
    if (!markers.length) return true;
    const base = await markerBase(item, await item.GetMediaPoolItem());
    await item.DeleteMarkersByColor('All');
    for (const [frame, m] of markers) {
        const at = frame - old.left;
        if (length && (at < 0 || at >= length)) continue;
        if (!await item.AddMarker(at + base, m.color, m.name, m.note, m.duration, m.customData)) return false;
    }
    return true;
}

// Copies the look of `source` onto `item`, where `old` is what the clip looked like before.
async function copyLook(source, item, old, length = 0) {
    const options = { [old.type === 'video' ? 'allVideoAttributes' : 'allAudioAttributes']: true, ...(hasMarks(old) ? { allClipAttributes: true } : {}) };
    if (!await source.CopyAttributes([item], options)) return false;
    if (!old.color && await item.GetClipColor()) await item.ClearClipColor();
    return setMarkers(item, old, length);
}

async function setFades(item, fades, length) {
    if (!fades.FadeIn && !fades.FadeOut) return true;
    return item.SetFades({ FadeIn: Math.min(fades.FadeIn || 0, length), FadeOut: Math.min(fades.FadeOut || 0, length) });
}

// Volume, pan and pitch can be read back. They matter where there is no new sound to copy from
// (after "Remove old sound"). EQ and audio effects cannot be read, so those are lost then.
async function setSoundProps(item, props) {
    const now = (await item.GetProperty()) || {};
    for (const [key, value] of Object.entries(props)) {
        if (/^Audio(Volume|Pan|Pitch)/.test(key) && now[key] !== value && !await item.SetProperty(key, value)) return false;
    }
    return true;
}

async function assertUnlocked(tl, pieces) {
    for (const p of pieces) {
        if (await tl.GetIsTrackLocked(p.type, p.track)) throw new Error(`Track ${p.type === 'video' ? 'V' : 'A'}${p.track} is locked. ${NOTHING}`);
    }
}

/** @param {{ id: string, type: string, track: number, start: number, end: number }} piece */
async function itemAtPosition(tl, piece) {
    const item = (await tl.GetItemsByUniqueIds([piece.id]))?.[0];
    if (!item) return null;
    const [type, track] = await item.GetTrackTypeAndIndex();
    return type === piece.type && track === piece.track
        && await item.GetStart() === piece.start && await item.GetEnd() === piece.end ? item : null;
}

async function hasUnexpectedOverlap(tl, piece, allowedIds) {
    for (const item of (await tl.GetItemListInTrack(piece.type, piece.track)) || []) {
        if (await item.GetType() === 'transition' || allowedIds.has(await item.GetUniqueId())) continue;
        if (await item.GetStart() < piece.end && await item.GetEnd() > piece.start) return true;
    }
    return false;
}

async function freeTrack(tl, types) {
    let count = Infinity;
    for (const type of types) count = Math.min(count, await tl.GetTrackCount(type));
    for (let n = 1; n <= count; n++) {
        let locked = false;
        for (const type of types) locked ||= await tl.GetIsTrackLocked(type, n);
        if (!locked) return n;
    }
    throw new Error(`Unlock a track first. ${NOTHING}`);
}

// Appends past the end of the timeline. Returns the item, or null when nothing really arrived there.
async function appendPastEnd(tl, pool, fps, info) {
    const recordFrame = await tl.GetEndFrame() + Math.round(fps);
    const item = (await pool.AppendToTimeline([{ ...info, recordFrame }]))?.[0];
    if (!item) return null;
    try { return await item.GetStart() === recordFrame ? item : null; } catch { return null; }
}

// Only the original source can leave a tail. A new edit may already occupy the gap.
async function leftovers(tl, piece, keepIds) {
    const out = [];
    for (const item of (await tl.GetItemListInTrack(piece.type, piece.track)) || []) {
        if (await item.GetType() === 'transition' || keepIds.has(await item.GetUniqueId())) continue;
        const start = await item.GetStart(), end = await item.GetEnd();
        if (start < piece.start || end > piece.end) continue;
        if (start !== piece.start && end !== piece.end) throw new Error(CHANGED);
        const pool = await item.GetMediaPoolItem();
        if (pool !== piece.pool) {
            const id = await piece.pool?.GetUniqueId?.();
            if (!id || id !== await pool?.GetUniqueId?.()) throw new Error(CHANGED);
        }
        out.push(item);
    }
    return out;
}

async function addTransitions(item, piece, start, end, notes) {
    for (const { position, ...options } of piece.transitions) {
        if (position === 'start' ? start !== piece.start : end !== piece.end) continue;
        if (!await item.AddTransition({ ...options, position })) notes.push('A transition could not be put back.');
    }
}

// Runs one step that comes after the point of no return: it is reported, never thrown.
// About 1.8 s after a file is first used, Resolve moves the playhead to the end of the appended clip, when the
// swap has already put it back. Until then it is put back again, but only from where that clip was
// placed (`from`), so a playhead the user moves is left alone. The next job in the queue ends this.
async function holdPlayhead(bridge, target, timecode, from, fps) {
    const { tl } = target;
    try { await tl.SetCurrentTimecode(timecode); } catch { /* the swap is done */ }
    if (timecodeToFrames(timecode, fps) >= from) return;
    const check = async () => {
        try {
            if (timecodeToFrames(await tl.GetCurrentTimecode(), fps) < from) return;
            await bridge.checkTarget(target);
            await tl.SetCurrentTimecode(timecode);
        } catch { /* another timeline or project */ }
    };
    let on = true;
    const release = () => { on = false; return running.then(check); };
    const running = (async () => {
        for (let i = 0; on && i < 15; i++) {
            await new Promise(done => setTimeout(done, 200).unref());
            if (on) await check();
        }
        if (bridge.releasePlayhead === release) bridge.releasePlayhead = null;
    })();
    bridge.releasePlayhead = release;
}

async function attempt(notes, text, job) {
    try { if (await job() === false) notes.push(text); } catch { notes.push(text); }
}

async function exportFusion(item) {
    const out = [];
    const count = await item.GetFusionCompCount();
    for (let i = 1; i <= count; i++) {
        const file = path.join(os.tmpdir(), `stockbrowser-swap-${process.pid}-${i}.comp`);
        try {
            if (!await item.ExportFusionComp(file, i)) throw new Error(`The Fusion composition could not be saved. ${NOTHING}`);
            out.push(fs.readFileSync(file, 'utf8'));
        } finally { fs.rmSync(file, { force: true }); }
    }
    return out;
}

async function importFusion(item, texts) {
    for (const [i, text] of texts.entries()) {
        const file = path.join(os.tmpdir(), `stockbrowser-swap-${process.pid}-${i + 1}.comp`);
        try {
            fs.writeFileSync(file, text);
            if (!await item.ImportFusionComp(file)) return false;
        } finally { fs.rmSync(file, { force: true }); }
    }
    return true;
}

// what: 'both', 'sound' or 'picture'. part: In / Out in seconds, null = a random part.
// noSound: the new file counts as silent (GIFs). confirmFusion(): asked before a Fusion composition is lost.
async function swapClip(bridge, filePath, kind, { status, id, what = 'both', part = null, bin, color = '', noSound = false, confirmFusion } = {}) {
    // Checks: nothing has changed yet.
    const manager = await (await bridge.connect())?.GetProjectManager();
    const target = await bridge.checkTarget(status, manager);
    const { tl, project } = target;
    const problem = await hostProblem(bridge);
    if (problem) throw new Error(`${problem} ${NOTHING}`);
    const selected = tl && (await tl.GetItemsByUniqueIds([id]))?.[0];
    if (!selected) throw new Error(`The selected clip is no longer on the timeline. ${NOTHING}`);
    const first = await readPiece(tl, selected);
    const sounds = first.type === 'audio' ? [first] : [];
    for (const item of await linked(selected, 'audio')) sounds.push(await readPiece(tl, item));

    let wantPicture = what !== 'sound' && kind !== 'audio' && first.type === 'video';
    let wantSound = what !== 'picture' && (kind === 'audio' || (kind !== 'image' && !noSound)) && sounds.length > 0;
    if (!wantPicture && !wantSound) {
        const soundAsked = what === 'sound' || kind === 'audio';
        throw new Error(`${soundAsked && !sounds.length ? 'The timeline clip has no sound.' : first.type === 'audio' ? 'Only the sound is selected.' : 'This video has no sound to place.'} ${NOTHING}`);
    }
    const oldPicture = first.type === 'video' ? selected : (await linked(selected, 'video'))[0] || null;
    await assertUnlocked(tl, [...(wantPicture ? [first] : []), ...(wantSound ? sounds : [])]);
    let fusion = [];
    if (wantPicture && await selected.GetFusionCompCount() > 0) {
        if (!await confirmFusion?.()) return { cancelled: true };
        fusion = await exportFusion(selected);
    }

    const check = () => bridge.checkTarget(target, manager);
    const fps = await frameRate(tl, project);
    const { item: clip, imported } = await bridge.mediaPoolItem(filePath, kind, bin, project, check, color);
    const oldSound = sounds[0];
    const main = wantPicture ? first : oldSound;
    const spot = main.end - main.start;
    const still = kind === 'image' || await clip.GetClipProperty('Type') === 'Still';
    let source = null, srcFps = fps, length = spot;
    if (!still) {
        srcFps = Number(await clip.GetClipProperty('FPS')) || fps;
        const srcFrames = Number(await clip.GetClipProperty('Frames')) || Math.round(await clipSeconds(clip, fps) * srcFps);
        if (!srcFrames) throw new Error(`The length of the new clip could not be read. ${NOTHING}`);
        ({ length, ...source } = swapPart({ spot, fps, srcFps, srcFrames, part }));
    }

    // The new clip goes on out of the way. Until it is moved, a failure only has to remove it again.
    const pool = await project.GetMediaPool();
    const timecode = await tl.GetCurrentTimecode();
    const placedFrom = await tl.GetEndFrame() + Math.round(fps); // as in appendPastEnd
    const track = await freeTrack(tl, wantPicture && wantSound ? ['video', 'audio'] : [wantPicture ? 'video' : 'audio']);
    const made = [];
    const fail = why => { throw new Error(`${why} ${NOTHING}`); };
    let newPicture = null, newSound = null, soundAt, soundEnd;
    try {
        await check();
        const info = { mediaPoolItem: clip, trackIndex: track, ...source };
        if (!(wantPicture && wantSound)) info.mediaType = wantPicture ? 1 : 2;
        const placed = await appendPastEnd(tl, pool, fps, info);
        if (!placed) fail(!wantPicture && kind !== 'audio' ? 'This video has no sound to place.' : 'Resolve refused to place the clip on the timeline.');
        made.push(placed);
        if (wantPicture) {
            newPicture = placed;
            const own = wantSound ? await linked(placed, 'audio') : [];
            made.push(...own);
            newSound = own[0] || null;
        } else newSound = placed;

        const at = await placed.GetStart();
        let got = await placed.GetEnd() - at;
        if (still ? got !== length : got > length) {
            if (!await placed.SetEnd(at + length)) fail('Resolve could not trim the new clip.');
            got = await placed.GetEnd() - at;
            if (still ? got !== length : got > length) fail('Resolve could not trim the new clip.');
        }
        length = got;

        // The new sound only covers what the old one covered, or it would overwrite a neighbour.
        if (newSound) {
            soundAt = wantPicture ? Math.max(first.start, oldSound.start) : oldSound.start;
            soundEnd = wantPicture ? Math.min(first.start + length, oldSound.end) : oldSound.start + length;
            if (soundEnd <= soundAt) {
                if (!await tl.DeleteClips([newSound])) fail('Resolve could not trim the new sound.');
                newSound = null;
            } else {
                const base = wantPicture ? first.start : oldSound.start; // the spot's frame that now sits at `at`
                if (soundAt > base && !await newSound.SetStart(at + soundAt - base, false, false)) fail('Resolve could not trim the new sound.');
                if (await newSound.GetEnd() > at + soundEnd - base && !await newSound.SetEnd(at + soundEnd - base, false, false)) fail('Resolve could not trim the new sound.');
            }
        }

        for (const [item, old, len] of [[newPicture, first, length], [newSound, oldSound, soundEnd - soundAt]]) {
            if (!item) continue;
            if (!await copyLook(old.item, item, old, len)) fail('Resolve could not copy the look of the old clip.');
            if (!await setFades(item, old.fades, len)) fail('Resolve could not set the fades.');
        }

        await check();
        for (const old of [...(newPicture ? [first] : []), ...(newSound ? sounds : [])]) {
            if (!await itemAtPosition(tl, old)) fail('The timeline clip changed meanwhile.');
        }

        const lead = newPicture || newSound, leadOld = newPicture ? first : oldSound;
        const leadAt = newPicture ? first.start : soundAt;
        const together = !(newPicture && newSound) || first.track === oldSound.track;
        if (!await lead.SetPosition({ trackIndex: leadOld.track, startFrame: leadAt }, together)) fail('Resolve could not move the new clip into place.');
        // From here on the new clip is in place.
        if (!together) {
            let moved = false;
            try {
                await check();
                if (await itemAtPosition(tl, oldSound)) moved = await newSound.SetPosition({ trackIndex: oldSound.track, startFrame: soundAt }, false);
            } catch { /* the old sound stays */ }
            if (!moved) {
                await tl.DeleteClips([newSound]);
                newSound = null;
                wantSound = 'failed';
            }
        }
    } catch (error) {
        const left = made.filter(Boolean);
        if (left.length) await tl.DeleteClips(left);
        throw error;
    }

    const soundFailed = wantSound === 'failed';
    const notes = [];
    const newItems = [newPicture, newSound].filter(Boolean);
    // What was replaced, and the sounds that stayed.
    const replaced = [...(newPicture ? [first] : []), ...(newSound ? sounds : [])];
    const kept = newSound ? [] : sounds;

    let soundChanged = false;
    await attempt(notes, 'A rest of the old clip could not be removed.', async () => {
        const keep = new Set();
        for (const item of newItems) keep.add(await item.GetUniqueId());
        for (const old of kept) keep.add(old.id);
        const rest = [];
        for (const piece of [newPicture && first, newSound && oldSound]) if (piece) rest.push(...await leftovers(tl, piece, keep));
        if (newSound) {
            for (const other of sounds.slice(1)) {
                const now = await itemAtPosition(tl, other);
                if (now) rest.push(now);
                else soundChanged = true;
            }
        }
        const cleaned = !rest.length || await tl.DeleteClips(rest);
        return cleaned && !soundChanged;
    });
    const link = newPicture ? [newPicture, ...(newSound ? [] : kept.map(k => k.item))] : [oldPicture, newSound].filter(Boolean);
    if (!(newPicture && newSound) && link.length > 1) await attempt(notes, 'Picture and sound could not be linked.', () => tl.SetClipsLinked(link, true));
    if (newPicture) await attempt(notes, 'A transition could not be put back.', () => addTransitions(newPicture, first, first.start, first.start + length, notes));
    if (newSound) await attempt(notes, 'A transition could not be put back.', () => addTransitions(newSound, oldSound, soundAt, soundEnd, notes));
    await holdPlayhead(bridge, target, timecode, placedFrom, fps);

    bridge.lastSwap = null;
    await attempt(notes, 'Swap back is not available. Use Ctrl+Z in Resolve.', async () => {
        if (soundChanged) return false;
        const placed = [];
        for (const item of newItems) {
            const [type, at] = await item.GetTrackTypeAndIndex();
            placed.push({ item, type, track: at, id: await item.GetUniqueId(), start: await item.GetStart(), end: await item.GetEnd() });
        }
        bridge.lastSwap = { projectId: target.projectId, timelineId: target.timelineId, old: replaced, placed, kept, oldPicture: newPicture ? null : oldPicture, fusion };
    });

    return {
        name: main.name,
        from: source && source.startFrame / srcFps,
        to: source && source.endFrame / srcFps,
        empty: (spot - length) / fps,
        keptSound: what === 'both' && !!newPicture && kept.length > 0,
        soundFailed,
        notes: [...new Set(notes)],
        imported,
        destination: await describeTarget(target).catch(() => ({ projectId: target.projectId })),
    };
}

// The last swap, when its project and timeline are still the open ones.
async function lastSwapHere(bridge, gone) {
    const swap = bridge.lastSwap;
    if (!swap) throw new Error(gone);
    const target = await bridge.checkTarget();
    if (target.projectId !== swap.projectId || target.timelineId !== swap.timelineId) throw new Error(gone);
    return { swap, target, tl: target.tl };
}

async function removeOldSound(bridge) {
    const none = 'There is no old sound to remove.';
    const { swap, target, tl } = await lastSwapHere(bridge, none);
    if (!swap.kept.length) throw new Error(none);
    await assertUnlocked(tl, swap.kept);
    await bridge.checkTarget(target);
    const items = [];
    for (const piece of swap.kept) {
        const item = await itemAtPosition(tl, piece);
        if (!item) throw new Error(CHANGED);
        items.push(item);
    }
    if (!await tl.DeleteClips(items)) throw new Error('Resolve could not remove the old sound.');
    swap.old.push(...swap.kept);
    swap.kept = [];
    return { removed: items.length };
}

async function swapBack(bridge) {
    const { swap, target, tl } = await lastSwapHere(bridge, CHANGED);
    const newIds = new Set(swap.placed.map(p => p.id));
    const changed = () => new Error(CHANGED);
    const checkRestore = async () => {
        for (const piece of swap.placed) {
            if (!await itemAtPosition(tl, piece)) throw changed();
        }
        for (const old of swap.old) {
            if (await hasUnexpectedOverlap(tl, old, newIds)) throw changed();
        }
        await assertUnlocked(tl, swap.old);
    };
    await checkRestore();

    const fps = await frameRate(tl, target.project);
    const pool = await target.project.GetMediaPool();
    const timecode = await tl.GetCurrentTimecode();
    const placedFrom = await tl.GetEndFrame() + Math.round(fps); // as in appendPastEnd
    const back = []; // { old, item }
    try {
        // Every old piece is built again past the end before anything on the timeline is touched.
        for (const old of swap.old) {
            const info = { mediaPoolItem: old.pool, mediaType: old.type === 'video' ? 1 : 2, trackIndex: await freeTrack(tl, [old.type]) };
            if (await old.pool.GetClipProperty('Type') !== 'Still') Object.assign(info, { startFrame: old.from, endFrame: old.to });
            const item = await appendPastEnd(tl, pool, fps, info);
            if (!item) throw changed();
            back.push({ old, item });
            if (old.speed !== 100 && !await item.SetSpeed({ Percentage: old.speed })) throw changed();
            const at = await item.GetStart();
            if (await item.GetEnd() - at !== old.end - old.start && !await item.SetEnd(at + old.end - old.start, false, false)) throw changed();
            if (await item.GetEnd() - at !== old.end - old.start) throw changed();
            const source = swap.placed.find(p => p.type === old.type);
            if (source && !await copyLook((await tl.GetItemsByUniqueIds([source.id]))[0], item, old)) throw changed();
        }
        await bridge.checkTarget(target);
        await checkRestore();
        const lead = back[0];
        if (!await lead.item.SetPosition({ trackIndex: lead.old.track, startFrame: lead.old.start }, false)) throw changed();
    } catch {
        if (back.length) await tl.DeleteClips(back.map(b => b.item));
        throw changed();
    }

    const notes = [];
    bridge.lastSwap = null;
    const failed = [];
    for (const b of back.slice(1)) {
        let moved = false;
        try {
            await bridge.checkTarget(target);
            const placed = swap.placed.find(p => p.type === b.old.type && p.track === b.old.track);
            if (!await hasUnexpectedOverlap(tl, b.old, newIds) && (!placed || await itemAtPosition(tl, placed))) {
                moved = await b.item.SetPosition({ trackIndex: b.old.track, startFrame: b.old.start }, false);
            }
        } catch { /* reported below */ }
        if (!moved) failed.push(b);
    }
    // A piece that could not move: the new clip in its place stays, the copy past the end goes.
    if (failed.length) {
        notes.push('A part of the old clip could not be put back. Use Ctrl+Z in Resolve.');
        await tl.DeleteClips(failed.map(b => b.item));
    }
    const restored = back.filter(b => !failed.includes(b));
    await attempt(notes, 'A rest of the new clip could not be removed.', async () => {
        const rest = [];
        for (const p of swap.placed) {
            if (failed.some(b => b.old.type === p.type)) continue;
            const item = (await tl.GetItemsByUniqueIds([p.id]))?.[0];
            if (item && !await itemAtPosition(tl, p)) return false;
            if (item) rest.push(item);
        }
        return !rest.length || tl.DeleteClips(rest);
    });

    const picture = restored.find(b => b.old.type === 'video')?.item || swap.oldPicture;
    const sounds = [...restored.filter(b => b.old.type === 'audio').map(b => b.item), ...swap.kept.map(k => k.item)];
    if (picture && sounds.length) await attempt(notes, 'Picture and sound could not be linked.', () => tl.SetClipsLinked([picture, ...sounds], true));
    for (const { old, item } of restored) {
        if (old.props) await attempt(notes, 'The volume could not be set.', () => setSoundProps(item, old.props));
        await attempt(notes, 'The fades could not be set.', () => setFades(item, old.fades, old.end - old.start));
        await attempt(notes, 'A transition could not be put back.', () => addTransitions(item, old, old.start, old.end, notes));
        if (old.type === 'video' && swap.fusion.length) await attempt(notes, 'The Fusion composition could not be put back.', () => importFusion(item, swap.fusion));
    }
    await holdPlayhead(bridge, target, timecode, placedFrom, fps);
    return { notes: [...new Set(notes)] };
}

// AppendToTimeline leaves the Cut page for the Edit page (Resolve 21.2.2): go back afterwards.
const keepPage = job => async (bridge, ...args) => {
    const resolve = await bridge.connect();
    const page = await resolve?.GetCurrentPage();
    try { return await job(bridge, ...args); }
    finally { try { if (page === 'cut') await resolve.OpenPage('cut'); } catch { /* the swap is done */ } }
};

module.exports = { swapPart, timelineSelection, swapClip: keepPage(swapClip), removeOldSound, swapBack: keepPage(swapBack) };
