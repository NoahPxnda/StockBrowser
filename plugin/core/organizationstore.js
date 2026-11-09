const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { validateState, enforceOrigin, clone } = require('./organization');
const { migrateLegacy } = require('./organizationmigration');
const { showKey } = require('./foldergroups');

// Scans only add discoveries. Accepted decisions, including removed mapped groups, remain authoritative.
function reconcileState(previous, fresh, ids, newIds) {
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
    const pending = new Set(fresh.pending.map(p => `${p.map}\0${p.key}`));
    const addedGroups = fresh.groups.filter(g => newIds.has(ids.get(g.id)));
    state.pending = state.pending.filter(p => {
        if (pending.has(`${p.map}\0${p.key}`)) return true;
        if (addedAssets.some(a => a.path?.toLowerCase() === p.key.toLowerCase())) return false;
        return !addedGroups.some(g => (p.map === 'groupMeta' && showKey(g.label.value) === p.key)
            || Object.prototype.hasOwnProperty.call(g.metadata?.value?.[p.map] || {}, p.key));
    });
    return validateState(state);
}

function validateDocument(doc) {
    if (!doc || doc.schemaVersion !== 1 || !Number.isSafeInteger(doc.revision) || doc.revision < 0) throw new Error('Unsupported organization document');
    validateState(doc.state);
    if (doc.undo !== null) validateState(doc.undo);
    if (!doc.migration || doc.migration.version !== 1 || !doc.migration.original || !doc.migration.groupIds) throw new Error('Invalid organization migration');
    return clone(doc);
}

class OrganizationStore {
    constructor(file) {
        this.file = file;
        this.cache = null; // { mtimeMs, size, doc }: the parsed document while the file is unchanged
    }

    load() {
        let stat = null;
        try { stat = fs.statSync(this.file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
        if (!stat) { this.cache = null; return null; }
        if (this.cache && this.cache.mtimeMs === stat.mtimeMs && this.cache.size === stat.size) return this.cache.doc;
        let raw;
        try { raw = fs.readFileSync(this.file, 'utf8'); }
        catch (error) { if (error.code === 'ENOENT') { this.cache = null; return null; } throw error; }
        const doc = validateDocument(JSON.parse(raw));
        this.cache = { mtimeMs: stat.mtimeMs, size: stat.size, doc };
        return doc;
    }

    withLock(action) {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const lock = `${this.file}.lock`;
        let handle;
        try { handle = fs.openSync(lock, 'wx'); }
        catch (error) { if (error.code === 'EEXIST') throw new Error('Organization store is locked'); throw error; }
        try { return action(); }
        finally { fs.closeSync(handle); fs.unlinkSync(lock); }
    }

    write(document) {
        const temporary = `${this.file}.${crypto.randomUUID()}.tmp`;
        let handle;
        try {
            handle = fs.openSync(temporary, 'wx');
            fs.writeFileSync(handle, JSON.stringify(document, null, 2));
            fs.fsyncSync(handle);
            fs.closeSync(handle);
            handle = null;
            fs.renameSync(temporary, this.file);
            this.cache = null;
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
            this.write(doc);
            return clone(doc);
        });
    }

    reconcile(input) {
        return this.withLock(() => {
            const current = this.load();
            const fresh = migrateLegacy(input);
            if (!current) {
                const initial = validateDocument({ schemaVersion: 1, revision: 0, ...fresh, undo: null });
                this.write(initial);
                return clone(initial);
            }
            const migration = clone(current.migration);
            const ids = new Map();
            const newIds = new Set();
            for (const g of fresh.state.groups) {
                const keys = Object.keys(fresh.migration.groupIds).filter(k => fresh.migration.groupIds[k] === g.id);
                const matches = [...new Set(keys.map(k => migration.groupIds[k]).filter(Boolean))];
                if (!keys.length || matches.length > 1 || keys.some(k => migration.ambiguousGroupIds?.includes(k))) continue;
                const id = matches[0] || g.id;
                if (!matches.length) newIds.add(id);
                ids.set(g.id, id);
                for (const key of keys) migration.groupIds[key] = id;
            }
            const state = reconcileState(current.state, fresh.state, ids, newIds);
            const undo = current.undo && reconcileState(current.undo, fresh.state, ids, newIds);
            const next = validateDocument({ ...current, state, undo, migration });
            if (JSON.stringify(next) === JSON.stringify(current)) return current;
            next.revision++;
            this.write(next);
            return clone(next);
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
            this.write(next);
            return clone(next);
        });
    }

    undo(expectedRevision) {
        return this.withLock(() => {
            const current = this.load();
            if (!current) throw new Error('Organization store is uninitialized');
            if (current.revision !== expectedRevision) throw new Error('Stale organization revision');
            if (!current.undo) throw new Error('No organization undo available');
            const next = { ...current, revision: current.revision + 1, state: current.undo, undo: null };
            this.write(next);
            return clone(next);
        });
    }
}

module.exports = { OrganizationStore };
