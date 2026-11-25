const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { replaceFileSync } = require('./jsonfile');
const { validateState, enforceOrigin, clone } = require('./organization');
const { migrateLegacy } = require('./organizationmigration');
const { showKey } = require('./foldergroups');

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
    for (const s of fresh.sections) {
        const groupId = ids.get(s.groupId);
        if (!groups.has(groupId)) continue;
        const existing = state.sections.find(x => x.groupId === groupId && x.label.value === s.label.value);
        if (existing) sections.set(s.id, existing.id);
        else if (newIds.has(groupId)) {
            state.sections.push({ ...clone(s), groupId });
            sections.set(s.id, s.id);
        }
    }
    for (const g of fresh.groups) {
        const added = groups.get(ids.get(g.id));
        if (added && newIds.has(added.id) && added.parent?.value && sections.has(g.section?.value)) added.section = { ...g.section, value: sections.get(g.section.value) };
    }
    // An explicit audio type supersedes an earlier automatic classification.
    const freshBy = new Map(fresh.assets.map(a => [a.key, a]));
    const placedBy = new Map(state.placements.map(x => [x.assetKey, x]));
    for (const a of state.assets) {
        if (a.kind !== 'audio') continue;
        const division = freshBy.get(a.key)?.division;
        if (division === a.division || !(division === 'music' || division === 'sfx' && soundKeys?.has(a.key))) continue;
        const p = placedBy.get(a.key);
        const g = p?.groupId.value && groups.get(p.groupId.value);
        if (g && g.division !== division && (p.groupId.origin === 'manual' || (division === 'sfx' && p.groupId.origin === 'legacy'))) continue;
        a.division = division;
        if (g && g.division !== division) {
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
    validateState(doc.state);
    if (doc.undo !== null) validateState(doc.undo);
    if (doc.redo) validateState(doc.redo);
    if (!doc.migration || doc.migration.version !== 1 || !doc.migration.original || !doc.migration.groupIds) throw new Error('Invalid organization migration');
    return clone(doc);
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
            return JSON.parse(this.write(next)); // the text just written: no second stringify
        });
    }

    commitTags(expectedRevision, keys, edit) {
        if (!this.tags) throw new Error('Tags are unavailable.');
        return this.withLock(() => {
            const current = this.load();
            if (!current || current.revision !== expectedRevision) throw new Error('Stale organization revision');
            if (!keys.length || keys.length > 500 || keys.some(key => !current.state.assets.some(a => a.key === key))) throw new Error('Invalid tag selection');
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

    reconcile(input) {
        return this.withLock(() => {
            const current = this.load();
            const fresh = migrateLegacy(input);
            if (!current) {
                fresh.migration.evidenceVersion = 2;
                const initial = validateDocument({ schemaVersion: 1, revision: 0, ...fresh, undo: null });
                return JSON.parse(this.write(initial)); // the text just written: no second stringify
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
            return JSON.parse(this.write(next)); // the text just written: no second stringify
        });
    }

    commit(expectedRevision, candidateState, origin, reviewUngrouped = new Set()) {
        return this.withLock(() => {
            const current = this.load();
            if (!current) throw new Error('Organization store is uninitialized');
            if (current.revision !== expectedRevision) throw new Error('Stale organization revision');
            const state = validateState(candidateState);
            enforceOrigin(current.state, state, origin, reviewUngrouped);
            const next = { ...current, revision: current.revision + 1, state, undo: current.state };
            if (origin === 'manual') next.lastManualRevision = next.revision; // Undo organize refuses once a hand edit follows the run
            delete next.undoTags;
            delete next.redo;
            return JSON.parse(this.write(next)); // the text just written: no second stringify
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

    // Start the next scan with a fresh organization and no previous folder-to-group mappings.
    restart(expectedRevision) {
        return this.withLock(() => {
            const current = this.load();
            if (!current) throw new Error('Organization store is uninitialized');
            if (current.revision !== expectedRevision) throw new Error('Stale organization revision');
            const fresh = migrateLegacy({ inventory: [], groups: [] });
            const next = { ...current, ...fresh, revision: current.revision + 1, lastRebuildRevision: current.revision + 1, undo: null };
            delete next.undoTags;
            delete next.redo;
            return JSON.parse(this.write(next)); // the text just written: no second stringify
        });
    }

    // Puts back a saved state wholesale (Undo organize). Not a hand edit; the single-step Undo can still reverse it.
    restore(expectedRevision, snapshot, notBefore, rebuild) {
        return this.withLock(() => {
            const current = this.load();
            if (!current) throw new Error('Organization store is uninitialized');
            if (current.revision !== expectedRevision) throw new Error('Stale organization revision');
            if ((current.lastManualRevision || 0) > notBefore) throw new Error('You changed groups after organizing. Use Undo in edit mode for single steps.');
            const next = { ...current, revision: current.revision + 1, state: validateState(snapshot), undo: current.state,
                ...(rebuild && { migration: rebuild.migration, lastRebuildRevision: rebuild.lastRebuildRevision }) };
            delete next.undoTags;
            delete next.redo;
            return JSON.parse(this.write(next)); // the text just written: no second stringify
        });
    }

    undo(expectedRevision) {
        return this.withLock(() => {
            const current = this.load();
            if (!current) throw new Error('Organization store is uninitialized');
            if (current.revision !== expectedRevision) throw new Error('Stale organization revision');
            if (!current.undo) throw new Error('No organization undo available');
            const next = { ...current, revision: current.revision + 1, state: current.undo, undo: null, lastManualRevision: current.revision + 1 };
            delete next.undoTags;
            delete next.redo;
            if (!current.undoTags) next.redo = current.state; // a tag undo lives in another file, so it cannot be redone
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
            return JSON.parse(this.write(next)); // the text just written: no second stringify
        });
    }

    // One step, mirroring Undo: puts back the state the last Undo removed.
    redo(expectedRevision) {
        return this.withLock(() => {
            const current = this.load();
            if (!current) throw new Error('Organization store is uninitialized');
            if (current.revision !== expectedRevision) throw new Error('Stale organization revision');
            if (!current.redo) throw new Error('No organization redo available');
            const next = { ...current, revision: current.revision + 1, state: current.redo, undo: current.state, lastManualRevision: current.revision + 1 };
            delete next.redo;
            delete next.undoTags;
            return JSON.parse(this.write(next)); // the text just written: no second stringify
        });
    }
}

module.exports = { OrganizationStore };
