const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { validateState } = require('./organization');
const { replaceFileSync } = require('./jsonfile');

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const withoutPaths = state => ({ ...state, assets: state.assets.map(({ path: ignored, ...asset }) => asset) });
const states = ['idle', 'running', 'paused', 'blocked', 'partial', 'completed'];
const outcomes = ['pending', 'changed', 'unchanged', 'unresolved', 'failed', 'held'];
const reasons = ['authorization', 'provider', 'budget', 'request-unknown', 'unavailable', 'inspection', 'conflict', 'invalid-response', 'store', 'review', 'paused', 'uncertain'];
const keyOK = key => typeof key === 'string' && key.length > 0 && key.length <= 1024 && !/[\x00-\x1f]/.test(key);
const hashOK = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const divisionsOK = value => Array.isArray(value) && value.length > 0 && value.length <= 6 && new Set(value).size === value.length
    && value.every(d => ['video', 'music', 'sfx', 'image', 'texture', 'gif'].includes(d));
const fresh = () => ({ version: 1, runId: '', state: 'idle', phase: 'idle', reason: null, baseline: [], work: [], requests: [], candidate: null, undoRevision: null, undoKeys: [] });

function validate(doc) {
    const fail = () => { throw new Error('Invalid organization jobs'); };
    if (!doc || doc.version !== 1 || !states.includes(doc.state) || typeof doc.runId !== 'string' || doc.runId.length > 80
        || !['idle', 'preparation', 'grouping', 'commit', 'complete'].includes(doc.phase) || doc.reason !== null && !reasons.includes(doc.reason)
        || !Array.isArray(doc.baseline) || !doc.baseline.every(keyOK) || new Set(doc.baseline).size !== doc.baseline.length
        || !Array.isArray(doc.work) || doc.work.length > 200000 || !Array.isArray(doc.requests) || doc.requests.length > 3000
        || !Array.isArray(doc.undoKeys) || !doc.undoKeys.every(keyOK)
        || doc.undoRevision !== null && (!Number.isSafeInteger(doc.undoRevision) || doc.undoRevision < 0)) fail();
    if (doc.divisions !== undefined && !divisionsOK(doc.divisions)) fail();
    if (doc.setup !== undefined && (!doc.setup || !keyOK(doc.setup.owner) || !Array.isArray(doc.setup.inventory) || doc.setup.inventory.length > 200000
        || new Set(doc.setup.inventory.map(i => i?.key)).size !== doc.setup.inventory.length
        || !doc.setup.inventory.every(i => i && keyOK(i.key) && hashOK(i.fingerprint) && Object.keys(i).every(k => ['key', 'fingerprint'].includes(k))))) fail();
    const keys = new Set();
    for (const w of doc.work) {
        if (!w || !keyOK(w.key) || keys.has(w.key) || !outcomes.includes(w.outcome) || !hashOK(w.fingerprint)
            || w.reason !== null && !reasons.includes(w.reason)) fail();
        keys.add(w.key);
    }
    const ids = new Set();
    for (const r of doc.requests) {
        if (!r || !hashOK(r.id) || ids.has(r.id) || !['sent', 'answered'].includes(r.state) || typeof r.settled !== 'boolean'
            || r.state === 'answered' && (typeof r.answer !== 'string' || Buffer.byteLength(r.answer) > 512000)
            || r.usage && ['input', 'output'].some(k => !Number.isSafeInteger(r.usage[k]) || r.usage[k] < 0)
            || r.facts && (!['complete', 'length', 'refusal', 'unknown'].includes(r.facts.finish))) fail();
        ids.add(r.id);
    }
    if (doc.candidate) {
        const c = doc.candidate;
        if (!Number.isSafeInteger(c.revision) || c.revision < 0 || !hashOK(c.input) || !hashOK(c.digest) || digest(c.state) !== c.digest
            || !Array.isArray(c.keys) || !c.keys.every(keyOK) || !Array.isArray(c.changed) || !c.changed.every(k => c.keys.includes(k))) fail();
        validateState(c.state);
    }
    return doc;
}

// Only this bounded journal owns pending organization work. Invalid files remain untouched.
class OrganizationJobs {
    constructor(file) {
        this.file = file;
        this.error = null;
        try { this.doc = validate(JSON.parse(fs.readFileSync(file, 'utf8'))); }
        catch (e) { this.doc = fresh(); if (e.code !== 'ENOENT') { this.error = e; this.doc.state = 'blocked'; this.doc.reason = 'store'; } }
    }
    save(next = this.doc) {
        if (this.error) throw this.error;
        validate(next);
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const temporary = `${this.file}.${randomUUID()}.tmp`;
        let handle;
        try {
            handle = fs.openSync(temporary, 'wx'); fs.writeFileSync(handle, JSON.stringify(next)); fs.fsyncSync(handle);
            fs.closeSync(handle); handle = null; replaceFileSync(temporary, this.file);
            this.doc = next;
        } catch (e) {
            if (handle != null) fs.closeSync(handle);
            try { fs.unlinkSync(temporary); } catch (cleanup) { if (cleanup.code !== 'ENOENT') throw cleanup; }
            throw e;
        }
    }
    snapshot(exceptions = false) {
        const d = this.doc, count = outcome => d.work.filter(w => w.outcome === outcome).length;
        const changed = count('changed'), unchanged = count('unchanged'), unresolved = count('unresolved'), failed = count('failed');
        return { runId: d.runId, state: d.state, phase: d.phase, ...(d.divisions ? { divisions: d.divisions } : {}), total: d.work.length, processed: changed + unchanged + unresolved + failed,
            changed, unchanged, unresolved, failed, pending: count('pending') + count('held'), reasons: d.reason ? [d.reason] : [],
            undoRevision: d.undoRevision, ...(exceptions ? { exceptions: d.work.filter(w => ['unresolved', 'failed'].includes(w.outcome)).map(w => ({ key: w.key, reason: w.reason })) } : {}) };
    }
}

module.exports = { OrganizationJobs, digest, keyOK, withoutPaths, divisionsOK };
