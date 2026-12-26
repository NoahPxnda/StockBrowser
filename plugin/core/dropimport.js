// Files and folders dragged in from File Explorer: classify them (walkDrop), link them where they are,
// and group them as one organization edit (importDrop, planned by dropplan.js). Nothing on disk changes.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { entfilter, makeExcluder } = require('./sources/folders');
const { personalAlbum } = require('./organization');
const { FITS, COVER, PART, kindOf, norm: label, readDrop, planDrop, outcomeText } = require('./dropplan');

// Link types that decide a file's division; every other dropped path is linked as Auto.
const TYPED = ['texture', 'illustration', 'gif'];
const SUBS = /\.(srt|ass|vtt)$/i;
const NO_MEDIA = 'No video, audio or image files in this drop. Nothing added.';
const CHANGED = 'That group has changed. Refresh and select it again.';
const PERSONAL = 'Add to personal albums from Edit library.';
const AUDIO_PER_FOLDER = 5, LOOSE_PROBES = 200, PROBES = 120;
// A drop of more files than this reports progress, so the panel can show it and offer Stop.
const BIG = 500, STEP = 50;
const STOPPED = 'Stopped. Nothing from that drop was added.';
const NATURAL = new Intl.Collator(undefined, { numeric: true });

const norm = p => path.resolve(p).toLowerCase();
const inside = (file, root) => { const r = path.relative(norm(root), norm(file)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
const sizeOf = async file => { try { return (await fs.promises.stat(file)).size; } catch { return null; } };
const each = async (items, limit, fn) => {
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => { while (next < items.length) await fn(items[next++]); }));
};

const linkType = (files, division) => (TYPED.includes(division) && files.every(f => FITS[kindOf(path.basename(f))].includes(division)) ? division : 'auto');

// listed: the files the Library already shows ({ path }). division: the target's, when it has one.
// link entries: { path, type, files: new files under it, skip: duplicates and covers under it }.
async function walkDrop(paths, { settings = {}, listed = [], division = null, signal = null } = {}) {
    const plan = { link: [], file: [], duplicate: [], twins: [], already: [], refused: [], tops: [], counts: { covers: 0, subs: 0, notMedia: 0 } };
    const library = settings.libraryDir || '';
    const excluded = makeExcluder(settings.scanExclude);
    const known = new Set(listed.map(f => norm(f.path)));
    const byName = new Map();
    for (const f of listed) {
        const name = path.basename(f.path).toLowerCase();
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push(f.path);
    }
    const refuse = (file, reason) => plan.refused.push({ name: path.basename(file) || file, reason });

    // The folder index's own rules, so nothing is planned that it will not list.
    const walk = async (dir, depth, found) => {
        signal?.throwIfAborted();
        if (depth > 0 && (excluded(dir, path.basename(dir)) || (library && norm(dir) === norm(library)))) return;
        let entries;
        try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { if (!depth) refuse(dir, 'Folder cannot be read.'); return; }
        for (const e of entfilter(entries)) {
            const full = path.join(dir, e.name);
            if (e.isFile()) found.push(full);
            else if (e.isDirectory() && e.name.toLowerCase() !== 'youtube') await walk(full, depth + 1, found);
        }
    };

    const seen = new Set();
    for (const dropped of paths) {
        const top = path.resolve(dropped);
        if (path.parse(top).root === top) { refuse(top, 'Drop a folder, not a whole drive.'); continue; }
        let stat;
        try { stat = await fs.promises.stat(top); } catch { refuse(top, 'File not found.'); continue; }
        const dir = stat.isDirectory();
        let found = [top];
        if (dir) { found = []; await walk(top, 0, found); }
        plan.tops.push({ path: top, dir });

        const files = [], skip = [];
        for (const file of found) {
            signal?.throwIfAborted();
            if (seen.has(norm(file))) continue;
            seen.add(norm(file));
            const name = path.basename(file), kind = kindOf(name);
            if (dir && COVER.test(name)) { plan.counts.covers++; if (!known.has(norm(file))) skip.push(norm(file)); continue; }
            if (!kind) { plan.counts[SUBS.test(name) ? 'subs' : 'notMedia']++; refuse(file, 'Unsupported file type.'); continue; }
            if (name.startsWith('.')) { refuse(file, 'Hidden files are not shown in the Library.'); continue; }
            if (library && (norm(file) === norm(library) || inside(file, library))) { plan.already.push(name); continue; }
            if (known.has(norm(file))) { plan.file.push({ path: file }); continue; }
            const twins = byName.get(name.toLowerCase());
            if (twins) {
                const size = await sizeOf(file);
                if ((await Promise.all(twins.map(sizeOf))).includes(size)) {
                    plan.duplicate.push(name); plan.twins.push({ path: file, kind, size }); skip.push(norm(file)); continue;
                }
            }
            files.push(file);
        }
        if (files.length) plan.link.push({ path: top, type: linkType(files, division), files, skip: dir ? skip : [] });
    }
    return plan;
}

// Length from a WAV header (data size over byte rate), or null.
function wavDuration(file) {
    let handle;
    try {
        handle = fs.openSync(file, 'r');
        const head = Buffer.alloc(64 * 1024);
        const length = fs.readSync(handle, head, 0, head.length, 0);
        if (head.toString('latin1', 0, 4) !== 'RIFF' || head.toString('latin1', 8, 12) !== 'WAVE') return null;
        let rate = 0;
        for (let at = 12; at + 8 <= length;) {
            const id = head.toString('latin1', at, at + 4), size = head.readUInt32LE(at + 4);
            if (id === 'fmt ' && at + 20 <= length) rate = head.readUInt32LE(at + 16);
            if (id === 'data') return rate && size && size !== 0xffffffff ? size / rate : null;
            at += 8 + size + (size % 2);
        }
        return null;
    } catch { return null; }
    finally { if (handle !== undefined) fs.closeSync(handle); }
}

// The dropped tree dropplan reads: file nodes under their folders, drop order for tops, names within.
function treeOf(tops, files) {
    const tree = [];
    const dropped = new Set(tops.filter(t => t.dir).map(t => norm(t.path)));
    // The outermost dropped folder at or above a normalised folder ('' = none), remembered per folder: one pass over
    // the files however many folders were dropped.
    const owners = new Map();
    const ownerOf = dir => {
        if (!owners.has(dir)) { const up = path.dirname(dir); owners.set(dir, (up !== dir && ownerOf(up)) || (dropped.has(dir) ? dir : '')); }
        return owners.get(dir);
    };
    const filesOf = new Map();
    for (const f of files.values()) {
        const owner = ownerOf(path.dirname(norm(f.path)));
        if (owner) (filesOf.get(owner) || filesOf.set(owner, []).get(owner)).push(f);
    }
    for (const top of tops) {
        if (ownerOf(path.dirname(norm(top.path)))) continue; // inside another dropped folder
        if (!top.dir) { const f = files.get(norm(top.path)); if (f) tree.push(f); continue; }
        const root = { name: path.basename(top.path), path: top.path, dir: true, children: [] };
        const dirs = new Map([[norm(top.path), root]]);
        const folder = dir => {
            let node = dirs.get(norm(dir));
            if (!node) { node = { name: path.basename(dir), path: dir, dir: true, children: [] }; dirs.set(norm(dir), node); folder(path.dirname(dir)).children.push(node); }
            return node;
        };
        for (const f of filesOf.get(norm(top.path)) || []) folder(path.dirname(f.path)).children.push(f);
        for (const node of dirs.values()) node.children.sort((a, b) => NATURAL.compare(a.name, b.name));
        if (root.children.length) tree.push(root);
    }
    return tree;
}

// Cached lengths first; then a few probes, enough to tell music from sound and episodes from clips.
async function measure(tree, durations, signal) {
    const loose = [], probe = [];
    const timed = node => node.kind !== 'image' && !node.duplicate;
    const visit = node => {
        const files = node.children.filter(n => !n.dir && !n.duplicate);
        const audio = files.filter(f => f.kind === 'audio');
        const n = Math.min(AUDIO_PER_FOLDER, audio.length);
        for (let i = 0; i < n; i++) probe.push(audio[n === 1 ? 0 : Math.round(i * (audio.length - 1) / (n - 1))]);
        const video = files.find(f => f.kind === 'video');
        if (video) probe.push(video);
        for (const child of node.children) {
            if (child.dir) visit(child);
            else if (timed(child)) child.duration = durations.known(child.path) || null;
        }
    };
    for (const node of tree) {
        if (node.dir) visit(node);
        else if (timed(node)) { node.duration = durations.known(node.path) || null; if (node.kind === 'audio') loose.push(node); }
    }
    const todo = [...loose.slice(0, LOOSE_PROBES), ...probe].filter(f => !f.duration).slice(0, PROBES);
    await each(todo, 4, async f => { signal?.throwIfAborted(); try { f.duration = await durations.probe(f.path, f.kind) || null; } catch { f.duration = null; } });
}

// Asks which media types of a walked drop to add and takes the others out of the walk (new ones stay hidden under
// their link). Returns the measured files by path, so the plan sorts audio as the question did, or null when cancelled.
async function chooseTypes(walk, { listed, types, division, tab, durations, signal, choose }) {
    const known = new Map(listed.map(f => [norm(f.path), f]));
    const files = new Map();
    const add = (file, extra) => files.set(norm(file), { name: path.basename(file), path: file, kind: kindOf(path.basename(file)), duration: null, ...extra });
    for (const l of walk.link) for (const f of l.files) add(f, { topType: l.type });
    for (const { path: f } of walk.file) { const hit = known.get(norm(f)); add(f, { kind: hit.kind, topType: types[hit.top] }); }
    for (const t of walk.twins) add(t.path, { size: t.size, duplicate: true });
    await each([...files.values()], 32, async f => { signal?.throwIfAborted(); f.size ??= await sizeOf(f.path) || 0; });
    const tree = treeOf(walk.tops, files);
    await measure(tree, durations, signal);
    const parts = new Map(), counts = { video: 0, image: 0, sfx: 0, music: 0 };
    for (const f of readDrop(tree, { tab }).flatMap(row => row.files)) { parts.set(norm(f.path), PART[f.division]); counts[PART[f.division]]++; }
    if (!parts.size) return files;
    const picked = await choose(counts);
    signal?.throwIfAborted();
    if (!picked?.length) return null;
    const wanted = file => !parts.has(norm(file)) || picked.includes(parts.get(norm(file)));
    const left = walk.link.flatMap(l => l.files).filter(f => !wanted(f)).map(norm);
    walk.link = walk.link.map(l => ({ ...l, files: l.files.filter(wanted) })).filter(l => l.files.length).map(l => ({ ...l, type: linkType(l.files, division) }));
    if (walk.link.length) walk.link[0].skip.push(...left);
    walk.file = walk.file.filter(f => wanted(f.path));
    walk.twins = walk.twins.filter(t => wanted(t.path));
    walk.duplicate = walk.twins.map(t => path.basename(t.path));
    return files;
}

// The organization as dropplan reads it.
function snapshotOf(state) {
    const franchises = new Map();
    for (const g of state.groups.filter(g => g.role === 'umbrella' && ['video', 'music'].includes(g.division))) {
        const id = label(g.label.value);
        if (!franchises.has(id)) franchises.set(id, { label: g.label.value, umbrellas: {}, dividers: {} });
        const f = franchises.get(id);
        f.umbrellas[g.division] ||= g.id;
        if (f.umbrellas[g.division] !== g.id) continue;
        f.dividers[g.division] = state.sections.filter(x => x.groupId === g.id).map(x => x.label.value);
        f.color ||= g.color?.value;
    }
    return {
        franchises: [...franchises.values()],
        sets: state.groups.filter(g => g.role === 'set').map(g => ({ id: g.id, division: g.division, label: g.label.value, parent: g.parent?.value || null, section: g.section?.value || null, personal: !!personalAlbum(g), artist: g.metadata?.value?.artist || '' })),
        sections: state.sections.map(x => ({ id: x.id, groupId: x.groupId, label: x.label.value })),
    };
}

// Why a target cannot take a drop, checked before anything is linked.
function refusalFor(target, state) {
    if (target.type === 'group') {
        const g = state?.groups.find(g => g.id === target.id && g.role === 'set');
        return !g ? CHANGED : personalAlbum(g) ? PERSONAL : '';
    }
    if (target.type !== 'franchise' && target.type !== 'section') return '';
    const owners = (state?.groups || []).filter(g => g.role === 'umbrella' && label(g.label.value) === label(target.label)
        && (target.type === 'franchise' || g.division === target.division));
    const found = target.type === 'franchise' ? owners.length
        : owners.some(g => state.sections.some(x => x.groupId === g.id && label(x.label.value) === label(target.section)));
    return found ? '' : CHANGED;
}

// Reverses one drop's links and exclusions, leaving other links in place.
function unlink({ links, skips, restoredSkips = [] }, { settings, folderSource }) {
    if (!links.length && !skips.length && !restoredSkips.length) return;
    const gone = new Set(links.map(norm)), skipped = new Set(skips);
    const folderTypes = { ...settings.get('folderTypes') };
    for (const link of links) delete folderTypes[link];
    settings.update({
        linkedPaths: (settings.get('linkedPaths') || []).filter(p => !gone.has(norm(p))),
        folderTypes,
        linkSkip: [...new Set([...(settings.get('linkSkip') || []).filter(s => !skipped.has(s)), ...restoredSkips])],
    });
    folderSource.rescan('links');
}

// The last drop's tree, kept so the Just added column can re-plan it (gone after a restart).
let last = null;

// What the Just added column shows of one plan.
function viewOf(tree, { cards, outcome, leftOut }, refused, { state }) {
    // The real group behind a row, for its "Show" and "Edit album" links.
    const placed = new Map(state.placements.map(p => [p.assetKey, p.groupId.value]));
    const groupId = card => !card.ref ? null : !card.ref.startsWith('new:') ? card.ref : placed.get(card.tracks.find(t => t.kept)?.key) || null;
    return { rows: cards.map(c => c.id === '@card' ? c : { ...c, groupId: groupId(c) }), loose: outcome.looseParts, ungrouped: outcome.ungrouped, guessed: outcome.guessed,
        notes: { ...tree.counts, notMedia: refused.filter(r => r.reason === 'Unsupported file type.').map(r => r.name), leftOut: leftOut.length } };
}

// Overrides come from the renderer: the whole shape is checked before anything is planned.
function checkOverrides(overrides) {
    const plain = v => !!v && typeof v === 'object' && !Array.isArray(v);
    const text = (v, max) => typeof v === 'string' && v.length <= max;
    const rules = {
        role: v => ['season', 'album', 'sounds', 'images', 'loose', 'skip', 'into'].includes(v),
        division: v => v === 'music' || v === 'sfx',
        name: v => text(v, 200), artist: v => text(v, 80),
        franchise: v => v === null || text(v, 200), section: v => v === null || text(v, 200),
        off: v => Array.isArray(v) && v.length <= 100000 && v.every(k => text(k, 2000)),
        titles: v => plain(v) && Object.values(v).every(t => text(t, 200)),
    };
    if (!plain(overrides) || Object.values(overrides).some(o => !plain(o) || Object.entries(o).some(([k, v]) => !Object.hasOwn(rules, k) || !rules[k](v)))) throw new Error('That drop is not valid.');
}

// The last drop planned again with the user's corrections, still one Undo.
function replanDrop(dropId, overrides, { settings, organization, folderSource }) {
    const doc = organization.current();
    if (!dropId || last?.id !== dropId || doc.lastDrop?.id !== dropId) throw new Error('That drop can no longer be changed.');
    checkOverrides(overrides);
    const plan = planDrop(last.tree, last.target, snapshotOf(doc.undo), overrides);
    const old = settings.get('linkSkip') || [], previous = new Set(last.left);
    const kept = old.filter(s => !previous.has(s)), have = new Set(kept);
    const left = [...new Set(plan.leftOut.map(norm))].filter(s => !have.has(s));
    // The organization first: if it rejects the plan, no link changes.
    const next = organization.reapplyDrop(dropId, plan.edit, { skips: [...last.skips, ...left] });
    const changed = left.length !== previous.size || left.some(s => !previous.has(s));
    last.left = left;
    if (changed) {
        settings.update({ linkSkip: [...kept, ...left] });
        folderSource.rescan('links');
    }
    return { dropId, revision: next.revision, outcome: plan.outcome, view: viewOf(last.tree, plan, last.refused, next) };
}

// The whole drop (main.js stock:importDropped). Aborting deps.signal before the edit adds nothing.
async function importDrop(request, deps) {
    try { return await runDrop(request, deps); }
    catch (err) {
        if (!deps.signal?.aborted) throw err;
        // The stopped drop may have indexed files: reindex without them and say where the earlier drop's Undo now is.
        await index(deps);
        const doc = deps.organization.current();
        return { lastDrop: doc?.lastDrop ? doc.revision : null, outcome: { stopped: true }, text: STOPPED, dropId: null, revision: null, keys: [], ops: null,
            added: 0, linked: 0, filed: 0, duplicate: 0, refused: [], notFiled: '' };
    }
}

// A grouped search registers new files with the organization (no Scan again needed).
const index = ({ settings, folderSource }) => folderSource.search({ query: '', kind: 'video', page: 1, perPage: 1, groups: true }, { settings });

// Classify, link, index, plan, and one organization edit. choose(counts): which media types of a dropped folder to add, or null to cancel.
async function runDrop({ paths, target = null, targetGroupId = null, active = null },
    { settings, organization, folderSource, durations = { known: wavDuration, probe: () => null }, signal = null, onProgress = null, choose = null, dev = true }) {
    target ||= targetGroupId ? { type: 'group', id: targetGroupId }
        : active === 'music' ? { type: 'tab', division: 'music' } : active === 'audio' ? { type: 'tab', division: 'sfx' } : { type: 'grid' };
    if (target.type === 'group') target = { ...target, id: String(target.id).split(':').pop() };
    const result = (outcome, extra = {}) => ({ outcome, text: outcomeText(outcome), dropId: null, revision: null, keys: [], ops: null,
        added: 0, linked: 0, filed: 0, duplicate: 0, refused: [], notFiled: '', ...extra });
    const state = () => organization.store.load()?.state;
    const early = refusalFor(target, state());
    if (early) return result({ target, refused: early });

    const shown = async () => (await folderSource.libraryFiles(settings)).filter(folderSource.typeAllows(settings));
    const division = target.type === 'group' ? state().groups.find(g => g.id === target.id).division : target.division || null;
    const listed = await shown();
    const walk = await walkDrop(paths, { settings: { libraryDir: settings.get('libraryDir'), scanExclude: settings.get('scanExclude') }, listed, division, signal });
    signal?.throwIfAborted();
    if (!walk.link.length && !walk.file.length && !walk.twins.length && !walk.already.length) {
        const [only] = walk.refused;
        const text = walk.refused.length === 1 && only.reason !== 'Unsupported file type.' ? only.reason : NO_MEDIA;
        return result({ target, refused: text }, { refused: walk.refused });
    }
    let measured = null;
    if (choose && walk.tops.some(t => t.dir)) {
        // Audio sorts by the target's side as in planDrop: a group or a tab decides it.
        const tab = ['group', 'tab'].includes(target.type) ? division : null;
        measured = await chooseTypes(walk, { listed, types: settings.get('folderTypes') || {}, division, tab, durations, signal, choose });
        if (!measured) return result({ target, cancelled: true, refused: 'Nothing added.' });
    }

    // Read and written with no await in between, so two drops cannot lose each other's links.
    const drop = { id: randomUUID(), links: [], skips: [], restoredSkips: [] };
    if (walk.link.length) {
        const old = settings.get('linkedPaths') || [];
        const have = new Set([...old, ...(settings.get('localFolders') || [])].map(norm));
        const added = walk.link.filter(l => !have.has(norm(l.path)));
        const folderTypes = { ...settings.get('folderTypes') };
        for (const l of added) { if (l.type === 'auto') delete folderTypes[l.path]; else folderTypes[l.path] = l.type; }
        const wanted = new Set(walk.link.flatMap(l => l.files).map(norm));
        const oldSkips = settings.get('linkSkip') || [];
        drop.restoredSkips = oldSkips.filter(s => wanted.has(s));
        const linkSkip = new Set(oldSkips.filter(s => !wanted.has(s)));
        for (const s of walk.link.flatMap(l => l.skip)) if (!linkSkip.has(s)) { linkSkip.add(s); drop.skips.push(s); }
        drop.links = added.map(l => l.path);
        settings.update({ linkedPaths: [...old, ...drop.links], folderTypes, linkSkip: [...linkSkip] });
        folderSource.rescan('links');
    }
    try {
        const total = walk.link.reduce((n, l) => n + l.files.length, walk.file.length);
        const report = done => { if (total > BIG) onProgress?.({ done, total }); };
        report(0);
        await index({ settings, folderSource });
        signal?.throwIfAborted();
        const registered = new Map((await shown()).map(f => [norm(f.path), f]));
        const types = settings.get('folderTypes') || {};
        const files = new Map(), refused = [...walk.refused];
        const take = (file, fresh) => {
            const hit = registered.get(norm(file));
            if (!hit) { refused.push({ name: path.basename(file), reason: 'Skipped by scan rules.' }); return []; }
            const key = folderSource.fileKey(hit);
            files.set(norm(file), { name: path.basename(file), path: file, kind: hit.kind, size: 0, duration: measured?.get(norm(file))?.duration || null, key, topType: types[hit.top], fresh });
            return [key];
        };
        const linked = walk.link.flatMap(l => l.files).flatMap(f => take(f, true));
        const filed = walk.file.flatMap(f => take(f.path, false));
        let done = total - files.size; // files the scan rules skipped count as done
        await each([...files.values()], 32, async f => {
            signal?.throwIfAborted();
            f.size = await sizeOf(f.path) || 0;
            if (++done % STEP === 0 || done === total) report(done);
        });
        for (const t of walk.twins) files.set(norm(t.path), { ...t, name: path.basename(t.path), duplicate: true });
        const tree = treeOf(walk.tops, files);
        tree.detect = dev; // season and album detection is a dev-only feature for now: outside dev every file drops loose
        tree.counts = { ...walk.counts, already: walk.already.length, duplicate: walk.duplicate.length, refused: walk.refused.length };
        if (!measured) await measure(tree, durations, signal);
        signal?.throwIfAborted(); // the last chance to stop

        // No await from here to the edit, so the plan is made on the revision it is applied to.
        const now = state() || { assets: [], groups: [], placements: [], sections: [] };
        const divisions = new Map(now.assets.map(a => [a.key, a.division]));
        const places = new Map(now.placements.map(p => [p.assetKey, p.groupId.value]));
        const personal = new Set(now.groups.filter(personalAlbum).map(g => g.id));
        for (const f of files.values()) if (!f.duplicate) {
            const groupId = places.get(f.key) || null;
            f.listed = f.fresh ? null : { groupId, personal: personal.has(groupId), division: divisions.get(f.key) };
        }
        const plan = planDrop(tree, target, snapshotOf(now)), { edit, outcome } = plan;
        const counted = { duplicate: walk.duplicate.length, refused };
        if (outcome.refused || !edit.sets.length && !(outcome.added + outcome.movedIn)) {
            unlink(drop, { settings, folderSource });
            if (outcome.refused) return result(outcome, { ...counted, refused: [...refused, ...walk.link.flatMap(l => l.files).map(f => ({ name: path.basename(f), reason: outcome.refused }))] });
            return result(outcome, { ...counted, filed: filed.length, keys: filed });
        }
        const doc = organization.edit({ action: 'drop', ops: edit, drop, expectedRevision: organization.current().revision });
        last = { id: drop.id, tree, target, skips: [...drop.skips], left: [], refused };
        return result(outcome, { ...counted, dropId: drop.id, revision: doc.revision, ops: edit, view: viewOf(tree, plan, refused, doc),
            added: linked.length, linked: linked.length, filed: filed.length, keys: [...linked, ...filed] });
    } catch (err) {
        unlink(drop, { settings, folderSource });
        throw err;
    }
}

// Undo of the last drop: the organization first (a stale revision unlinks nothing), then its links.
function undoDrop(revision, { settings, organization, folderSource }) {
    const drop = organization.current().lastDrop;
    if (!drop) throw new Error('There is no drop to undo.');
    const doc = organization.undo(revision, { redo: false });
    unlink(drop, { settings, folderSource });
    return doc;
}

module.exports = { walkDrop, wavDuration, snapshotOf, importDrop, replanDrop, undoDrop, kindOf, treeOf };
