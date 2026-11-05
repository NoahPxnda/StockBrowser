// Editing groups by hand. Your answers are kept in the same grouping overrides the AI writes (groupOverrides), so they
// win over the folder layout and over earlier AI answers, and nothing on disk is touched:
//   shows { seriesKey: name }   clips { path: show }   kinds { path: kind }   albums { path: { album, artist, disc? } }
//   dividers { path: label }  a line before this track in an open album ('' hides the automatic one; panel only)
//   packs { path: name }        franchise { path: music franchise }
//   sections { path: name }  the section of a music franchise an album sits in (order: groupMeta[..].sections; panel only)
//   groupMeta { showKey(name): { name, type?: 'franchise'|'group', tag?, mine? } }  a group's type and franchise tag
//   single { path: true }  a file taken out of every group      nofranchise { path: true }  an album kept out of a franchise
//   mine { key or path: true }  the answers that are yours (the card says "Edited by you", not "Grouped by AI")
// Paths are lower-case. Every function returns a NEW overrides object.

const KINDS = ['episode', 'ova', 'movie', 'special', 'clip'];
const { showKey } = require('./foldergroups');
const NAME_MAX = 80;
const lower = p => String(p).toLowerCase();
const clean = s => String(s || '').replace(/["*`#]/g, '').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX);

function copy(over = {}) {
    const out = { ...over };
    for (const k of ['shows', 'clips', 'kinds', 'episodeSeasons', 'albums', 'packs', 'franchise', 'single', 'nofranchise', 'mine', 'groupMeta', 'dividers', 'sections']) out[k] = { ...(over[k] || {}) };
    return out;
}

// target: { type: 'series' | 'season' | 'album' | 'pack' | 'franchise', showKeys: [], paths: [lower-case], artist }
// Renaming to the name of another group merges the two (same name = same group).
function rename(over, target, name, artist) {
    const nm = clean(name);
    if (!nm) throw new Error('Type a name first.');
    const o = copy(over);
    const mark = k => { o.mine[k] = true; };
    for (const p of target.paths) delete o.single[p];
    if (target.type === 'series' || target.type === 'season') {
        for (const k of target.showKeys) { o.shows[k] = nm; mark(k); }
        for (const p of target.paths) if (p in o.clips) { o.clips[p] = nm; mark(p); }
    } else if (target.type === 'album') {
        for (const p of target.paths) { o.albums[p] = { ...(o.albums[p] || {}), album: nm, artist: clean(artist) || (o.albums[p] && o.albums[p].artist) || target.artist || '' }; mark(p); }
    } else if (target.type === 'pack') {
        for (const p of target.paths) { o.packs[p] = nm; mark(p); }
    } else if (target.type === 'franchise') {
        for (const p of target.paths) { o.franchise[p] = nm; delete o.nofranchise[p]; mark(p); }
    } else throw new Error('That card cannot be renamed.');
    if (target.title && o.groupMeta[showKey(target.title)]) { // type and tag move with the name
        const from = showKey(target.title), to = showKey(nm);
        if (from !== to) {
            if (!o.groupMeta[to]) o.groupMeta[to] = { ...o.groupMeta[from], name: nm };
            else if ((o.groupMeta[from].sections || []).length) { // merge: the two section lists join
                const list = [...(o.groupMeta[to].sections || [])];
                for (const n of o.groupMeta[from].sections) if (!list.some(x => lower(x) === lower(n))) list.push(n);
                o.groupMeta[to] = { ...o.groupMeta[to], sections: list };
            }
            delete o.groupMeta[from];
        }
    }
    return o;
}

// An album joins a music franchise (a name; an empty name takes it out and keeps it out).
function setFranchise(over, paths, name) {
    const o = copy(over);
    const nm = clean(name);
    for (const p of paths) {
        if (nm && o.franchise[p] && showKey(o.franchise[p]) !== showKey(nm)) delete o.sections[p];
        if (nm) { o.franchise[p] = nm; delete o.nofranchise[p]; o.mine[p] = true; } else { delete o.franchise[p]; delete o.sections[p]; o.nofranchise[p] = true; }
    }
    return o;
}

// A group is a Franchise or a regular group (null: back to automatic). Kept under the show key as a hand answer.
function setGroupType(over, name, type) {
    if (type !== null && type !== 'franchise' && type !== 'group') throw new Error('Unknown group type.');
    const nm = clean(name);
    const k = showKey(nm);
    if (!k) throw new Error('Type a name first.');
    const o = copy(over);
    const e = { ...(o.groupMeta[k] || {}), name: nm, mine: true };
    if (type) e.type = type; else delete e.type;
    o.groupMeta[k] = e;
    return o;
}

// The short tag a franchise puts on its songs, albums and videos ("JOJO"); empty: the franchise name again.
function setFranchiseTag(over, name, tag) {
    const nm = clean(name);
    const k = showKey(nm);
    if (!k) throw new Error('Type a name first.');
    const t = String(tag || '').replace(/["*`#]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24);
    const o = copy(over);
    const e = { ...(o.groupMeta[k] || {}), name: nm, mine: true };
    if (t) e.tag = t; else delete e.tag;
    o.groupMeta[k] = e;
    return o;
}

// "Ungroup": every file of the card is a single file again, wherever the folders or the AI had put it.
// A franchise of albums only lets go of its albums (they stay albums).
function ungroup(over, target) {
    const o = copy(over);
    if (target.type === 'franchise') {
        for (const p of target.paths) { delete o.franchise[p]; delete o.sections[p]; o.nofranchise[p] = true; }
        return o;
    }
    for (const k of target.showKeys || []) delete o.shows[k];
    for (const p of target.paths) {
        for (const k of ['clips', 'kinds', 'episodeSeasons', 'albums', 'packs', 'franchise', 'dividers', 'sections']) delete o[k][p];
        delete o.mine[p];
        o.single[p] = true;
    }
    return o;
}

// "Move these videos to...": loose videos go under a show (kind: episode | ova | movie | special | clip; kept when
// the video already has one). items: [{ path, kind? }]
function placeVideos(over, items, name, kind) {
    const nm = clean(name);
    if (!nm) throw new Error('Type a name first.');
    if (kind && !KINDS.includes(kind)) throw new Error('Unknown kind.');
    const o = copy(over);
    for (const it of items) {
        const p = lower(it.path);
        o.clips[p] = nm;
        delete o.episodeSeasons[p];
        o.kinds[p] = kind || it.kind || o.kinds[p] || 'episode';
        delete o.single[p];
        o.mine[p] = true;
    }
    return o;
}

// "Make this a clip / OVA / episode": the video stays in its show and moves to another sub-group.
// items: [{ path, show }] (the show the video is in now).
function setKind(over, items, kind) {
    if (!KINDS.includes(kind)) throw new Error('Unknown kind.');
    const o = copy(over);
    for (const it of items) {
        const p = lower(it.path);
        const show = o.clips[p] || clean(it.show);
        if (!show) throw new Error('Move this video to a franchise first.');
        o.clips[p] = show;
        o.kinds[p] = kind;
        delete o.single[p];
        o.mine[p] = true;
    }
    return o;
}

// A divider line ("Disc 2") before this track in its open album. '' hides the automatic one. Panel only: never a bin or folder.
function setDivider(over, path, label) {
    const o = copy(over);
    o.dividers[lower(path)] = String(label || '').replace(/["*`#]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return o;
}

// A section of a music franchise: these albums (paths) move to section `name` ('' = no section). Keeps the order list.
function setSection(over, paths, franchise, name) {
    const o = copy(over);
    const nm = clean(name).slice(0, 40);
    for (const p of paths) {
        if (nm) { o.sections[p] = nm; o.mine[p] = true; } else delete o.sections[p];
    }
    const k = showKey(franchise);
    if (nm && k) {
        const e = { ...(o.groupMeta[k] || { name: clean(franchise) }) };
        const list = [...(e.sections || [])];
        if (!list.some(x => lower(x) === lower(nm))) list.push(nm);
        o.groupMeta[k] = { ...e, sections: list };
    }
    return o;
}

// Rename a section of a franchise (paths: all tracks of the franchise). Onto an existing section name it merges.
function renameSection(over, franchise, paths, from, to) {
    const nm = clean(to).slice(0, 40);
    if (!nm) throw new Error('Type a name first.');
    const o = copy(over);
    for (const p of paths) if (o.sections[p] && lower(o.sections[p]) === lower(from)) { o.sections[p] = nm; o.mine[p] = true; }
    const k = showKey(franchise);
    if (k && o.groupMeta[k]) {
        const list = [];
        for (const n of o.groupMeta[k].sections || []) { const m = lower(n) === lower(from) ? nm : n; if (!list.some(x => lower(x) === lower(m))) list.push(m); }
        if (!list.some(x => lower(x) === lower(nm))) list.push(nm);
        o.groupMeta[k] = { ...o.groupMeta[k], sections: list };
    }
    return o;
}

// Remove a section: its albums stay in the franchise, without a section.
function removeSection(over, franchise, paths, name) {
    const o = copy(over);
    for (const p of paths) if (o.sections[p] && lower(o.sections[p]) === lower(name)) delete o.sections[p];
    const k = showKey(franchise);
    if (k && o.groupMeta[k]) o.groupMeta[k] = { ...o.groupMeta[k], sections: (o.groupMeta[k].sections || []).filter(n => lower(n) !== lower(name)) };
    return o;
}

// An edit the Ask AI assistant proposed and the user confirmed (also used by the panel's hand edits' functions).
// target: editTargets(id, { whole: false }). edit: { action: rename | merge | ungroup | join, name, artist }.
function applyEdit(over, edit, target) {
    switch (edit.action) {
        case 'rename': case 'merge':
            if (target.type === 'season') throw new Error('Rename the show, not one season.');
            return rename(over, target, edit.name, edit.artist);
        case 'ungroup':
            if (target.type === 'season') throw new Error('Ungroup works on the whole show.');
            return ungroup(over, target);
        case 'join':
            if (target.type === 'season') return placeVideos(over, target.paths.map(p => ({ path: p, kind: target.kinds[p] })), edit.name);
            if (target.type === 'album') return setFranchise(over, target.paths, edit.name);
            throw new Error('Only a season or an album can join another group.');
        default: throw new Error('Unknown group edit.');
    }
}

module.exports = { applyEdit, setDivider, setSection, renameSection, removeSection, rename, ungroup, placeVideos, setKind, setFranchise, setGroupType, setFranchiseTag, KINDS, clean };
