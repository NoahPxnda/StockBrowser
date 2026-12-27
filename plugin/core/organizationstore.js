const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { replaceFileSync } = require('./jsonfile');
const { staleError, checkState, validateState, enforceOrigin, clone, sameJson, TYPED_DIVISIONS } = require('./organization');
const { migrateLegacy } = require('./organizationmigration');
const { showKey } = require('./groupnames');

// Files whose folder type now sorts them elsewhere. division: Map of asset key to the division the scan gives it.
function resorted(state, division, groups, soundKeys) {
    const placedBy = new Map(state.placements.map(x => [x.assetKey, x]));
    const out = [];
    for (const a of state.assets) {
        if (!division.has(a.key)) continue;
        const to = division.get(a.key);
        const p = placedBy.get(a.key);
        const g = p?.groupId.value && groups.get(p.groupId.value);
        if (a.kind === 'audio') {
            // An explicit audio type supersedes an earlier automatic classification.
            if (a.chosen || to === a.division || !(to === 'music' || to === 'sfx' && soundKeys?.has(a.key))) continue;
            const moved = g && g.division !== to;
            if (moved && (p.groupId.origin === 'manual' || (to === 'sfx' && p.groupId.origin === 'legacy'))) continue;
            out.push({ a, p, to, moved });
        } else {
            // A GIF, Texture or Illustration folder type (set or removed) re-sorts its files, unless a manual group holds them.
            const next = to ?? null;
            if (next === (a.division ?? null) || !(TYPED_DIVISIONS.has(next) || TYPED_DIVISIONS.has(a.division))) continue;
            const moved = g && g.division !== (next || a.kind);
            if (moved && p.groupId.origin === 'manual') continue;
            out.push({ a, p, to: next, moved });
        }
    }
    return out;
}

// Scans only add discoveries. Accepted decisions, including removed mapped groups, remain authoritative.
function reconcileState(previous, fresh, ids, newIds, soundKeys) {
    const state = clone(previous);
    const groups = new Map(state.groups.map(g => [g.id, g]));
    const sections = new Map();
    for (const g of fresh.groups) {
        const id = ids.get(g.id);
        if (!id || groups.has(id) || !newIds.has(id)) continue;
        const added = clone(g);
        added.id = id;
        if (added.parent?.value) added.parent.value = ids.get(added.parent.value) || null;
        if (added.parent?.value && !groups.has(added.parent.value)) added.parent.value = null;
        delete added.section;
        state.groups.push(added);
        groups.set(id, added);
    }
    // Groups stored before evidence existed: write the current confidence where nobody has decided anything.
    for (const g of fresh.groups) {
        const stored = groups.get(ids.get(g.id)), evidence = g.metadata?.value?.evidence;
        if (!stored || newIds.has(stored.id) || !evidence || stored.metadata?.origin !== 'source' || stored.label?.origin !== 'source') continue;
        if (JSON.stringify(stored.metadata.value?.evidence) !== JSON.stringify(evidence)) stored.metadata = { ...stored.metadata, value: { ...stored.metadata.value, evidence: clone(evidence) } };
    }
    const sectionAt = new Map(state.sections.map(x => [`${x.groupId}\u0000${x.label.value}`, x]));
    for (const s of fresh.sections) {
        const groupId = ids.get(s.groupId);
        if (!groups.has(groupId)) continue;
        const existing = sectionAt.get(`${groupId}\u0000${s.label.value}`);
        if (existing) sections.set(s.id, existing.id);
        else if (newIds.has(groupId)) {
            const added = { ...clone(s), groupId };
            state.sections.push(added); sectionAt.set(`${groupId}\u0000${s.label.value}`, added);
            sections.set(s.id, s.id);
        }
    }
    for (const g of fresh.groups) {
        const added = groups.get(ids.get(g.id));
        if (added && newIds.has(added.id) && added.parent?.value && sections.has(g.section?.value)) added.section = { ...g.section, value: sections.get(g.section.value) };
    }
    for (const { a, p, to, moved } of resorted(state, new Map(fresh.assets.map(a => [a.key, a.division])), groups, soundKeys)) {
        a.division = to;
        if (moved) {
            p.groupId = { ...p.groupId, value: null };
            delete p.section;
        }
    }
    const knownAssets = new Set(state.assets.map(a => a.key));
    const addedAssets = fresh.assets.filter(a => !knownAssets.has(a.key));
    state.assets.push(...clone(addedAssets));
    const addedKeys = new Set(addedAssets.map(a => a.key));
    for (const p of fresh.placements) {
        if (!addedKeys.has(p.assetKey)) continue;
        const added = clone(p);
        added.groupId.value = ids.get(p.groupId.value) || null;
        if (!groups.has(added.groupId.value)) added.groupId.value = null;
        delete added.section;
        state.placements.push(added);
    }
    state.exclusions.push(...clone(fresh.exclusions.filter(e => addedKeys.has(e.assetKey))));
    // A stored source group with no files (an old reset or scan left it empty): its undecided files go back in.
    const used = new Set(previous.placements.map(p => p.groupId.value).filter(Boolean));
    const excluded = new Set(state.exclusions.map(e => e.assetKey));
    const handsOff = g => g.role === 'set' && g.label?.origin === 'source' && Object.values(g).every(v => !v || typeof v !== 'object' || !v.origin || v.origin === 'source');
    const freshPlace = new Map(fresh.placements.map(p => [p.assetKey, p]));
    for (const p of state.placements) {
        if (p.groupId.value || p.groupId.origin !== 'source' || p.section || addedKeys.has(p.assetKey) || excluded.has(p.assetKey)) continue;
        const id = ids.get(freshPlace.get(p.assetKey)?.groupId.value), g = id && groups.get(id);
        if (g && !used.has(id) && !newIds.has(id) && handsOff(g)) p.groupId = { value: id, origin: 'source' };
    }
    const pending = new Set(fresh.pending.map(p => `${p.map}\0${p.key}`));
    const addedGroups = fresh.groups.filter(g => newIds.has(ids.get(g.id)));
    const addedPaths = new Set(addedAssets.map(a => a.path?.toLowerCase()).filter(Boolean));
    state.pending = state.pending.filter(p => {
        if (pending.has(`${p.map}\0${p.key}`)) return true;
        if (addedPaths.has(p.key.toLowerCase())) return false;
        return !addedGroups.some(g => (p.map === 'groupMeta' && showKey(g.label.value) === p.key)
            || Object.prototype.hasOwnProperty.call(g.metadata?.value?.[p.map] || {}, p.key));
    });
    return validateState(state);
}

function validateDocument(doc) {
    if (!doc || doc.schemaVersion !== 1 || !Number.isSafeInteger(doc.revision) || doc.revision < 0) throw new Error('Unsupported organization document');
    checkState(doc.state);
    if (doc.undo !== null) checkState(doc.undo);
    if (doc.redo) checkState(doc.redo);
    if (!doc.migration || doc.migration.version !== 1 || !doc.migration.original || !doc.migration.groupIds) throw new Error('Invalid organization migration');
    return doc;
}

// The same state with every row that did not change taken from `before`.
const ROW = { groups: g => g.id, sections: s => s.id, assets: a => a.key, placements: p => p.assetKey };
function shareRows(before, state) {
    const out = {};
    for (const [name, value] of Object.entries(state)) {
        const key = ROW[name];
        if (!key || !Array.isArray(before[name])) { out[name] = sameJson(before[name], value) ? before[name] : clone(value); continue; }
        const old = new Map(before[name].map(x => [key(x), x]));
        out[name] = value.map(x => { const o = old.get(key(x)); return o && sameJson(o, x) ? o : clone(x); });
    }
    return out;
}

class OrganizationStore {
    constructor(file, tags = null) {
        this.file = file;
        this.tags = tags;
        this.cache = null; // { mtimeMs, size, doc }: the parsed document while the file is unchanged
    }

    load() {
        let stat = null;
        try { stat = fs.statSync(this.file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (!stat) { this.cache = null; return null; }
        if (this.cache && this.cache.mtimeMs === stat.mtimeMs && this.cache.size === stat.size && !this.cache.doc.pendingTags) return this.cache.doc;
        let raw;
        try { raw = fs.readFileSync(this.file, 'utf8'); }
        catch (error) { if (error.code === 'ENOENT') { this.cache = null; return null; } throw error; }
        const doc = validateDocument(JSON.parse(raw));
        if (doc.undo) doc.undo = shareRows(doc.state, doc.undo);
        if (doc.redo) doc.redo = shareRows(doc.state, doc.redo);
        if (doc.pendingTags) return this.withLock(() => this.recoverTags(validateDocument(JSON.parse(fs.readFileSync(this.file, 'utf8')))));
        this.cache = { mtimeMs: stat.mtimeMs, size: stat.size, doc };
        return doc;
    }

    withLock(action) {
        if (this.locked) return action();
        return require('./reviewlock').withLock(`${this.file}.lock`, () => {
            this.locked = true;
            try { return action(); } finally { this.locked = false; }
        });
    }

    tagSnapshot(data, keys) { return Object.fromEntries(keys.map(key => [key, data.items[key] || null])); }

    recoverTags(doc) {
        const pending = doc.pendingTags;
        if (!pending) return doc;
        if (!this.tags || pending.file !== this.tags.file) throw new Error('Restore the original tags library before recovering this edit.');
        const next = validateDocument(pending.next);
        if (next.pendingTags || next.revision !== doc.revision + 1) throw new Error('Invalid tag recovery revision');
        return this.tags.withLock(() => {
            const data = clone(this.tags.fresh());
            const keys = Object.keys(pending.before);
            if (!keys.length || keys.length > 500 || JSON.stringify(keys) !== JSON.stringify(Object.keys(pending.after))) throw new Error('Invalid tag recovery selection');
            const current = JSON.stringify(this.tagSnapshot(data, keys));
            if (current !== JSON.stringify(pending.before) && current !== JSON.stringify(pending.after)) throw new Error('Tags changed. Recovery blocked to preserve another edit.');
            if (current !== JSON.stringify(pending.after)) {
                for (const key of keys) {
                    if (pending.after[key] === null) delete data.items[key];
                    else data.items[key] = pending.after[key];
                }
                this.tags.write(data);
            }
            this.write(next); return next;
        });
    }

    commitTags(expectedRevision, keys, edit) {
        if (!this.tags) throw new Error('Tags are not available right now.');
        return this.withLock(() => {
            const current = this.load();
            if (!current || current.revision !== expectedRevision) throw staleError('The library changed. Refresh and try again.');
            if (!keys.length || keys.length > 500 || keys.some(key => !current.state.assets.some(a => a.key === key))) throw new Error('Those files cannot be tagged');
            return this.tags.withLock(() => {
                const data = clone(this.tags.fresh());
                const before = clone(this.tagSnapshot(data, keys));
                this.tags.batch(data, keys, edit);
                const after = clone(this.tagSnapshot(data, keys));
                if (JSON.stringify(before) === JSON.stringify(after)) return current;
                if (Buffer.byteLength(JSON.stringify([before, after])) > 1024 * 1024) throw new Error('Tag selection is too large. Select fewer files.');
                const undoTags = { file: this.tags.file, before: after, after: before };
                const next = { ...current, revision: current.revision + 1, undo: current.state, undoTags, lastManualRevision: current.revision + 1 };
                delete next.redo;
                delete next.lastDrop;
                const pending = { ...current, pendingTags: { file: this.tags.file, before, after, next } };
                this.write(pending);
                return this.recoverTags(pending);
            });
        });
    }

    write(document) {
        const temporary = `${this.file}.${crypto.randomUUID()}.tmp`;
        let handle, text;
        try {
            handle = fs.openSync(temporary, 'wx');
            text = JSON.stringify(document);
            fs.writeFileSync(handle, text);
            fs.fsyncSync(handle);
            fs.closeSync(handle);
            handle = null;
            replaceFileSync(temporary, this.file);
            // Every caller passes a fresh document it no longer mutates (callers get a parsed copy), so the cache may hold it.
            const stat = fs.statSync(this.file);
            this.cache = document.pendingTags ? null : { mtimeMs: stat.mtimeMs, size: stat.size, doc: document };
            return text;
        } catch (error) {
            if (handle !== null && handle !== undefined) fs.closeSync(handle);
            try { fs.unlinkSync(temporary); } catch (cleanupError) { if (cleanupError.code !== 'ENOENT') throw cleanupError; }
            throw error;
        }
    }

    migrate(input) {
        return this.withLock(() => {
            const existing = this.load();
            if (existing) return existing;
            const { state, migration } = migrateLegacy(input);
            const doc = validateDocument({ schemaVersion: 1, revision: 0, state, undo: null, migration });
            return JSON.parse(this.write(doc)); // the text just written: no second stringify
        });
    }

    // The common scan: files were added and nothing else changed. Writes the same document as reconcile() without
    // copying the stored rows. Returns null when anything else is going on; the caller then runs reconcile().
    // division: Map of every listed key, in inventory order. make(key): the card of one of them.
    addFiles({ division, make, soundKeys, groupOverrides }) {
        if (Object.values(groupOverrides || {}).some(map => Object.keys(map || {}).length)) return null;
        return this.withLock(() => {
            const current = this.load();
            if (!current || current.migration.evidenceVersion !== 2) return null;
            const states = [current.state, current.undo, current.redo].filter(Boolean);
            const known = new Map(states.map(s => [s, new Set(s.assets.map(a => a.key))]));
            const added = [...division.keys()].filter(key => states.some(s => !known.get(s).has(key)));
            if (!added.length || states.some(s => resorted(s, division, new Map(s.groups.map(g => [g.id, g])), soundKeys).length)) return null;
            const fresh = migrateLegacy({ inventory: added.map(make), groups: [] }).state;
            if (fresh.assets.some((a, i) => a.key !== added[i] || a.division !== (division.get(a.key) ?? null))) return null;
            const add = s => {
                const assets = fresh.assets.filter(a => !known.get(s).has(a.key)), keys = new Set(assets.map(a => a.key));
                const paths = new Set(assets.map(a => a.path?.toLowerCase()).filter(Boolean));
                const next = { ...s, assets: [...s.assets, ...assets], placements: [...s.placements, ...fresh.placements.filter(p => keys.has(p.assetKey))],
                    pending: s.pending.filter(p => !paths.has(p.key.toLowerCase())) };
                checkState(next);
                return next;
            };
            const next = { ...current, revision: current.revision + 1, state: add(current.state), undo: current.undo && add(current.undo), ...(current.redo ? { redo: add(current.redo) } : {}) };
            this.write(next);
            return next;
        });
    }

    reconcile(input) {
        return this.withLock(() => {
            const current = this.load();
            const fresh = migrateLegacy(input);
            if (!current) {
                fresh.migration.evidenceVersion = 2;
                const initial = validateDocument({ schemaVersion: 1, revision: 0, ...fresh, undo: null });
                this.write(initial); return initial;
            }
            const migration = clone(current.migration);
            migration.evidenceVersion = 2;
            const ids = new Map();
            const newIds = new Set();
            const keysByGroup = new Map();
            for (const [k, id] of Object.entries(fresh.migration.groupIds)) (keysByGroup.get(id) || keysByGroup.set(id, []).get(id)).push(k);
            for (const g of fresh.state.groups) {
                const keys = keysByGroup.get(g.id) || [];
                const matches = [...new Set(keys.map(k => migration.groupIds[k]).filter(Boolean))];
                if (!keys.length || matches.length > 1 || keys.some(k => migration.ambiguousGroupIds?.includes(k))) continue;
                const id = matches[0] || g.id;
                if (!matches.length) newIds.add(id);
                ids.set(g.id, id);
                for (const key of keys) migration.groupIds[key] = id;
            }
            const state = reconcileState(current.state, fresh.state, ids, newIds, input.soundKeys);
            const undo = current.undo && reconcileState(current.undo, fresh.state, ids, newIds, input.soundKeys);
            const redo = current.redo && reconcileState(current.redo, fresh.state, ids, newIds, input.soundKeys);
            const next = validateDocument({ ...current, state, undo, ...(redo ? { redo } : {}), migration });
            if (JSON.stringify(next) === JSON.stringify(current)) return current;
            next.revision++;
            this.write(next); return next;
        });
    }

    // undo: replaces the stored undo state. drop: marks the commit as an Explorer drop (doc.lastDrop),
    // which every later commit, undo and redo forgets.
    commit(expectedRevision, candidateState, origin, { undo, drop } = {}) {
        return this.withLock(() => {
            const current = this.load();
            if (!current) throw new Error('The library is not loaded yet.');
            if (current.revision !== expectedRevision) throw staleError('The library changed. Refresh and try again.');
            checkState(candidateState);
            const state = shareRows(current.state, candidateState);
            enforceOrigin(current.state, state, origin);
            const next = { ...current, revision: current.revision + 1, state, undo: undo || current.state };
            delete next.lastDrop;
            if (drop) next.lastDrop = drop;
            if (origin === 'manual') next.lastManualRevision = next.revision; // Undo organize refuses once a hand edit follows the run
            delete next.undoTags;
            delete next.redo;
            this.write(next); return next;
        });
    }

    // Fills in franchise colours ({ groupId: 1..6 }) without a new revision or undo step: it is cosmetic,
    // so open panels and pending edits stay valid.
    paint(colours) {
        return this.withLock(() => {
            const current = this.load();
            if (!current) return null;
            const next = clone(current);
            let changed = false;
            for (const g of next.state.groups) if (colours[g.id]) { g.color = { value: colours[g.id], origin: 'manual' }; changed = true; }
            return changed ? JSON.parse(this.write(validateDocument(next))) : current;
        });
    }

    undo(expectedRevision, { redo = true } = {}) {
        return this.withLock(() => {
            const current = this.load();
            if (!current) throw new Error('The library is not loaded yet.');
            if (current.revision !== expectedRevision) throw staleError('The library changed. Refresh and try again.');
            if (!current.undo) throw new Error('Nothing to undo.');
            const next = { ...current, revision: current.revision + 1, state: current.undo, undo: null, lastManualRevision: current.revision + 1 };
            delete next.undoTags;
            delete next.redo;
            delete next.lastDrop;
            if (redo && !current.undoTags) next.redo = current.state; // a tag undo lives in another file, so it cannot be redone
            if (current.undoTags) {
                const pending = { ...current, pendingTags: { ...current.undoTags, next } };
                // Confirm the external state before recording an Undo intent.
                if (!this.tags || current.undoTags.file !== this.tags.file) throw new Error('Restore the original tags library before Undo.');
                return this.tags.withLock(() => {
                    const snapshot = this.tagSnapshot(this.tags.fresh(), Object.keys(current.undoTags.before));
                    if (JSON.stringify(snapshot) !== JSON.stringify(current.undoTags.before)) throw new Error('Tags changed. Undo blocked to preserve another edit.');
                    this.write(pending);
                    return this.recoverTags(pending);
                });
            }
            this.write(next); return next;
        });
    }

    // One step, mirroring Undo: puts back the state the last Undo removed.
    redo(expectedRevision) {
        return this.withLock(() => {
            const current = this.load();
            if (!current) throw new Error('The library is not loaded yet.');
            if (current.revision !== expectedRevision) throw staleError('The library changed. Refresh and try again.');
            if (!current.redo) throw new Error('Nothing to redo.');
            const next = { ...current, revision: current.revision + 1, state: current.redo, undo: current.state, lastManualRevision: current.revision + 1 };
            delete next.redo;
            delete next.undoTags;
            delete next.lastDrop;
            this.write(next); return next;
        });
    }
}

module.exports = { OrganizationStore };
