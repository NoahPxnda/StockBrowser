const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { validateState, enforceOrigin, clone } = require('./organization');
const { migrateLegacy } = require('./organizationmigration');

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
    }

    load() {
        let raw;
        try { raw = fs.readFileSync(this.file, 'utf8'); }
        catch (error) { if (error.code === 'ENOENT') return null; throw error; }
        return validateDocument(JSON.parse(raw));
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

    commit(expectedRevision, candidateState, origin) {
        return this.withLock(() => {
            const current = this.load();
            if (!current) throw new Error('Organization store is uninitialized');
            if (current.revision !== expectedRevision) throw new Error('Stale organization revision');
            const state = validateState(candidateState);
            enforceOrigin(current.state, state, origin);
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
