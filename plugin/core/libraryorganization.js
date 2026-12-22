const fs = require('fs');
const path = require('path');
const { randomInt, randomUUID } = require('crypto');
const { OrganizationStore } = require('./organizationstore');
const { staleError, clean, nameFits, TAG_LIMIT, DIVISIONS, TYPED_DIVISIONS, kindDivision, clone, sameJson } = require('./organization');
const { franchiseInfo, showKey, episodeNumber } = require('./groupnames');
const { orderRank } = require('./editactions');
// One shared collator: localeCompare with options builds a new one per call (700ms vs 40ms for 8.7k names).
const NATURAL = new Intl.Collator(undefined, { numeric: true });
const decision = (value, origin = 'manual') => ({ value, origin });
const idOf = key => String(key).split(':').pop();
const lower = value => String(value || '').toLowerCase();
const groupType = (division, role) => division === 'music' ? role === 'umbrella' ? 'franchise' : 'album' : division === 'video' ? role === 'umbrella' ? 'series' : 'season' : role === 'umbrella' ? 'collection' : division === 'sfx' ? 'pack' : 'folder';
const divisionOf = a => a.division || a.category || (a.kind === 'audio' ? null : a.kind);
const cardKind = division => ['music', 'sfx'].includes(division) ? 'audio' : ['texture', 'illustration'].includes(division) ? 'image' : division;
const natural = (a, b) => NATURAL.compare(String(a), String(b));
// Row by key; like Array.find, the first one wins.
const firstBy = (list, key) => { const out = new Map(); for (const x of list) if (!out.has(x[key])) out.set(x[key], x); return out; };
// Writes the order of files: the given ones first, then the rest as they were. placed: Map of assetKey to placement.
const orderFiles = (members, placed) => [...new Set([...members, ...placed.keys()])].forEach((k, i) => { placed.get(k).order = decision(i); });
const nameOf = a => String(a.title || path.basename(a.path || a.localFile || a.key)).replace(/[\x00-\x1f\x7f]/g, '').slice(0, 240);
// Where a stored group or divider sorts before its name: loose groups ignore the stored order.
const rankOf = g => orderRank({ division: g.division, role: g.role, type: g.metadata?.value?.legacyType, parentId: g.parent?.value, order: g.order?.value });

// A franchise's own album order: divider, then the order the user gave, then the stored order, then name. `at` reads a child.
const childOrder = (sectionIds, at) => (a, b) => {
    const left = at(a), right = at(b);
    const sectionRank = c => c.sectionId ? sectionIds.indexOf(c.sectionId) : sectionIds.length;
    return sectionRank(left) - sectionRank(right) || (left.order?.origin === 'manual' ? left.order.value : Infinity) - (right.order?.origin === 'manual' ? right.order.value : Infinity)
        || (left.order?.value ?? Infinity) - (right.order?.value ?? Infinity) || natural(left.title, right.title) || natural(left.id, right.id);
};

// One projection of persisted organization over the current inventories. Media remains owned by its source.
// Empty groups never exist: a group that had members before an edit and has none after is removed, and a parent
// that loses its last group goes with it. Groups that were already empty (just created) are left for the edit to fill.
// A divider name made by combining is "group › divider"; one group can hold thousands of files.
const MAX_DIVIDER = 200, MAX_MEMBERS = 20000;

function dropEmptied(before, after) {
    // Members per group id in one pass: children of an umbrella, placements of anything else.
    const counter = state => {
        const kids = new Map(), placed = new Map();
        for (const c of state.groups) if (c.parent?.value) kids.set(c.parent.value, (kids.get(c.parent.value) || 0) + 1);
        for (const p of state.placements) placed.set(p.groupId.value, (placed.get(p.groupId.value) || 0) + 1);
        return g => (g.role === 'umbrella' ? kids : placed).get(g.id) || 0;
    };
    const countBefore = counter(before);
    const had = new Set(before.groups.filter(g => countBefore(g)).map(g => g.id));
    for (let gone = true; gone;) {
        const members = counter(after);
        const empty = new Set(after.groups.filter(g => had.has(g.id) && !members(g)).map(g => g.id));
        gone = empty.size > 0;
        if (gone) {
            after.groups = after.groups.filter(g => !empty.has(g.id));
            after.sections = after.sections.filter(x => !empty.has(x.groupId));
        }
    }
}

// The ops of one Explorer drop (dropplan.js): checked whole before anything is applied.
function checkDrop(state, ops) {
    const bad = () => { throw new Error('That drop is not valid.'); };
    const text = v => typeof v === 'string' && !!v;
    const name = v => text(v) && !!clean(v);
    if (!ops || ['assets', 'umbrellas', 'sections', 'sets'].some(k => !Array.isArray(ops[k]) || ops[k].some(x => !x || typeof x !== 'object'))) bad();
    if (ops.sets.length > 500 || ops.umbrellas.length + ops.sections.length > 2000 || ops.assets.length > 100000) bad();
    const keys = ops.sets.flatMap(o => Array.isArray(o.keys) && o.keys.length ? o.keys : bad());
    if (keys.length > 100000 || new Set(keys).size !== keys.length) bad();
    const known = new Set(state.assets.map(a => a.key));
    if ([...keys, ...ops.assets.map(o => o.key)].some(k => !known.has(k))) throw new Error('A dropped file changed. Refresh and try again.');
    const refs = new Set(state.groups.map(g => g.id).concat(state.sections.map(x => x.id)));
    for (const o of [...ops.umbrellas, ...ops.sections]) { if (!/^new:\d+$/.test(o.ref) || refs.has(o.ref)) bad(); refs.add(o.ref); }
    const link = v => v === null || v === undefined || refs.has(v);
    const titles = ops.titles || [];
    if (!Array.isArray(titles) || titles.some(o => !o || !known.has(o.key) || !name(o.title))
        || ops.sets.some(o => o.artist !== undefined && (typeof o.artist !== 'string' || o.artist.length > 80))) bad();
    if (ops.assets.some(o => !['music', 'sfx'].includes(o.division))
        || ops.umbrellas.some(o => !DIVISIONS.has(o.division) || !name(o.label) || o.color !== undefined && !(Number.isInteger(o.color) && o.color >= 1 && o.color <= 6))
        || ops.sections.some(o => !refs.has(o.owner) || !name(o.label))
        || ops.sets.some(o => !DIVISIONS.has(o.division) || (o.into ? !refs.has(o.into) : !name(o.label) || !link(o.parent) || !link(o.section)))) bad();
}

function applyDrop(state, ops) {
    const changed = () => { throw new Error('That group has changed. Refresh and select it again.'); };
    const { personalAlbum } = require('./organization');
    const assets = new Map(state.assets.map(a => [a.key, a]));
    for (const o of ops.assets) {
        const a = assets.get(o.key);
        if (a.kind !== 'audio') changed();
        a.division = o.division;
    }
    const ids = new Map(), colours = new Map();
    const resolve = ref => ids.get(ref) || ref || null;
    const groups = new Map(state.groups.map(g => [g.id, g]));
    const add = g => { state.groups.push(g); groups.set(g.id, g); return g; };
    const make = (division, role, label, parent) => ({ id: randomUUID(), division, role, label: decision(clean(label)), parent: decision(parent), metadata: decision({ legacyType: groupType(division, role) }) });
    for (const o of ops.umbrellas) {
        const g = add(make(o.division, 'umbrella', o.label, null));
        // Umbrellas of one franchise made together share a colour.
        const colour = o.color || colours.get(o.franchise) || randomInt(1, 7);
        if (o.franchise) colours.set(o.franchise, colour);
        g.color = decision(colour);
        ids.set(o.ref, g.id);
    }
    for (const o of ops.sections) {
        const groupId = resolve(o.owner);
        if (groups.get(groupId)?.role !== 'umbrella') changed();
        const section = { id: randomUUID(), groupId, label: decision(clean(o.label)), order: decision(state.sections.filter(x => x.groupId === groupId).length) };
        state.sections.push(section);
        ids.set(o.ref, section.id);
    }
    const placed = new Map(state.placements.map(p => [p.assetKey, p]));
    const moved = new Set();
    for (const o of ops.sets) {
        let target;
        if (o.into) {
            target = groups.get(o.into);
            if (target?.role !== 'set' || target.division !== o.division) changed();
        } else {
            const parent = resolve(o.parent), section = resolve(o.section);
            const owner = parent && groups.get(parent);
            if (parent && (owner?.role !== 'umbrella' || owner.division !== o.division)) changed();
            if (section && !state.sections.some(x => x.id === section && x.groupId === parent)) changed();
            const orders = state.groups.filter(g => g.division === o.division && (g.parent?.value || null) === parent && g.order).map(g => g.order.value);
            target = make(o.division, 'set', o.label, parent);
            if (section) target.section = decision(section);
            if (orders.length) target.order = decision(Math.max(...orders) + 1);
            add(target);
        }
        for (const key of o.keys) {
            const p = placed.get(key);
            if (!p || divisionOf(assets.get(key)) !== o.division) changed();
            const from = p.groupId.value;
            if (from === target.id) continue;
            if (personalAlbum(target) || from && groups.get(from) && personalAlbum(groups.get(from))) changed();
            p.groupId = decision(target.id);
            delete p.section;
            moved.add(key);
        }
        if (o.artist !== undefined) target.metadata = decision({ ...target.metadata?.value, artist: clean(o.artist) });
    }
    for (const o of ops.titles || []) {
        const a = assets.get(o.key);
        a.display = decision({ ...a.display?.value, title: clean(o.title) });
    }
    state.exclusions = state.exclusions.filter(e => e.kind !== 'ungrouped' || !moved.has(e.assetKey));
}

// A colour (1..6) the fewest franchises of the division wear, so a new one differs from its neighbours; ties are random.
function unusedColour(state, division) {
    const worn = new Map();
    for (const g of state.groups) if (g.role === 'umbrella' && g.division === division && g.color) worn.set(g.color.value, (worn.get(g.color.value) || 0) + 1);
    const fewest = Math.min(...[1, 2, 3, 4, 5, 6].map(c => worn.get(c) || 0));
    const pool = [1, 2, 3, 4, 5, 6].filter(c => (worn.get(c) || 0) === fewest);
    return pool[randomInt(0, pool.length)];
}
class LibraryOrganization {
    constructor({ file, downloads = () => [], filesOf = a => [a.localFile], version = null, tags = null }) {
        this.store = new OrganizationStore(file, tags);
        this.downloads = downloads;
        this.filesOf = filesOf; // every file on disk that belongs to a download
        this.owned = new Map(); // file path -> key of the download it belongs to
        this.tags = tags;
        this.version = version; // () => value that changes when the downloads change; null = unknown
        this.doc = null;
        this.inventory = new Map();
        this.trace = null; // development diagnostics: (event, fields) => void
    }

    setTrace(fn) { this.trace = fn || null; }

    // The whole inventory is only needed to name files; a plain Library open builds it on demand.
    hydrateInventory() {
        if (this.inventoryComplete || !this.hydrate) return;
        const { files, makeAsset } = this.hydrate;
        const inventory = files.map(f => ({ ...makeAsset(f), path: f.path }));
        const known = new Set(inventory.map(a => a.key));
        for (const a of this.downloads()) if (!known.has(a.key)) { inventory.push(a); known.add(a.key); }
        this.inventory = new Map(inventory.map(a => [a.key, a]));
        this.inventoryComplete = true;
        this.hydrate = null;
    }

    // True when the persisted document already covers this inventory, so rebuilding every asset
    // and re-migrating 8.7k files would only reproduce the same document.
    coversInventory(doc, files, downloads, overrides, folderTypes = {}) {
        if (!doc || !doc.migration?.original) return false;
        if (doc.migration.evidenceVersion !== 2) return false; // stored before evidence: one reconcile backfills it
        const original = doc.migration.original;
        if (JSON.stringify(original.groupOverrides || {}) !== JSON.stringify(overrides.groupOverrides)) return false;
        if (JSON.stringify(original.coverOverrides || {}) !== JSON.stringify(overrides.coverOverrides)) return false;
        const keys = new Set(doc.state.assets.map(a => a.key));
        const { fileKey } = require('./sources/folders');
        for (const f of files) if (!keys.has(fileKey(f))) return false;
        // Re-sort audio when its registered root changes type. Keep manual and legacy placements.
        const stored = new Map(doc.state.assets.map(a => [a.key, a.division]));
        let placed;
        const chosen = new Set(doc.state.assets.filter(a => a.chosen).map(a => a.key));
        for (const f of files) {
            if (f.kind !== 'audio' || chosen.has(fileKey(f))) continue;
            const type = folderTypes[f.top];
            const key = fileKey(f);
            if (type === 'music' && stored.get(key) !== 'music') return false;
            if (type !== 'sound' || stored.get(key) !== 'music') continue;
            placed ||= new Map(doc.state.placements.map(p => [p.assetKey, p.groupId]));
            const group = placed.get(key);
            if (!group?.value || !['manual', 'legacy'].includes(group.origin)) return false;
        }
        for (const a of downloads) if (!keys.has(a.key)) return false;
        // Re-sort files whose GIF, Texture or Illustration type changed (see reconcileState), unless a manual group holds them.
        const want = new Map(downloads.map(a => [a.key, kindDivision(a)]));
        for (const f of files) want.set(fileKey(f), TYPED_DIVISIONS.has(folderTypes[f.top]) ? folderTypes[f.top] : kindDivision(f));
        for (const [key, division] of want) {
            const have = stored.get(key) ?? null;
            if (have === division || !(TYPED_DIVISIONS.has(division) || TYPED_DIVISIONS.has(have))) continue;
            placed ||= new Map(doc.state.placements.map(p => [p.assetKey, p.groupId]));
            const group = placed.get(key);
            if (!group?.value || group.origin !== 'manual') return false;
        }
        return true;
    }

    // The plain "files were added" case: only the new files get a card. Null when the full merge is needed.
    addNew(files, downloads, folderTypes, overrides, makeAsset, divisionOf) {
        const { fileKey } = require('./sources/folders');
        const byKey = new Map(files.map(f => [fileKey(f), f]));
        if (byKey.size !== files.length) return null;
        const division = new Map(files.map(f => [fileKey(f), divisionOf(f)]));
        const own = new Map();
        for (const a of downloads) if (!byKey.has(a.key) && !own.has(a.key)) { own.set(a.key, a); division.set(a.key, a.division || a.category || kindDivision(a)); }
        const soundKeys = new Set(files.filter(f => f.kind === 'audio' && folderTypes[f.top] === 'sound').map(fileKey));
        const make = key => own.get(key) || { ...makeAsset(byKey.get(key)), path: byKey.get(key).path };
        return this.store.addFiles({ division, make, soundKeys, ...overrides });
    }

    // divisionOf(file): the division makeAsset would give it, without building the card.
    refresh(files, settings, makeAsset, divisionOf = null) {
        const started = Date.now();
        const downloads = this.downloads();
        this.listed = new Set(files.map(require('./sources/folders').fileKey));
        this.owned = new Map(downloads.flatMap(a => this.filesOf(a).filter(Boolean).map(p => [lower(p), a.key])));
        const overrides = { groupOverrides: settings.get('groupOverrides') || {}, coverOverrides: settings.get('coverOverrides') || {} };
        // Steady state (the common Library open): the stored organization already has every asset
        // and the legacy overrides are unchanged. Project it directly; no per-file tags, no migration.
        // load() stats the file, so an edit from another panel is picked up without a full migration.
        const doc = this.store.load();
        const types = settings.get('folderTypes') || {};
        const covered = this.coversInventory(doc, files, downloads, overrides, types);
        const ready = covered ? doc : divisionOf && this.addNew(files, downloads, types, overrides, makeAsset, divisionOf);
        if (ready) {
            this.doc = ready;
            this.inventory = new Map(downloads.map(a => [a.key, a]));
            this.inventoryComplete = false;
            this.hydrate = { files, makeAsset };
            this.colourFranchises();
            const projectAt = Date.now();
            const result = this.project(files);
            if (this.trace) { try { this.trace('organization.refresh', { files: files.length, inventory: downloads.length, groups: result.groups.length, fast: covered, ...(covered ? {} : { count: ready.state.assets.length - doc.state.assets.length }), projectMs: Date.now() - projectAt, ms: Date.now() - started }); } catch { /* diagnostics only */ } }
            return result;
        }
        const prepAt = Date.now();
        const inventory = files.map(f => ({ ...makeAsset(f), path: f.path }));
        const known = new Set(inventory.map(a => a.key));
        for (const a of downloads) if (!known.has(a.key)) { inventory.push(a); known.add(a.key); }
        const prepMs = Date.now() - prepAt;
        this.inventory = new Map(inventory.map(a => [a.key, a]));
        this.inventoryComplete = true;
        this.hydrate = null;
        const folderTypes = settings.get('folderTypes') || {};
        const { fileKey } = require('./sources/folders');
        const soundKeys = new Set(files.filter(f => f.kind === 'audio' && folderTypes[f.top] === 'sound').map(fileKey));
        // Nothing is grouped automatically: new files arrive ungrouped, stored groups stay.
        const input = { inventory, groups: [], soundKeys, ...overrides };
        const reconcileAt = Date.now();
        this.doc = this.store.reconcile(input);
        this.colourFranchises();
        const reconcileMs = Date.now() - reconcileAt;
        const projectAt = Date.now();
        const result = this.project(files);
        if (this.trace) { try { this.trace('organization.refresh', { files: files.length, inventory: inventory.length, groups: result.groups.length, fast: false, prepMs, reconcileMs, projectMs: Date.now() - projectAt, ms: Date.now() - started }); } catch { /* diagnostics only */ } }
        return result;
    }

    // Every franchise has a colour. One without (made before this rule, or by a scan) gets a random one,
    // dealt from a shuffled 1..6 so neighbours rarely match. After that a colour is only the user's choice.
    colourFranchises() {
        try {
            const todo = (this.doc?.state.groups || []).filter(g => g.role === 'umbrella' && !g.color);
            if (!todo.length) return;
            let bag = [];
            const next = () => { if (!bag.length) { bag = [1, 2, 3, 4, 5, 6]; for (let i = 5; i > 0; i--) { const j = randomInt(0, i + 1); [bag[i], bag[j]] = [bag[j], bag[i]]; } } return bag.pop(); };
            const doc = this.store.paint(Object.fromEntries(todo.map(g => [g.id, next()])));
            if (doc) this.doc = doc;
        } catch { /* colours are cosmetic: never block opening the Library */ }
    }

    current() {
        const doc = this.store.load();
        if (!doc) throw new Error('Scan the library before editing.');
        this.doc = doc;
        return doc;
    }

    // opts.undo: apply to that state instead of the current one. opts.drop: commit even when nothing changed.
    change(action, expectedRevision = this.doc?.revision, origin = 'manual', opts = {}) {
        const doc = this.current();
        if (expectedRevision !== doc.revision) throw staleError('The library changed. Refresh and try again.');
        const base = opts.undo || doc.state;
        const state = clone(base); // a stored state is plain JSON and is never changed in place
        action(state);
        for (const g of state.groups) if (g.collage) { // a collage pick stops counting when its group leaves the franchise
            const kids = g.collage.value.filter(c => state.groups.some(x => x.id === c && x.parent?.value === g.id));
            if (!kids.length) delete g.collage; else if (kids.length !== g.collage.value.length) g.collage = { ...g.collage, value: kids };
        }
        if (origin === 'manual') {
            // AI commits may not delete protected groups; they clear their own.
            dropEmptied(base, state);
        }
        // A new franchise starts with a random colour; AI and scan ones get theirs on the next refresh (colourFranchises).
        if (origin === 'manual') {
            const existing = new Set(base.groups.map(g => g.id));
            for (const g of state.groups) if (g.role === 'umbrella' && !g.color && !existing.has(g.id)) g.color = decision(unusedColour(state, g.division));
        }
        if (!opts.drop && sameJson(state, doc.state)) return doc;
        this.doc = this.store.commit(expectedRevision, state, origin, opts);
        return this.doc;
    }

    undo(revision, opts) {
        this.doc = this.store.undo(revision, opts);
        return this.doc;
    }

    // An edited plan in place of the last drop: one Undo still returns to before the drop.
    reapplyDrop(dropId, ops, changes = {}) {
        const doc = this.current();
        if (!dropId || doc.lastDrop?.id !== dropId) throw new Error('That drop can no longer be changed.');
        checkDrop(doc.undo, ops);
        return this.change(s => applyDrop(s, ops), doc.revision, 'manual', { undo: doc.undo, drop: { ...doc.lastDrop, ...changes } });
    }

    redo(revision) {
        this.doc = this.store.redo(revision);
        return this.doc;
    }

    group(state, key) {
        const g = state.groups.find(x => x.id === idOf(key));
        if (!g) throw new Error('That group has changed. Refresh and select it again.');
        return g;
    }

    keys(state, groupId) {
        const ids = new Set([groupId, ...state.groups.filter(g => g.parent?.value === groupId).map(g => g.id)]);
        return state.placements.filter(p => ids.has(p.groupId.value)).map(p => p.assetKey);
    }

    project(files) {
        const { state, revision } = this.doc;
        const { fileKey } = require('./sources/folders'); // once: a lookup per file is slow in Resolve's Electron
        const raw = new Map(files.map(f => [fileKey(f), f]));
        for (const a of this.inventory.values()) if (!raw.has(a.key)) raw.set(a.key, { key: a.key, asset: a, path: a.localFile, kind: a.kind, name: a.title, rel: a.title, top: path.dirname(a.localFile || '.'), root: path.dirname(a.localFile || '.') });
        for (const key of this.twins()) raw.delete(key);
        const sections = new Map(state.sections.map(s => [s.id, s.label.value]));
        const byId = new Map();
        const member = new Map();
        const childrenByParent = new Map();
        const placementsByGroup = new Map();
        const sectionsByGroup = new Map();
        for (const g of state.groups) if (g.parent?.value) {
            if (!childrenByParent.has(g.parent.value)) childrenByParent.set(g.parent.value, []);
            childrenByParent.get(g.parent.value).push(g.id);
        }
        for (const p of state.placements) {
            if (!placementsByGroup.has(p.groupId.value)) placementsByGroup.set(p.groupId.value, []);
            placementsByGroup.get(p.groupId.value).push(p);
        }
        for (const s of state.sections) {
            if (!sectionsByGroup.has(s.groupId)) sectionsByGroup.set(s.groupId, []);
            sectionsByGroup.get(s.groupId).push(s);
        }
        const rank = (a, b) => rankOf(a) - rankOf(b) || natural(a.label.value, b.label.value) || natural(a.id, b.id);
        const episodes = new Map(); // each name is parsed once, not once per comparison
        const episodeOf = f => {
            let e = episodes.get(f);
            if (!e) episodes.set(f, e = episodeNumber(f.name || f.path));
            return e;
        };
        const memberRank = (a, b) => {
            if (a.order?.origin === 'manual' || b.order?.origin === 'manual') return (a.order?.origin === 'manual' ? a.order.value : Infinity) - (b.order?.origin === 'manual' ? b.order.value : Infinity);
            const left = raw.get(a.assetKey), right = raw.get(b.assetKey);
            if (left?.kind === 'video' && right?.kind === 'video') {
                const x = episodeOf(left), y = episodeOf(right);
                if (x.episode != null || y.episode != null) return (x.season ?? Infinity) - (y.season ?? Infinity) || (x.episode ?? Infinity) - (y.episode ?? Infinity);
            }
            return natural(left?.name || a.assetKey, right?.name || b.assetKey) || natural(a.assetKey, b.assetKey);
        };
        for (const g of [...state.groups].sort(rank)) {
            const meta = g.metadata?.value || {};
            const selectedPlacements = [g.id, ...(childrenByParent.get(g.id) || [])]
                .flatMap(id => placementsByGroup.get(id) || []);
            const keys = selectedPlacements.map(p => p.assetKey);
            const placements = selectedPlacements.sort(memberRank);
            const available = placements.map(p => raw.get(p.assetKey)).filter(Boolean);
            const type = meta.legacyType || groupType(g.division, g.role);
            const first = available[0];
            const out = { ...meta, id: g.id, stable: true, division: g.division, revision, role: g.role, aliases: g.aliases?.value || [], type, title: g.label.value, kind: cardKind(g.division), files: available, memberKeys: keys, dir: first ? path.dirname(first.path) : '', top: first?.top || '', virtual: true, artist: meta.artist || '', group: meta.group || '', section: g.section ? sections.get(g.section.value) || '' : '', sectionId: g.section?.value || null, ...(g.color ? { color: g.color.value } : {}), ...(g.hidden ? { hidden: true } : {}), ...(g.collage ? { collage: g.collage.value } : {}), mine: g.label.origin === 'manual', ai: g.label.origin === 'ai', parentId: g.parent?.value, sections: (sectionsByGroup.get(g.id) || []).sort(rank).map(s => ({ id: s.id, label: s.label.value })) };
            byId.set(g.id, out);
        }
        const stateGroup = new Map(state.groups.map(x => [x.id, x]));
        // Keep missing placements for relinking, but omit albums that have lost all available tracks.
        const showGroup = g => g.type !== 'album' || g.files.length > 0 || g.memberKeys.length === 0;
        for (const g of byId.values()) {
            const children = (childrenByParent.get(g.id) || []).map(id => byId.get(id)).filter(Boolean);
            const ordered = children.sort(childOrder(g.sections.map(s => s.id), c => ({ id: c.id, title: c.title, sectionId: c.sectionId, order: stateGroup.get(c.id)?.order })));
            if (g.type === 'series') { g.seasons = ordered; for (const c of ordered) c.series = g; }
            if (g.type === 'franchise') g.albums = ordered.filter(showGroup);
            if (g.type === 'collection') g.children = ordered;
            if (g.type === 'season' && !g.series) g.series = byId.get(g.parentId) || { title: g.title, dir: g.dir };
        }
        for (const p of state.placements) { const f = raw.get(p.assetKey), g = byId.get(p.groupId.value); if (f && g) member.set(f.path, g); }
        const groups = [...byId.values()].filter(g => !g.parentId && showGroup(g));
        const groupMeta = Object.fromEntries(state.groups.map(g => [showKey(g.label.value), { tag: g.metadata?.value?.tag, type: g.metadata?.value?.typeHint, franchise: g.metadata?.value?.franchise }]));
        const franchise = Object.fromEntries(state.assets.filter(a => a.path && a.legacy?.value?.franchise).map(a => [lower(a.path), a.legacy.value.franchise]));
        const { tagByPath } = franchiseInfo(groups, { groupMeta, franchise });
        const tagByKey = new Map([...raw].filter(([, f]) => tagByPath.has(lower(f.path))).map(([key, f]) => [key, tagByPath.get(lower(f.path))]));
        return { files: [...raw.values()], groups, byId, member, tagByKey };
    }

    index() {
        // Organization writes and reloads replace the document, including edits from another panel.
        if (this.indexed?.doc !== this.doc) {
            const { assets, placements, groups } = this.doc.state;
            this.indexed = { doc: this.doc,
                assets: new Map(assets.map(a => [a.key, a])),
                placements: new Map(placements.map(p => [p.assetKey, p])),
                groups: new Map(groups.map(g => [g.id, g])) };
        }
        return this.indexed;
    }

    context(key, aliases = true) {
        if (!this.doc) return '';
        const { placements, groups } = this.index();
        const p = placements.get(key);
        const g = groups.get(p?.groupId.value);
        const parent = g && groups.get(g.parent?.value);
        return [parent, g].filter(Boolean).flatMap(x => [x.label.value, ...(aliases ? x.aliases?.value || [] : [])]).join(' / ');
    }

    asset(a) {
        const stored = this.doc && this.index().assets.get(a.key);
        const album = this.albumFor(a.key);
        const fields = album?.metadata?.value || {};
        return { ...a, ...(stored?.division && a.kind === 'audio' ? { category: stored.division } : {}),
            ...(album ? { album: album.label.value, ...(fields.artist !== undefined ? { author: fields.artist } : {}), ...Object.fromEntries(['year', 'genre'].filter(k => fields[k] !== undefined).map(k => [k, fields[k]])) } : {}),
            ...(stored?.display?.value || {}), ...(this.context(a.key) ? { organizationPath: this.context(a.key, false) } : {}) };
    }

    albumFor(key) {
        if (!this.doc) return null;
        const index = this.index();
        const group = index.groups.get(index.placements.get(key)?.groupId.value);
        return group?.division === 'music' && group.role === 'set' ? group : null;
    }

    coverOverride(id) { return this.doc && this.index().groups.get(id)?.metadata?.value?.reviewCover; }

    cover(id, file, revision) {
        if (file !== null && (typeof file !== 'string' || !path.isAbsolute(file) || !fs.existsSync(file))) throw new Error('That saved cover is not valid.');
        return this.change(s => { const g = this.group(s, id); g.metadata = decision({ ...g.metadata?.value, reviewCover: file }); }, revision);
    }

    legacyMetadata() {
        const out = { albums: {}, dividers: {} };
        for (const a of this.doc.state.assets) if (a.path) {
            if (a.legacy?.value.albums) out.albums[lower(a.path)] = a.legacy.value.albums;
            if (Object.hasOwn(a.legacy?.value || {}, 'dividers')) out.dividers[lower(a.path)] = a.legacy.value.dividers;
        }
        return out;
    }

    groupItems(items, { division, kind, project = 'all' } = {}) {
        const eligible = new Map(items.map(a => [a.key, a]));
        const projection = this.project([]);
        const grouped = new Set();
        const cards = [], franchiseCards = [];
        // A group with nothing in it is listed only in Edit library (showEmpty).
        const keep = g => g.files.some(f => eligible.has(f.key || f.asset?.key)) || !g.files.length && g.mine && (g.memberKeys.length > 0 || this.showEmpty) && project === 'all' && (!division || g.division === division) && (!kind || kind === 'all' || g.kind === (kind === 'texture' ? 'image' : kind));
        const trim = g => {
            const out = { ...g, files: g.files.filter(f => eligible.has(f.key || f.asset?.key)) };
            if (Array.isArray(g.seasons)) out.seasons = g.seasons.filter(keep).map(trim);
            if (Array.isArray(g.albums)) out.albums = g.albums.filter(keep).map(trim);
            if (g.children) out.children = g.children.filter(keep).map(trim);
            return out;
        };
        for (const raw of projection.groups) {
            if (!keep(raw)) continue;
            const g = trim(raw);
            // Franchises first: a page is 120 cards, so one sorted among many groups would only load after a deep scroll.
            (g.role === 'umbrella' || g.type === 'franchise' ? franchiseCards : cards).push(require('./sources/folders').groupAsset(g));
            for (const f of g.files) grouped.add(f.key || f.asset?.key);
        }
        return [...franchiseCards, ...cards, ...items.filter(a => !grouped.has(a.key))];
    }

    // Read-only compact view for the welcome flow: set groups with their file names, per division.
    overview(perGroup = 40) {
        const doc = this.current();
        const { assets, placements, groups } = doc.state;
        const byKey = new Map(assets.map(a => [a.key, a]));
        const home = process.env.USERPROFILE || process.env.HOME || '';
        const shown = p => (home && p.toLowerCase().startsWith(home.toLowerCase()) ? '~' + p.slice(home.length) : p);
        const members = new Map();
        for (const p of placements) if (p.groupId.value && byKey.has(p.assetKey)) (members.get(p.groupId.value) || members.set(p.groupId.value, []).get(p.groupId.value)).push(byKey.get(p.assetKey));
        const divisions = { video: [], music: [], sfx: [], image: [], texture: [], illustration: [], gif: [] };
        let organized = 0;
        for (const g of [...groups].sort((a, b) => Number(!!a.parent?.value) - Number(!!b.parent?.value) || rankOf(a) - rankOf(b) || a.label.value.localeCompare(b.label.value, undefined, { numeric: true }) || a.id.localeCompare(b.id))) {
            if (!divisions[g.division]) continue;
            const list = members.get(g.id) || [];
            organized += list.length;
            const dirs = [...new Set(list.filter(a => a.path).map(a => path.dirname(a.path)))];
            const folder = dirs.length === 1 ? shown(dirs[0]) : '';
            const meta = g.metadata?.value || {};
            divisions[g.division].push({ key: g.id, id: g.id, name: g.label.value, folder, role: g.role, parentId: g.parent?.value || null, order: g.order?.value ?? null, type: g.metadata?.value.legacyType || groupType(g.division, g.role),
                files: list.slice(0, perGroup).map(a => ({ key: a.key, name: a.display?.value.title || path.basename(a.path || a.key) })), more: Math.max(0, list.length - perGroup) });
        }
        const placed = new Set(placements.filter(p => p.groupId.value).map(p => p.assetKey));
        const loose = assets.filter(a => divisions[divisionOf(a)] && !placed.has(a.key) && !this.twins().has(a.key));
        for (const division of Object.keys(divisions)) {
            const list = loose.filter(a => divisionOf(a) === division);
            if (list.length) divisions[division].push({ name: 'Ungrouped files', unassigned: true,
                files: list.slice(0, perGroup).map(a => ({ key: a.key, name: path.basename(a.path || a.key) })), more: Math.max(0, list.length - perGroup) });
        }
        const ungrouped = loose.length;
        return { revision: doc.revision, canUndo: !!doc.undo, canRedo: !!doc.redo, organized, ungrouped, divisions };
    }

    // One pool for the editable review: stable group IDs, card keys, members with tags, and the pool's tag counts.
    review(options) {
        if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(k => k !== 'division') || !DIVISIONS.has(options.division)) throw new Error('That review list is not valid.');
        const { division } = options, doc = this.current(), { assets, placements, groups } = doc.state;
        const byKey = new Map(assets.map(a => [a.key, a])), members = new Map();
        for (const p of placements) if (p.groupId.value && byKey.has(p.assetKey)) (members.get(p.groupId.value) || members.set(p.groupId.value, []).get(p.groupId.value)).push(byKey.get(p.assetKey));
        const tagsOf = key => (this.tags?.shown(key) || []).map(t => t.name).filter(n => typeof n === 'string');
        const kind = cardKind(division);
        const counts = new Map();
        const file = a => { const tags = tagsOf(a.key); for (const t of tags) counts.set(t, (counts.get(t) || 0) + 1); const inv = this.inventory.get(a.key) || a; return { key: a.key, name: a.display?.value.title || String(inv.title || path.basename(inv.path || inv.localFile || a.key)), tags }; };
        // shortcut: at most 200 files per group are listed; page group members if real pools exceed it.
        const list = groups.filter(g => g.division === division)
            .sort((a, b) => rankOf(a) - rankOf(b) || a.label.value.localeCompare(b.label.value, undefined, { numeric: true }) || a.id.localeCompare(b.id))
            .map(g => { const all = members.get(g.id) || [], meta = g.metadata?.value || {};
                return { id: g.id, key: `folders:${kind}:${g.id}`, name: g.label.value, role: g.role, parentId: g.parent?.value || null,
                    artist: meta.artist || '', year: meta.year || '', genre: meta.genre || '', files: all.slice(0, 200).map(file), more: Math.max(0, all.length - 200) }; });
        const placed = new Set(placements.filter(p => p.groupId.value).map(p => p.assetKey));
        const loose = assets.filter(a => divisionOf(a) === division && !placed.has(a.key) && !this.twins().has(a.key));
        for (const a of loose) for (const t of tagsOf(a.key)) counts.set(t, (counts.get(t) || 0) + 1);
        return { division, revision: doc.revision, canUndo: !!doc.undo, canRedo: !!doc.redo, groups: list, ungrouped: loose.length,
            tags: [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => a.name.localeCompare(b.name)) };
    }

    // A download saved inside Your folders is stored twice: as the download and as each scanned file. These keys are
    // the spare ones. The download is shown, unless only its file was sorted into a group.
    twins() {
        if (!this.owned?.size) return new Set();
        const index = this.index();
        if (index.twinsFor === this.owned) return index.twins;
        index.twinsFor = this.owned;
        index.twins = new Set();
        const groupOf = key => index.placements.get(key)?.groupId.value || null;
        for (const file of index.assets.values()) {
            const key = file.source === 'folders' && file.path && this.owned.get(lower(file.path));
            const download = key && index.assets.get(key);
            if (!download || !this.isScanned(file)) continue;
            const division = divisionOf(download), group = groupOf(file.key);
            if (!division) index.twins.add(key); // a sound with no division yet: its file has one
            else if (division !== divisionOf(file)) continue; // shown under different tabs
            else if (!group || group === groupOf(key)) index.twins.add(file.key);
            else if (!groupOf(key)) index.twins.add(key);
        }
        return index.twins;
    }

    // Assets stay stored for relinking; a folder file the last scan did not list is not shown.
    isScanned(a) { return a.source !== 'folders' || !this.listed || this.listed.has(a.key); }

    isListed(a) { return this.isScanned(a) && !this.twins().has(a.key); }

    shownName(stored) { return stored.display?.value.title || nameOf(this.inventory.get(stored.key) || stored); }

    // Edit library's tree: franchises with their dividers and albums, then loose groups by name.
    tree(options) {
        if (!options || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(k => k !== 'division') || !DIVISIONS.has(options.division)) throw new Error('That tree search is not valid.');
        const { division } = options, doc = this.current(), { groups, sections, placements } = doc.state, index = this.index();
        const mine = groups.filter(g => g.division === division), children = new Map(), placed = new Map();
        for (const g of mine) if (g.parent?.value) (children.get(g.parent.value) || children.set(g.parent.value, []).get(g.parent.value)).push(g);
        for (const p of placements) if (p.groupId.value) (placed.get(p.groupId.value) || placed.set(p.groupId.value, []).get(p.groupId.value)).push(p.assetKey);
        const typeOf = g => g.metadata?.value?.legacyType || groupType(g.division, g.role);
        const row = g => {
            const keys = [g, ...(children.get(g.id) || [])].flatMap(x => placed.get(x.id) || []);
            const files = keys.map(k => index.assets.get(k)).filter(a => a && this.isListed(a)).map(a => ({ key: a.key, name: this.shownName(a) })).sort((a, b) => natural(a.name, b.name));
            if (typeOf(g) === 'album' && keys.length && !files.length) return null;
            return { id: g.id, key: `folders:${cardKind(division)}:${g.id}`, name: g.label.value, count: files.length, files };
        };
        const byRank = (a, b) => rankOf(a) - rankOf(b) || natural(a.label.value, b.label.value) || natural(a.id, b.id);
        const franchises = [], loose = [];
        for (const g of mine.filter(g => !g.parent?.value).sort(byRank)) {
            const own = row(g);
            if (!own) continue;
            if (g.role !== 'umbrella' && typeOf(g) !== 'franchise') { loose.push(own); continue; }
            const dividers = sections.filter(s => s.groupId === g.id).sort(byRank);
            const kids = (children.get(g.id) || [])
                .sort(childOrder(dividers.map(s => s.id), c => ({ id: c.id, title: c.label.value, sectionId: c.section?.value || null, order: c.order })))
                .map(c => { const r = row(c); return r && { id: r.id, key: r.key, name: r.name, sectionId: c.section?.value || null, count: r.count, files: r.files }; }).filter(Boolean);
            franchises.push({ id: g.id, key: own.key, name: own.name, color: g.color?.value || 0,
                sections: dividers.map(s => ({ id: s.id, name: s.label.value, count: kids.filter(c => c.sectionId === s.id).length })), groups: kids });
        }
        loose.sort((a, b) => natural(a.name, b.name) || natural(a.id, b.id));
        return { revision: doc.revision, franchises, loose };
    }

    ungrouped(options) {
        if (!options || typeof options !== 'object' || Array.isArray(options)
            || Object.keys(options).some(k => !['division', 'query', 'offset', 'limit', 'expectedRevision'].includes(k))
            || !DIVISIONS.has(options.division)
            || 'query' in options && (typeof options.query !== 'string' || options.query.length > 200)
            || 'offset' in options && (!Number.isSafeInteger(options.offset) || options.offset < 0)
            || 'limit' in options && (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 20000)
            || 'expectedRevision' in options && (!Number.isSafeInteger(options.expectedRevision) || options.expectedRevision < 0)) throw new Error('That Ungrouped search is not valid.');
        const doc = this.current();
        const restart = options.expectedRevision !== undefined && options.expectedRevision !== doc.revision;
        const offset = restart ? 0 : options.offset || 0, limit = options.limit || 40;
        const index = this.index();
        // Ordered by shown name, which a rescan can change without a new document.
        if (index.ungroupedFor !== this.inventory) {
            index.ungroupedFor = this.inventory;
            index.ungrouped = new Map([...DIVISIONS].map(d => [d, []]));
            for (const a of doc.state.assets) if (!index.placements.get(a.key)?.groupId.value) index.ungrouped.get(divisionOf(a))?.push([this.shownName(a), a]);
            for (const list of index.ungrouped.values()) list.sort((a, b) => NATURAL.compare(a[0], b[0]) || a[1].key.localeCompare(b[1].key));
        }
        const list = index.ungrouped.get(options.division).map(row => row[1]).filter(a => this.isListed(a));
        const words = lower(options.query).trim().split(/\s+/).filter(Boolean);
        let matching = 0;
        const items = [];
        for (const stored of list) {
            const a = this.inventory.get(stored.key) || stored;
            const name = stored.display?.value.title || nameOf(a);
            if (!words.every(w => lower(name).includes(w))) continue;
            if (matching >= offset && items.length < limit) {
                const card = { key: stored.key, source: stored.source, id: idOf(stored.key), kind: stored.kind, division: options.division,
                    category: options.division, name, title: name, localFile: a.localFile || stored.path || null, localQuality: 'original',
                    author: '', authorUrl: '', pageUrl: '', tags: [], thumb: '', localThumb: null, preview: '', previewLarge: '',
                    duration: 0, width: 0, height: 0, license: 'Your file', licenseUrl: '', credit: false, nc: false, variants: [] };
                for (const field of ['duration', 'width', 'height']) if (Number.isFinite(a[field]) && a[field] >= 0) card[field] = a[field];
                items.push(card);
            }
            matching++;
        }
        return { revision: doc.revision, canUndo: !!doc.undo, canRedo: !!doc.redo, restart, offset, limit, total: list.length, matching, items, hasMore: offset + items.length < matching };
    }

    rename(key, name, artist, revision) {
        if (!clean(name)) throw new Error('Type a name first.');
        return this.edit({ action: 'rename', keys: [key], label: name, artist, expectedRevision: revision });
    }

    merge(source, target, revision) {
        return this.change(s => this.mergeState(s, source, target), revision);
    }

    previewEdit(edit) {
        if (!edit || typeof edit !== 'object' || Array.isArray(edit) || !Array.isArray(edit.keys) || !edit.keys.length
            || edit.keys.length > MAX_MEMBERS || edit.keys.some(k => typeof k !== 'string' || !k) || new Set(edit.keys).size !== edit.keys.length) throw new Error('Those review picks are not valid.');
        const doc = this.current();
        if (edit.expectedRevision !== doc.revision) throw staleError('The library changed. Refresh and confirm again.');
        const { confirmation, ...request } = edit;
        const keys = new Set();
        const groups = firstBy(doc.state.groups, 'id'), assets = firstBy(doc.state.assets, 'key');
        for (const key of [...(edit.keys || []), ...(edit.targetId ? [edit.targetId] : [])]) {
            const group = groups.get(idOf(key));
            if (group) for (const k of this.keys(doc.state, group.id)) keys.add(k);
            else if (assets.has(key)) keys.add(key);
            else throw new Error('Selection changed. Refresh and confirm again.');
        }
        // Key order in the request must not matter: the renderer may rebuild it (e.g. prepending expectedRevision
        // before sending, as applyGroupEdit does), and JSON.stringify is key-order-sensitive.
        const canonical = JSON.stringify([doc, JSON.stringify(request, Object.keys(request).sort())]);
        return { revision: doc.revision, memberKeys: [...keys].sort(), confirmation: require('crypto').createHash('sha256').update(canonical).digest('hex') };
    }

    archiveAlbum(s, g) {
        const referenced = [...s.groups, ...(s.albumHistory || [])].some(owner => owner.albumRejections?.value.some(r => r.kind === 'placement' && r.target.groupId === g.id));
        if (!require('./organization').personalAlbum(g) && !referenced) return;
        s.albumHistory ||= [];
        // shortcut: retain 200 retired album records; add archive compaction if this limit is reached.
        if (s.albumHistory.length >= 200) throw new Error('Album decision history is full.');
        s.albumHistory.push(structuredClone(g));
    }

    retainCover(g) {
        const cover = this.acceptedCover?.(g.id);
        if (cover && g.metadata?.value?.reviewCover === undefined) g.metadata = decision({ ...g.metadata?.value, reviewCover: cover });
    }

    edit(edit) {
        if (!edit || typeof edit !== 'object' || Array.isArray(edit)
            || Object.keys(edit).some(k => !['action', 'keys', 'targetId', 'label', 'artist', 'expectedRevision', 'division', 'role', 'parentId', 'order', 'confirmation', 'names', 'fields', 'tags', 'color', 'hidden', 'collage', 'members', 'sectionId', 'ops', 'drop', 'layout', 'tag'].includes(k))
            || edit.color !== undefined && (!Number.isInteger(edit.color) || edit.color < 0 || edit.color > 6)
            || edit.hidden !== undefined && typeof edit.hidden !== 'boolean'
            || edit.tag !== undefined && (typeof edit.tag !== 'string' || clean(edit.tag).length > TAG_LIMIT)
            || edit.layout !== undefined && (!Array.isArray(edit.layout) || edit.layout.length > 500 || edit.layout.some(x => !x || typeof x !== 'object' || x.sectionId !== null && typeof x.sectionId !== 'string' || !Array.isArray(x.ids) || x.ids.length > 5000 || x.ids.some(id => typeof id !== 'string' || !id)))
            || ['collage', 'members'].some(k => edit[k] !== undefined && (!Array.isArray(edit[k]) || edit[k].length > (k === 'members' ? MAX_MEMBERS : 500) || edit[k].some(x => typeof x !== 'string' || !x)))
            || ['label', 'artist', 'division', 'role'].some(k => edit[k] !== undefined && typeof edit[k] !== 'string')
            || edit.sectionId !== undefined && edit.sectionId !== null && typeof edit.sectionId !== 'string'
            || edit.targetId !== undefined && edit.targetId !== null && typeof edit.targetId !== 'string'
            || edit.parentId !== undefined && edit.parentId !== null && typeof edit.parentId !== 'string'
            || edit.expectedRevision !== undefined && (!Number.isSafeInteger(edit.expectedRevision) || edit.expectedRevision < 0)) throw new Error('That change is not valid.');
        for (const v of [edit.label, edit.artist, ...Object.values(edit.fields || {})]) if (typeof v === 'string') nameFits(v);
        const { action, keys = [], targetId, label, artist, expectedRevision, division: selectedDivision, role: selectedRole, parentId = null, order } = edit;
        const personal = this.current().state.groups.filter(require('./organization').personalAlbum);
        const accepted = new Set(personal.flatMap(g => this.keys(this.doc.state, g.id)));
        const membershipEdit = ['move', 'remove', 'create'].includes(action) && keys.some(key => accepted.has(key))
            || action === 'move' && personal.some(g => g.id === targetId);
        const acceptedMerge = ['merge', 'nest', 'disc'].includes(action) && personal.some(g => keys.some(key => idOf(key) === g.id) || targetId === g.id);
        if (action === 'dissolve' || acceptedMerge || membershipEdit || edit.confirmation !== undefined) {
            if (!edit.confirmation || edit.confirmation !== this.previewEdit(edit).confirmation) throw new Error('Preview and confirm this membership change first.');
        }
        if (action === 'drop') {
            const { drop, ops } = edit;
            if (typeof drop?.id !== 'string' || !drop.id || !Array.isArray(drop.links) || !Array.isArray(drop.skips)) throw new Error('That drop is not valid.');
            checkDrop(this.doc.state, ops);
            return this.change(s => applyDrop(s, ops), expectedRevision, 'manual', { drop });
        }
        if (action === 'create' && Array.isArray(keys) && !keys.length && selectedDivision !== undefined) {
            if (!DIVISIONS.has(selectedDivision) || !['set', 'umbrella'].includes(selectedRole) || !clean(label)) throw new Error('Choose a division, role and name.');
            return this.change(s => {
                if (parentId) {
                    const parent = this.group(s, parentId);
                    if (selectedRole !== 'set' || parent.role !== 'umbrella' || parent.division !== selectedDivision) throw new Error('Choose a compatible parent.');
                }
                s.groups.push({ id: randomUUID(), division: selectedDivision, role: selectedRole, label: decision(clean(label)), parent: decision(parentId), metadata: decision({ legacyType: groupType(selectedDivision, selectedRole) }) });
            }, expectedRevision);
        }
        if (action === 'reorder') return this.change(s => this.orderGroups(s, selectedDivision, parentId, order), expectedRevision);
        if (!Array.isArray(keys) || !keys.length || new Set(keys).size !== keys.length || keys.some(k => typeof k !== 'string' || !k)) throw new Error('Select distinct groups or files first.');
        if (['display', 'albumMetadata', 'tags'].includes(action) && expectedRevision === undefined) throw new Error('Refresh the selection before editing.');
        if (action === 'tags') {
            const state = this.current().state;
            const byKey = firstBy(state.assets, 'key'), selected = keys.map(key => byKey.get(key));
            if (selected.some(a => !a) || selected.some(a => divisionOf(a) !== divisionOf(selected[0]))) throw new Error('Select files in one media division.');
            if (!edit.tags || typeof edit.tags !== 'object' || Array.isArray(edit.tags) || Object.keys(edit.tags).some(k => !['add', 'remove'].includes(k))) throw new Error('Those tag changes are not valid.');
            this.doc = this.store.commitTags(expectedRevision, keys, edit.tags);
            return this.doc;
        }
        return this.change(s => {
            const byId = firstBy(s.groups, 'id'), byKey = firstBy(s.assets, 'key');
            const groups = keys.map(key => byId.get(idOf(key)));
            const groupSelection = groups.every(Boolean);
            if (groupSelection && new Set(groups.map(g => g.id)).size !== groups.length) throw new Error('Select distinct groups first.');
            if (!groupSelection && groups.some(Boolean)) throw new Error('Select groups or files, not both.');
            const assets = groupSelection ? [] : keys.map(key => byKey.get(key));
            if (assets.some(a => !a)) throw new Error('A selected file changed. Refresh and try again.');
            const division = groupSelection ? groups[0].division : divisionOf(assets[0]);
            if (!division || (groupSelection ? groups.some(g => g.division !== division || g.role !== groups[0].role) : assets.some(a => divisionOf(a) !== division))) throw new Error('Select one compatible media division.');
            const role = groupSelection ? groups[0].role : 'set';
            if (action === 'display') {
                if (groupSelection || !edit.names || typeof edit.names !== 'object' || Array.isArray(edit.names)
                    || Object.keys(edit.names).length !== keys.length || keys.some(k => typeof edit.names[k] !== 'string' || !clean(edit.names[k]))) throw new Error('Provide a display name for every selected file.');
                for (const a of assets) a.display = decision({ ...a.display?.value, title: clean(edit.names[a.key]) });
            } else if (action === 'albumMetadata') {
                const fields = edit.fields;
                if (!groupSelection || division !== 'music' || role !== 'set' || !fields || typeof fields !== 'object' || Array.isArray(fields)
                    || !Object.keys(fields).length || Object.keys(fields).some(k => !['album', 'artist', 'year', 'genre'].includes(k))
                    || Object.values(fields).some(v => typeof v !== 'string' || v.length > 80) || fields.album !== undefined && !clean(fields.album)
                    || fields.year && !/^\d{4}$/.test(fields.year)) throw new Error('Those album details are not valid.');
                for (const g of groups) {
                    if (fields.album !== undefined) g.label = decision(clean(fields.album));
                    const { album, ...metadata } = fields;
                    g.metadata = decision({ ...g.metadata?.value, ...Object.fromEntries(Object.entries(metadata).map(([k, v]) => [k, clean(v)])) });
                }
            } else if (action === 'rename') {
                if (!groupSelection || groups.length !== 1 || !clean(label)) throw new Error('Select one group and type a name.');
                if (groups[0].label.value !== clean(label)) {
                    groups[0].label = decision(clean(label));
                }
                if (artist !== undefined && (groups[0].metadata?.value.artist || '') !== clean(artist)) groups[0].metadata = decision({ ...groups[0].metadata?.value, artist: clean(artist) });
            } else if (action === 'details') {
                const { color, hidden, collage, members, layout, tag } = edit;
                if (!groupSelection) {
                    if (assets.length !== 1 || [color, hidden, collage, members].some(x => x !== undefined) || !clean(label)) throw new Error('A file can only be renamed here.');
                    assets[0].display = decision({ ...assets[0].display?.value, title: clean(label) });
                } else {
                    if (label !== undefined) {
                        if (groups.length !== 1 || !clean(label)) throw new Error('Select one group and type a name.');
                        if (groups[0].label.value !== clean(label)) {
                            groups[0].label = decision(clean(label));
                        }
                    }
                    for (const g of groups) {
                        if (color !== undefined) { if (color || g.role === 'umbrella') g.color = decision(color); else delete g.color; } // 0 on a franchise is the user's None: kept, never re-dealt
                        if (hidden !== undefined) { if (hidden) g.hidden = decision(true); else delete g.hidden; }
                    }
                    if (tag !== undefined) { if (groups.length !== 1 || groups[0].role !== 'umbrella') throw new Error('Only a franchise has a tag.'); groups[0].metadata = decision({ ...groups[0].metadata?.value, tag: clean(tag) }); }
                    if (layout !== undefined) this.applyLayout(s, groups, layout);
                    if (collage !== undefined) {
                        if (groups.length !== 1 || groups[0].role !== 'umbrella' || collage.length > 4 || new Set(collage).size !== collage.length
                            || collage.some(c => byId.get(c)?.parent?.value !== groups[0].id)) throw new Error('Group changed. Refresh and try again.');
                        if (collage.length) groups[0].collage = decision(collage); else delete groups[0].collage;
                    }
                    if (members !== undefined) {
                        const own = firstBy(s.placements.filter(p => p.groupId.value === groups[0].id), 'assetKey');
                        if (groups.length !== 1 || groups[0].role !== 'set' || !members.length || new Set(members).size !== members.length || members.some(k => !own.has(k))) throw new Error('Group changed. Refresh and try again.');
                        orderFiles(members, own);
                    }
                }
            } else if (action === 'merge') {
                if (!groupSelection || !targetId || keys.includes(targetId)) throw new Error('Choose a separate target group.');
                for (const g of groups) this.mergeState(s, g.id, targetId, true);
                if (label !== undefined) { if (!clean(label)) throw new Error('Type a name first.'); this.group(s, targetId).label = decision(clean(label)); }
            } else if (action === 'nest') {
                // Each dragged franchise becomes one divider of the target; its own dividers are dropped.
                if (!groupSelection || !targetId || keys.includes(targetId)) throw new Error('Choose a separate target group.');
                const target = this.group(s, targetId);
                if ([target, ...groups].some(g => g.role !== 'umbrella' || g.division !== division)) throw new Error('Choose a franchise in the same division.');
                for (const g of groups) {
                    let divider = s.sections.find(x => x.groupId === target.id && lower(x.label.value) === lower(g.label.value));
                    if (!divider) { divider = { id: randomUUID(), groupId: target.id, label: decision(g.label.value) }; s.sections.push(divider); }
                    s.sections = s.sections.filter(x => x.groupId !== g.id);
                    for (const x of [...s.groups.filter(c => c.parent?.value === g.id), ...s.placements.filter(p => p.groupId.value === g.id)]) x.section = decision(divider.id);
                    this.mergeState(s, g.id, target.id, true);
                }
            } else if (action === 'disc') {
                // Combine: the other groups merge into the target. "members" is the file order, "names" the divider on a file.
                if (!groupSelection || !targetId || keys.includes(targetId)) throw new Error('Choose a separate target group.');
                const target = this.group(s, targetId);
                if ([target, ...groups].some(g => g.role !== 'set' || g.division !== target.division)) throw new Error('Choose groups of one type.');
                const ids = [target, ...groups].map(g => g.id);
                const placed = ids.flatMap(id => s.placements.filter(p => p.groupId.value === id));
                const { members, names } = edit, placedBy = firstBy(placed, 'assetKey');
                if (!members?.length || new Set(members).size !== members.length || members.some(k => !placedBy.has(k))
                    || !names || typeof names !== 'object' || Object.values(names).some(v => typeof v !== 'string')) throw new Error('Group changed. Refresh and try again.');
                if (label !== undefined) { if (!clean(label)) throw new Error('Type a name first.'); this.group(s, targetId).label = decision(clean(label)); }
                for (const g of groups) this.mergeState(s, g.id, target.id, true);
                orderFiles(members, placedBy);
                for (const a of members.map(key => byKey.get(key))) a.legacy = decision({ ...a.legacy?.value, dividers: clean(names[a.key] || '').slice(0, MAX_DIVIDER) });
            } else if (action === 'create' || action === 'move') {
                if (groupSelection && role !== 'set') throw new Error('Only leaf groups can move under a parent.');
                if (action === 'create' && !clean(label)) throw new Error('Type a group name first.');
                const target = action === 'create' ? {
                    id: randomUUID(), division, role: groupSelection ? 'umbrella' : 'set', label: decision(clean(label)), parent: decision(null), metadata: decision({})
                } : groupSelection && targetId === null ? null : this.group(s, targetId);
                if (action === 'create') s.groups.push(target);
                const from = groupSelection ? groups[0].parent?.value || null : null;
                if (target && (target.division !== division || target.role !== (groupSelection ? 'umbrella' : 'set'))) throw new Error('Choose a compatible group in the same division.');
                if (!groupSelection && edit.confirmation) this.retainCover(target);
                if (groupSelection) for (const g of groups) {
                    if (g.id === target?.id) throw new Error('A group cannot contain itself.');
                    if ((g.parent?.value || null) !== (target?.id || null)) { g.parent = decision(target?.id || null); delete g.section; }
                }
                else {
                    const placed = firstBy(s.placements, 'assetKey'), chosen = new Set(assets.map(a => a.key));
                    for (const a of assets) {
                        const p = placed.get(a.key);
                        if (!p) throw new Error('A selected file has no placement. Refresh and try again.');
                        if (p.groupId.value !== target.id) { p.groupId = decision(target.id); delete p.section; }
                    }
                    s.exclusions = s.exclusions.filter(e => !chosen.has(e.assetKey) || e.kind !== 'ungrouped');
                }
                if ('sectionId' in edit) {
                    const sec = edit.sectionId && s.sections.find(x => x.id === edit.sectionId);
                    if (!groupSelection || !target || edit.sectionId && sec?.groupId !== target.id) throw staleError('The library changed. Refresh and try again.');
                    const picked = new Set(keys), peers = s.groups.filter(x => x.parent?.value === target.id && !picked.has(x.id) && (x.section?.value || null) === edit.sectionId);
                    let next = Math.max(-1, ...peers.map(x => x.order?.value ?? -1)) + 1;
                    for (const g of groups) { g.section = decision(edit.sectionId); g.order = decision(next++); }
                }
                if (edit.members !== undefined) {
                    if (groupSelection) throw new Error('Only files have member order.');
                    const own = firstBy(s.placements.filter(p => p.groupId.value === target.id), 'assetKey');
                    if (!edit.members.length || new Set(edit.members).size !== edit.members.length || edit.members.some(k => !own.has(k))) throw new Error('Group changed. Refresh and try again.');
                    orderFiles(edit.members, own);
                }
                if (order !== undefined) { if (!groupSelection) throw new Error('Only groups have sibling order.'); this.orderGroups(s, division, target?.id || null, order); }
                else if (action === 'create' && groupSelection) this.placeFranchise(s, target, from);
            } else if (action === 'remove') {
                if (groupSelection) {
                    if (groups.some(g => g.role !== 'set')) throw new Error('Select leaf groups to remove from their parent.');
                    for (const g of groups) { g.parent = decision(null); delete g.section; }
                } else {
                    const placed = firstBy(s.placements, 'assetKey');
                    for (const a of assets) {
                        const p = placed.get(a.key);
                        if (!p) throw new Error('A selected file has no placement. Refresh and try again.');
                        p.groupId = decision(null); delete p.section;
                    }
                    this.exclude(s, assets.map(a => a.key), 'ungrouped');
                }
            } else if (action === 'dissolve') {
                if (!groupSelection || groups.length !== 1) throw new Error('Select one group to dissolve.');
                const ids = new Set([groups[0].id, ...s.groups.filter(g => g.parent?.value === groups[0].id).map(g => g.id)]);
                for (const g of s.groups.filter(g => ids.has(g.id))) this.archiveAlbum(s, g);
                const freed = s.placements.filter(p => ids.has(p.groupId.value));
                for (const p of freed) { p.groupId = decision(null); delete p.section; }
                this.exclude(s, freed.map(p => p.assetKey), 'ungrouped');
                s.sections = s.sections.filter(x => !ids.has(x.groupId));
                s.groups = s.groups.filter(x => !ids.has(x.id));
            } else if (action === 'ungroup') {
                if (!groupSelection || groups.length !== 1) throw new Error('Select one group to ungroup.');
                const g = groups[0];
                if (require('./organization').personalAlbum(g)) throw new Error('Reset personal album decisions before deleting their group.');
                if (g.role === 'umbrella') for (const c of s.groups.filter(c => c.parent?.value === g.id)) { c.parent = decision(null); delete c.section; }
                const freed = s.placements.filter(p => p.groupId.value === g.id);
                for (const p of freed) { p.groupId = decision(null); delete p.section; }
                this.exclude(s, freed.map(p => p.assetKey), 'ungrouped');
                s.sections = s.sections.filter(x => x.groupId !== g.id);
                s.groups = s.groups.filter(x => x.id !== g.id);
            } else throw new Error('That change is not supported.');
        }, expectedRevision);
    }

    // Puts a new franchise right after the one it came from, else first.
    placeFranchise(s, made, after) {
        const list = s.groups.filter(g => g.division === made.division && g.role === 'umbrella' && !g.parent?.value && g.id !== made.id)
            .sort((a, b) => rankOf(a) - rankOf(b) || natural(a.label.value, b.label.value) || natural(a.id, b.id)).map(g => g.id);
        list.splice(list.indexOf(after) + 1, 0, made.id);
        this.orderGroups(s, made.division, null, list);
    }

    orderGroups(s, division, parentId, order) {
        if (!DIVISIONS.has(division)) throw new Error('Choose a media division.');
        if (parentId) { const parent = this.group(s, parentId); if (parent.role !== 'umbrella' || parent.division !== division) throw new Error('Choose a compatible parent.'); }
        const siblings = s.groups.filter(g => g.division === division && (g.parent?.value || null) === parentId)
            .sort((a, b) => (a.order?.value ?? Infinity) - (b.order?.value ?? Infinity) || a.label.value.localeCompare(b.label.value, undefined, { numeric: true }) || a.id.localeCompare(b.id));
        const byId = firstBy(siblings, 'id');
        if (!Array.isArray(order) || !order.length || new Set(order).size !== order.length || order.some(id => typeof id !== 'string' || !byId.has(id))) throw new Error('Group order changed. Refresh and try again.');
        [...new Set([...order, ...byId.keys()])].forEach((id, i) => { byId.get(id).order = decision(i); });
    }

    mergeState(s, source, target, confirmed = false) {
        const from = this.group(s, source), to = this.group(s, target);
        if (from.id === to.id || from.division !== to.division || from.role !== to.role) throw new Error('Choose a different compatible group in the same division.');
        if ([from, to].some(require('./organization').personalAlbum) && !confirmed) throw new Error('Preview and confirm merging groups with accepted membership.');
        this.archiveAlbum(s, from);
        if (confirmed) this.retainCover(to);
        for (const section of s.sections) if (section.groupId === from.id) section.groupId = to.id;
        for (const g of s.groups) if (g.parent?.value === from.id) g.parent = decision(to.id);
        for (const p of s.placements) if (p.groupId.value === from.id) p.groupId = decision(to.id);
        s.groups = s.groups.filter(g => g.id !== from.id);
    }

    target(s, nameOrId, division, role, origin = 'manual', type) {
        const direct = s.groups.find(g => g.id === idOf(nameOrId));
        if (direct) { if (direct.division !== division || direct.role !== role) throw new Error('Target is in another division or has an incompatible role.'); return direct; }
        const matches = s.groups.filter(g => g.division === division && g.role === role && lower(g.label.value) === lower(nameOrId));
        if (matches.length) throw new Error('That group is no longer in the library. Refresh the group choices.');
        if (!clean(nameOrId)) throw new Error('Type a name first.');
        const g = { id: randomUUID(), division, role, label: decision(clean(nameOrId), origin), parent: decision(null, origin), metadata: decision({ legacyType: type || (division === 'music' ? role === 'umbrella' ? 'franchise' : 'album' : division === 'sfx' ? role === 'umbrella' ? 'collection' : 'pack' : role === 'umbrella' ? 'series' : 'season') }, origin) };
        s.groups.push(g);
        return g;
    }

    ungroup(key, revision) {
        return this.edit({ action: 'ungroup', keys: [key], expectedRevision: revision });
    }

    // keys: distinct asset keys, excluded in one pass over the list.
    exclude(s, keys, kind) {
        const chosen = new Set(keys);
        s.exclusions = s.exclusions.filter(x => !chosen.has(x.assetKey) || x.kind !== kind);
        for (const assetKey of keys) s.exclusions.push({ assetKey, kind, decision: decision(true) });
    }

    join(key, target, revision) {
        return this.change(s => { const g = this.group(s, key); if (g.role !== 'set') throw new Error('Only a playable set can join a group.'); const to = target ? this.target(s, target, g.division, 'umbrella') : null; g.parent = decision(to?.id || null); delete g.section; }, revision);
    }

    // Franchise details: the dividers in order, each with its groups in order, in one change. A group from another franchise moves in.
    applyLayout(s, groups, layout) {
        const [franchise] = groups;
        if (groups.length !== 1 || franchise.role !== 'umbrella') throw new Error('Group changed. Refresh and try again.');
        const seen = new Set(), byId = firstBy(s.groups, 'id');
        for (const { sectionId, ids } of layout) {
            if (sectionId && s.sections.find(x => x.id === sectionId)?.groupId !== franchise.id) throw staleError('The library changed. Refresh and try again.');
            ids.forEach((id, i) => {
                const g = byId.get(id);
                if (!g || g.role !== 'set' || g.division !== franchise.division || seen.has(id)) throw new Error('Group changed. Refresh and try again.');
                seen.add(id);
                if ((g.parent?.value || null) !== franchise.id) g.parent = decision(franchise.id);
                if (sectionId) { if (g.section?.value !== sectionId) g.section = decision(sectionId); } else delete g.section;
                if (g.order?.value !== i) g.order = decision(i);
            });
        }
    }

    metadata(key, field, value, revision) {
        return this.change(s => { const g = this.group(s, key); g.metadata = decision({ ...g.metadata?.value, [field]: value }); }, revision);
    }

    section(key, name, revision) {
        return this.change(s => {
            const g = this.group(s, key), parent = this.group(s, g.parent?.value);
            let section = s.sections.find(x => x.groupId === parent.id && lower(x.label.value) === lower(name));
            if (name && !section) { section = { id: randomUUID(), groupId: parent.id, label: decision(clean(name)) }; s.sections.push(section); }
            g.section = decision(section?.id || null);
        }, revision);
    }

    editSections({ action, groupId, sectionId, label, destinationId = null, keys = [], order = [], after = null, before = null, expectedRevision }) {
        return this.change(s => {
            const owner = this.group(s, groupId);
            let section = s.sections.find(x => x.id === sectionId && x.groupId === owner.id);
            const siblings = s.sections.filter(x => x.groupId === owner.id);
            // The built-in block (members under no divider) has the id ''. Renaming or moving it makes it a real divider, placed last.
            const sorted = () => [...siblings].sort((a, b) => (a.order?.value ?? Infinity) - (b.order?.value ?? Infinity) || a.label.value.localeCompare(b.label.value, undefined, { numeric: true }));
            const adopt = name => {
                const unfiled = [...s.groups.filter(x => x.parent?.value === owner.id), ...s.placements.filter(x => x.groupId.value === owner.id)].filter(x => !siblings.some(d => d.id === x.section?.value));
                if (!unfiled.length) throw staleError('The library changed. Refresh and try again.');
                sorted().forEach((x, i) => { x.order = decision(i); });
                const made = { id: randomUUID(), groupId: owner.id, label: decision(name), order: decision(siblings.length) };
                s.sections.push(made); siblings.push(made);
                for (const member of unfiled) member.section = decision(made.id);
                return made.id;
            };
            const blockName = require('./editactions').words(owner.division).looseHead;
            // Moving the built-in block to another franchise makes it a real divider first.
            if (action === 'moveSection' && sectionId === '') { sectionId = adopt(blockName); section = s.sections.find(x => x.id === sectionId); }
            if (sectionId === '' && ['remove', 'toFranchise'].includes(action)) throw new Error('Rename or move that block first, then it is a divider.');
            const builtIn = action === 'rename' && sectionId === '';
            if (['rename', 'remove', 'toFranchise', 'moveSection'].includes(action) && !section && !builtIn) throw staleError('The library changed. Refresh and try again.');
            if (builtIn) {
                if (!clean(label)) throw new Error('Type a divider name first.');
                adopt(clean(label));
            } else if (action === 'create') {
                if (!clean(label)) throw new Error('Type a divider name first.');
                const made = { id: randomUUID(), groupId: owner.id, label: decision(clean(label)), order: decision(siblings.length) };
                if (after) {
                    const list = sorted(), at = list.findIndex(x => x.id === after);
                    if (at < 0) throw staleError('The library changed. Refresh and try again.');
                    list.splice(at + 1, 0, made);
                    list.forEach((x, i) => { x.order = decision(i); });
                }
                s.sections.push(made);
            } else if (action === 'rename') {
                if (!clean(label)) throw new Error('Type a divider name first.');
                section.label = decision(clean(label));
            } else if (action === 'remove' || action === 'assign') {
                if (action === 'assign' && (!Array.isArray(keys) || !keys.length || new Set(keys).size !== keys.length)) throw new Error('Select distinct members first.');
                if (destinationId && (!siblings.some(x => x.id === destinationId) || destinationId === sectionId)) throw new Error('Choose another section in this group.');
                const members = action === 'remove' ? [...s.groups, ...s.placements].filter(x => x.section?.value === sectionId) : keys.map(key => s.groups.find(g => g.id === idOf(key)) || s.placements.find(p => p.assetKey === key));
                if (members.some(x => !x || ('assetKey' in x ? x.groupId.value !== owner.id : x.parent?.value !== owner.id))) throw new Error('Selected member changed or belongs to another group.');
                for (const member of members) member.section = decision(destinationId);
                if (action === 'remove') s.sections = s.sections.filter(x => x.id !== sectionId);
            } else if (action === 'toFranchise') {
                // The divider becomes a franchise of its own; what sat under it moves along.
                if (owner.role !== 'umbrella') throw new Error('Choose a franchise divider.');
                if (![...s.groups.filter(x => x.parent?.value === owner.id), ...s.placements.filter(x => x.groupId.value === owner.id)].some(x => x.section?.value === sectionId)) throw new Error('That divider is empty. Put something in it first.');
                const made = { id: randomUUID(), division: owner.division, role: 'umbrella', label: decision(section.label.value), parent: decision(null), metadata: decision({}) };
                s.groups.push(made);
                for (const g of s.groups.filter(x => x.parent?.value === owner.id && x.section?.value === sectionId)) { g.parent = decision(made.id); delete g.section; }
                for (const p of s.placements.filter(x => x.groupId.value === owner.id && x.section?.value === sectionId)) { p.groupId = decision(made.id); delete p.section; }
                s.sections = s.sections.filter(x => x.id !== sectionId);
                this.placeFranchise(s, made, owner.id);
            } else if (action === 'moveSection') {
                // The divider goes to another franchise, before one of its dividers or last; what sits under it moves along.
                const target = this.group(s, destinationId);
                if (target.id === owner.id || target.role !== 'umbrella' || target.division !== owner.division) throw new Error('Choose another franchise.');
                const list = s.sections.filter(x => x.groupId === target.id).sort((a, b) => (a.order?.value ?? Infinity) - (b.order?.value ?? Infinity) || a.label.value.localeCompare(b.label.value, undefined, { numeric: true }));
                const at = before ? list.findIndex(x => x.id === before) : list.length;
                if (at < 0) throw staleError('The library changed. Refresh and try again.');
                section.groupId = target.id;
                for (const g of s.groups.filter(x => x.parent?.value === owner.id && x.section?.value === sectionId)) g.parent = decision(target.id);
                for (const p of s.placements.filter(x => x.groupId.value === owner.id && x.section?.value === sectionId)) p.groupId = decision(target.id);
                list.splice(at, 0, section);
                list.forEach((x, i) => { x.order = decision(i); });
            } else if (action === 'reorderSections') {
                // The built-in block is drawn last anyway: a trailing '' needs no divider.
                if (Array.isArray(order) && order.at(-1) === '') order = order.slice(0, -1);
                if (Array.isArray(order) && order.includes('')) { const id = adopt(blockName); order = order.map(x => x || id); }
                if (!Array.isArray(order) || order.length !== siblings.length || new Set(order).size !== order.length || order.some(id => !siblings.some(x => x.id === id))) throw staleError('The library changed. Refresh and try again.');
                order.forEach((id, i) => { siblings.find(x => x.id === id).order = decision(i); });
            } else if (action === 'reorderMembers') {
                if (sectionId && !section) throw staleError('The library changed. Refresh and try again.');
                const members = [...s.groups.filter(x => x.parent?.value === owner.id && (x.section?.value || null) === (sectionId || null)), ...s.placements.filter(x => x.groupId.value === owner.id && (x.section?.value || null) === (sectionId || null))];
                if (!Array.isArray(order) || !order.length || new Set(order).size !== order.length || order.some(id => !members.some(x => (x.assetKey || x.id) === id))) throw new Error('Member order changed. Refresh and try again.');
                [...order, ...members.map(x => x.assetKey || x.id).filter(id => !order.includes(id))].forEach((id, i) => { const member = members.find(x => (x.assetKey || x.id) === id); member.order = decision(i); });
            } else throw new Error('That divider change is not supported.');
        }, expectedRevision);
    }

    divider(key, label, revision) {
        return this.change(s => { const a = s.assets.find(a => a.key === key); if (!a) throw new Error('File changed. Refresh and try again.'); a.legacy = decision({ ...a.legacy?.value, dividers: clean(label).slice(0, MAX_DIVIDER) }); }, revision);
    }

    // The user's "Music" / "Sound effect" choice for a sound: it moves to that view (the file stays where it is),
    // leaves a group of the other division, and `chosen` keeps scans from re-sorting it. Unknown keys are ignored.
    setDivision(key, division) {
        if (!['music', 'sfx'].includes(division)) throw new Error('That category is not supported.');
        const doc = this.store.load();
        if (!doc?.state.assets.some(a => a.key === key && a.kind === 'audio')) return;
        this.doc = doc;
        this.change(s => {
            const a = s.assets.find(a => a.key === key), p = s.placements.find(p => p.assetKey === key);
            a.division = division;
            a.chosen = decision(division);
            const group = p && s.groups.find(g => g.id === p.groupId.value);
            if (!group || group.division === division) return;
            p.groupId = decision(null);
            delete p.section;
            this.exclude(s, [key], 'ungrouped');
        }, doc.revision);
    }
}

module.exports = { LibraryOrganization, divisionOf, dropEmptied, rankOf };
