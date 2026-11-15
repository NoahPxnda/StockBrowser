const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { OrganizationStore } = require('./organizationstore');
const { digest, keyOK, divisionsOK } = require('./organizationjobs');

const JOBS = ['organise', 'details', 'tags'];
const DIVISIONS = ['video', 'music', 'sfx', 'image', 'texture', 'gif'];
const STATES = ['idle', 'running', 'paused', 'blocked', 'completed', 'completed-with-exceptions'];
const REASONS = ['authorization', 'budget', 'request-unknown', 'unavailable', 'conflict', 'store', 'provider', 'invalid-response', 'paused'];
const terminal = state => ['completed', 'completed-with-exceptions'].includes(state);
const hashOK = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const copy = value => JSON.parse(JSON.stringify(value));
const fresh = () => ({ version: 1, revision: 0, runId: '', state: 'idle', reason: null, jobs: [...JOBS], divisions: [...DIVISIONS],
    future: false, seen: [], authorization: null, epoch: null, inventory: [], stages: [], cursor: 0, queue: [] });

function acquireLock(file) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try { fs.writeFileSync(file, String(process.pid), { flag: 'wx' }); }
    catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const pid = Number(fs.readFileSync(file, 'utf8'));
        if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Library setup locked');
        try { process.kill(pid, 0); } catch (e) {
            if (e.code !== 'ESRCH') throw e;
            fs.unlinkSync(file);
            return acquireLock(file);
        }
        throw new Error('Library setup locked');
    }
    return () => fs.unlinkSync(file);
}

function choices(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.jobs) || !value.jobs.length
        || value.jobs.length > 3 || new Set(value.jobs).size !== value.jobs.length || value.jobs.some(id => !JOBS.includes(id))
        || !divisionsOK(value.divisions) || 'future' in value && typeof value.future !== 'boolean') throw new Error('Invalid Library setup choices');
    return { jobs: JOBS.filter(id => value.jobs.includes(id)), divisions: DIVISIONS.filter(id => value.divisions.includes(id)), future: value.future === true };
}
function inventoryOK(items, limit = 200000) {
    return Array.isArray(items) && items.length <= limit && new Set(items.map(i => i?.key)).size === items.length
        && items.every(i => i && Object.keys(i).every(k => ['key', 'fingerprint'].includes(k)) && keyOK(i.key) && hashOK(i.fingerprint));
}
function validate(doc) {
    const fail = () => { throw new Error('Invalid Library setup journal'); };
    doc = { future: false, seen: [], ...doc };
    const fields = Object.keys(fresh());
    if (!doc || Object.keys(doc).some(k => !fields.includes(k)) || doc.version !== 1 || !Number.isSafeInteger(doc.revision) || doc.revision < 0
        || typeof doc.runId !== 'string' || doc.runId.length > 80 || !STATES.includes(doc.state)
        || doc.reason !== null && !REASONS.includes(doc.reason) || !inventoryOK(doc.inventory) || !inventoryOK(doc.queue, 10000)
        || typeof doc.future !== 'boolean' || !inventoryOK(doc.seen)
        || !Number.isInteger(doc.cursor) || doc.cursor < 0 || !Array.isArray(doc.stages) || doc.cursor > doc.stages.length) fail();
    const selected = choices(doc);
    if (JSON.stringify(selected.jobs) !== JSON.stringify(doc.jobs) || JSON.stringify(selected.divisions) !== JSON.stringify(doc.divisions)) fail();
    if (doc.runId && (!hashOK(doc.authorization) || !hashOK(doc.epoch) || doc.epoch !== digest(doc.inventory) || doc.stages.length !== doc.jobs.length)
        || !doc.runId && (doc.stages.length || doc.inventory.length || doc.authorization !== null || doc.epoch !== null)) fail();
    for (const [i, s] of doc.stages.entries()) {
        if (!s || Object.keys(s).some(k => !['id', 'state', 'total', 'processed', 'exceptions', 'checkpoint'].includes(k))
            || s.id !== doc.jobs[i] || !['pending', ...STATES.filter(v => v !== 'idle')].includes(s.state)
            || ['total', 'processed', 'exceptions'].some(k => !Number.isSafeInteger(s[k]) || s[k] < 0 || s[k] > 200000)
            || s.processed > s.total || s.exceptions > s.processed || s.checkpoint !== null && (typeof s.checkpoint !== 'string' || s.checkpoint.length > 256)
            || i < doc.cursor && !terminal(s.state)) fail();
    }
    if (terminal(doc.state) && doc.cursor !== doc.stages.length) fail();
    return doc;
}

// Reuse atomic organization writes; PID locks also recover a host crash during a setup save.
class SetupJournal {
    constructor(file) {
        this.store = new OrganizationStore(file);
        this.error = null;
        try { this.doc = validate(JSON.parse(fs.readFileSync(file, 'utf8'))); }
        catch (error) { this.doc = fresh(); if (error.code !== 'ENOENT') this.error = error; }
    }
    save(next) {
        if (this.error) throw this.error;
        const release = acquireLock(`${this.store.file}.lock`);
        try {
            let disk = null;
            try { disk = validate(JSON.parse(fs.readFileSync(this.store.file, 'utf8'))); }
            catch (error) { if (error.code !== 'ENOENT') throw error; }
            if ((disk?.revision || 0) !== this.doc.revision) throw new Error('Library setup revision conflict');
            next = validate({ ...next, revision: this.doc.revision + 1 });
            this.store.write(next);
            this.doc = next;
        } finally { release(); }
    }
}

function createLibrarySetup({ file, settings, inventory, adapters = {}, statusTo = () => {}, disclosureVersion = 'library-setup-v1' }) {
    const journal = new SetupJournal(file);
    let task = null, controller = null, active = null, progress = null, fault = journal.error ? 'store' : null;
    const lease = `${file}.active`;
    let discovering = false, starting = false, preparing = false;
    const claim = id => { adapters.tags?.claim?.(id); try { adapters.organise?.claim?.(id); } catch (e) { adapters.tags?.release?.(id); throw e; } };
    const release = id => { adapters.tags?.release?.(id); adapters.organise?.release?.(id); };
    function status() {
        const d = journal.doc;
        const result = { revision: d.revision, runId: d.runId, state: fault ? 'blocked' : d.state, reason: fault || d.reason,
            future: d.future, jobs: [...d.jobs], divisions: [...d.divisions], job: d.stages[d.cursor]?.id || null, total: d.inventory.length,
            queued: d.queue.length, stages: d.stages.map(({ checkpoint, ...s }, i) => {
                const outcomes = adapters[s.id]?.outcomes?.(d.runId);
                return Object.freeze({ ...s, ...(i === d.cursor && progress ? progress : {}), ...(outcomes ? { outcomes } : {}) });
            }),
            ...(d.reason === 'request-unknown' ? { retryNotice: 'Request outcome unknown. Explicit Retry may incur extra cost.' } : {}) };
        Object.freeze(result.jobs); Object.freeze(result.divisions); Object.freeze(result.stages);
        return Object.freeze(result);
    }
    const publish = () => { try { statusTo(status()); } catch { /* a closed renderer cannot interrupt checkpoints */ } };
    function save(next) {
        try { journal.save(next); }
        catch (error) { fault = /conflict|locked/.test(error.message) ? 'conflict' : 'store'; publish(); throw error; }
        publish();
    }
    function info(value) {
        const selected = choices(value || settings.get('librarySetupChoices') || { jobs: JOBS, divisions: DIVISIONS });
        const provider = String(settings.get('aiProvider') || ''), engine = String(settings.get('aiEngine') || 'local');
        const endpoint = digest((settings.get('aiServers') || {})[provider] || '');
        const model = String((settings.get('aiModels') || {})[provider] || '');
        const inventoryScope = digest(['libraryDir', 'localFolders', 'scanExclude', 'folderTypes'].map(k => settings.get(k) ?? null));
        const disclosures = selected.jobs.map(id => ({ id, available: !!adapters[id], ...(adapters[id]?.info?.(selected) || {}) }));
        return { ...selected, provider, engine, model, disclosureVersion, disclosures,
            budgetK: settings.get('aiBudgetK') || 0, usage: copy(settings.get('aiSpend') || {}),
            authorization: digest([selected, inventoryScope, provider, endpoint, engine, model, disclosureVersion, disclosures]),
            retryNotice: 'Request outcome unknown. Explicit Retry may incur extra cost.' };
    }
    const binding = () => info({ jobs: journal.doc.jobs, divisions: journal.doc.divisions, future: journal.doc.future }).authorization;
    const block = reason => save({ ...journal.doc, state: 'blocked', reason });
    function checkRevision(value) {
        if (fault) throw new Error(`Library setup blocked: ${fault}`);
        if (value.expectedRevision !== undefined && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision !== journal.doc.revision)) throw new Error('Library setup revision conflict');
    }
    function acquire() {
        acquireLock(lease);
    }
    const context = () => {
        const cursor = journal.doc.cursor, runId = journal.doc.runId;
        const current = () => journal.doc.cursor === cursor && journal.doc.runId === runId;
        return { runId, epoch: journal.doc.epoch, divisions: [...journal.doc.divisions], inventory: copy(journal.doc.inventory),
        checkpoint: journal.doc.stages[journal.doc.cursor]?.checkpoint, signal: controller.signal,
        authorized: () => current() && !fault && journal.doc.state === 'running' && journal.doc.authorization === binding(),
        progressTo: counts => {
            if (!current()) return;
            if (!counts || Object.keys(counts).some(k => !['total', 'processed', 'exceptions'].includes(k))
                || ['total', 'processed', 'exceptions'].some(k => !Number.isSafeInteger(counts[k]) || counts[k] < 0 || counts[k] > 200000)
                || counts.processed > counts.total || counts.exceptions > counts.processed) throw new Error('Invalid setup progress');
            progress = { total: counts.total, processed: counts.processed, exceptions: counts.exceptions };
            publish();
        },
        checkpointTo: checkpoint => {
            if (!current()) throw new Error('Library setup checkpoint conflict');
            if (typeof checkpoint !== 'string' || checkpoint.length > 256) throw new Error('Invalid setup checkpoint');
            const next = copy(journal.doc); next.stages[next.cursor].checkpoint = checkpoint; save(next);
    } };
    };
    async function execute(retry) {
        controller = new AbortController();
        try {
            while (journal.doc.cursor < journal.doc.stages.length && journal.doc.state === 'running' && !fault) {
                if (journal.doc.authorization !== binding()) { block('authorization'); break; }
                const stage = journal.doc.stages[journal.doc.cursor], adapter = adapters[stage.id];
                if (terminal(stage.state)) {
                    const next = { ...journal.doc, cursor: journal.doc.cursor + 1 };
                    if (next.cursor === next.stages.length) next.state = next.stages.some(s => s.exceptions) ? 'completed-with-exceptions' : 'completed';
                    save(next); continue;
                }
                const applicable = journal.doc.inventory.length && (stage.id !== 'details' || journal.doc.divisions.some(d => ['music', 'video'].includes(d)));
                let result;
                active = adapter;
                if (!applicable) result = { state: 'completed', total: 0, processed: 0, exceptions: 0 };
                else if (!adapter) { block('unavailable'); break; }
                else {
                    const recovering = stage.state !== 'pending';
                    const next = copy(journal.doc); next.stages[next.cursor].state = 'running'; save(next);
                    const ctx = { ...context(), retry };
                    if (recovering) {
                        result = await adapter.recover?.(ctx);
                        if (!result) { block('request-unknown'); break; }
                    }
                    if (!result || result.state === 'pending') {
                        if (journal.doc.state !== 'running' || controller.signal.aborted) break;
                        result = await adapter.run(ctx);
                    }
                }
                retry = false;
                if (!result || !STATES.includes(result.state) || result.state === 'idle') throw new Error('Invalid setup adapter outcome');
                const next = copy(journal.doc), saved = next.stages[next.cursor];
                for (const k of ['state', 'total', 'processed', 'exceptions']) saved[k] = result[k];
                if (terminal(result.state)) next.cursor++;
                else if (next.state !== 'paused') { next.state = result.state === 'paused' ? 'paused' : 'blocked'; next.reason = result.reason || 'unavailable'; }
                // A pause still acknowledges a settled stage; no successor is dispatched.
                if (next.state === 'running' && next.cursor === next.stages.length) next.state = next.stages.some(s => s.exceptions) ? 'completed-with-exceptions' : 'completed';
                save(next);
                progress = null;
                if (!terminal(result.state)) break;
            }
        } catch (error) { if (!fault) { try { block(/conflict|revision/.test(error.message) ? 'conflict' : 'invalid-response'); } catch { /* save set the storage fault */ } } }
        finally {
            active = null; controller = null; progress = null;
            try {
                fs.unlinkSync(lease);
                if (terminal(journal.doc.state)) release(journal.doc.runId);
            } catch { fault = 'store'; }
            publish();
        }
        return status();
    }
    function dispatch(retry = false) {
        task = Promise.resolve().then(() => execute(retry)).finally(async () => {
            task = null;
            try { if (terminal(journal.doc.state)) await drainFuture(); }
            catch (error) { fault = /conflict|locked|already running/.test(error.message) ? 'conflict' : 'store'; publish(); }
        });
    }
    async function start(value) {
        checkRevision(value);
        const selected = choices(value), disclosure = info(selected);
        if (value.authorization !== disclosure.authorization) throw new Error('Library setup authorization changed; review setup info');
        if (journal.doc.runId && !terminal(journal.doc.state)) {
            if (JSON.stringify(selected) === JSON.stringify({ jobs: journal.doc.jobs, divisions: journal.doc.divisions, future: journal.doc.future }) && journal.doc.authorization === value.authorization) return status();
            throw new Error('Library setup already exists; pause and resume the saved run');
        }
        if (starting) throw new Error('Library setup locked');
        starting = true;
        try { acquire(); } catch (e) { starting = false; throw e; }
        const runId = randomUUID();
        try {
            claim(runId);
            const items = await inventory(selected.divisions);
            if (!inventoryOK(items)) throw new Error('Invalid Library setup inventory');
            if (!items.length || selected.jobs.every(id => id === 'details' && !selected.divisions.some(d => ['music', 'video'].includes(d)))) throw new Error('No applicable Library setup jobs');
            if (info(selected).authorization !== disclosure.authorization) throw new Error('Library setup authorization changed');
            const keys = new Set(items.map(i => i.key));
            const next = { ...fresh(), ...selected, runId, state: 'running', authorization: disclosure.authorization,
                inventory: copy(items), epoch: digest(items), queue: copy(journal.doc.queue.filter(i => !keys.has(i.key))), seen: copy(items),
                stages: selected.jobs.map(id => ({ id, state: 'pending', checkpoint: null, total: 0, processed: 0, exceptions: 0 })) };
            settings.update({ librarySetupChoices: selected }); save(next);
        } catch (error) { release(runId); fs.unlinkSync(lease); throw error; }
        finally { starting = false; }
        dispatch(); return status();
    }
    function pause(value = {}) {
        if (!journal.doc.runId || terminal(journal.doc.state) && !journal.doc.future) return status();
        checkRevision(value);
        if (!task && fs.existsSync(lease)) throw new Error('Library setup locked');
        save({ ...journal.doc, state: 'paused', reason: 'paused' });
        controller?.abort(); active?.pause?.();
        return status();
    }
    async function resume(value = {}) {
        checkRevision(value);
        if (task || !journal.doc.runId || terminal(journal.doc.state)) return status();
        if (journal.doc.authorization !== binding() && value.authorization !== binding()) { block('authorization'); return status(); }
        if (journal.doc.reason === 'request-unknown' && value.retry !== true) return status();
        acquire();
        try {
            claim(journal.doc.runId);
            save({ ...journal.doc, state: journal.doc.cursor === journal.doc.stages.length
                ? journal.doc.stages.some(s => s.exceptions) ? 'completed-with-exceptions' : 'completed' : 'running', reason: null, authorization: binding() });
        } catch (error) { fs.unlinkSync(lease); throw error; }
        dispatch(value.retry === true); return status();
    }
    function enqueue(items) {
        if (!inventoryOK(items, 10000)) throw new Error('Invalid Library setup queue');
        if (fault) return status();
        const queue = new Map(journal.doc.queue.map(i => [i.key, i]));
        const known = new Set([...journal.doc.inventory, ...journal.doc.seen].map(i => i.key));
        for (const item of items) if (!known.has(item.key)) queue.set(item.key, item);
        if (queue.size > 10000) throw new Error('Library setup queue full');
        if (JSON.stringify([...queue.values()]) !== JSON.stringify(journal.doc.queue)) save({ ...journal.doc, queue: [...queue.values()] }); return status();
    }
    async function drainFuture() {
        const d = journal.doc;
        if (task || starting || fault || adapters.tags?.busy?.() || !terminal(d.state) || !d.future || !d.queue.length) return;
        if (!settings.get('librarySetupChoices') || d.authorization !== binding() || JSON.stringify(choices(settings.get('librarySetupChoices'))) !== JSON.stringify(choices(d))) return;
        acquire();
        const runId = randomUUID();
        try {
            claim(runId);
            const items = d.queue;
            save({ ...fresh(), revision: d.revision, ...choices(d), runId, state: 'running', authorization: d.authorization,
                inventory: items, epoch: digest(items), seen: [...d.seen, ...items],
                stages: d.jobs.map(id => ({ id, state: 'pending', checkpoint: null, total: 0, processed: 0, exceptions: 0 })) });
        } catch (e) { release(runId); fs.unlinkSync(lease); throw e; }
        dispatch();
    }
    async function discover() {
        if (discovering || starting || preparing || fault || !journal.doc.runId || !settings.get('librarySetupChoices')) return status();
        discovering = true;
        try {
            const selected = choices(settings.get('librarySetupChoices'));
            const items = await inventory(selected.divisions);
            const known = new Set([...journal.doc.seen, ...journal.doc.inventory].map(row => row.key));
            // Keep epochs bounded; later scans pick up the remainder after this queue drains.
            enqueue(items.filter(i => !known.has(i.key)).slice(0, 10000));
            await drainFuture();
        } finally { discovering = false; }
        return status();
    }
    function settingsChanged() {
        if (journal.doc.runId && !terminal(journal.doc.state) && journal.doc.authorization !== binding()) {
            pause(); block('authorization');
        }
    }
    function revoke() {
        adapters.tags?.cancelAdvanced?.();
        if (!journal.doc.runId) return;
        pause();
        save({ ...journal.doc, authorization: digest(randomUUID()), state: 'paused', reason: 'authorization' });
    }
    async function prepareInfo(value) {
        preparing = true;
        try {
            const result = info(value), items = await inventory(result.divisions);
            const counts = {};
            for (const id of result.jobs) counts[id] = await adapters[id]?.prepare?.({ ...result, inventory: items }) || { total: items.length, usd: null };
            return { ...result, total: items.length, estimates: counts,
                costNotice: 'Grouping and catalog costs are unknown. Tag estimates use the selected model; hybrid is an upper bound. Model downloads may use bandwidth.' };
        } finally { preparing = false; }
    }
    if (journal.doc.runId && !terminal(journal.doc.state) && !fault) {
        try { claim(journal.doc.runId); } catch { fault = 'conflict'; }
        if (journal.doc.state === 'running') journal.doc = { ...journal.doc, state: 'paused', reason: 'paused' };
    }
    return { start, status, pause, resume, info, prepareInfo, enqueue, discover, revoke, settingsChanged, ownsAutomation: () => !!settings.get('librarySetupChoices') || !!journal.doc.runId && !terminal(journal.doc.state), whenIdle: async () => { while (task) await task; return status(); } };
}

function createGroupingAdapter(run, info) {
    const outcome = status => {
        const exceptions = (status.unresolved || 0) + (status.failed || 0) + (status.pending || 0);
        const complete = status.state === 'completed' || status.state === 'partial' && !status.reasons?.some(r => r !== 'unavailable');
        return { state: complete ? exceptions ? 'completed-with-exceptions' : 'completed' : status.state === 'paused' ? 'paused' : 'blocked',
            reason: status.retryNotice ? 'request-unknown' : status.reasons?.[0] || 'unavailable',
            total: status.total || 0, processed: complete ? status.total || 0 : status.processed || 0, exceptions: complete ? exceptions : (status.unresolved || 0) + (status.failed || 0) };
    };
    const runStage = async ctx => {
        ctx.checkpointTo(ctx.runId);
        run.start({ divisions: ctx.divisions, retry: ctx.retry, setup: { owner: ctx.runId, inventory: ctx.inventory, authorized: ctx.authorized,
            progressTo: s => ctx.progressTo({ total: s.total || 0, processed: s.processed || 0, exceptions: (s.unresolved || 0) + (s.failed || 0) }) } });
        return outcome(await run.whenIdle());
    };
    return { info, claim: run.setupClaim, release: run.setupRelease, pause: run.pause, run: runStage,
        recover: ctx => {
            const saved = run.setupStatus(ctx.runId);
            if (saved && (saved.state === 'completed' || saved.state === 'partial' && !saved.reasons?.some(r => r !== 'unavailable'))) return outcome(saved);
            if (saved?.retryNotice && !ctx.retry) return outcome({ ...saved, state: 'blocked' });
            return runStage(ctx);
        } };
}

module.exports = { createLibrarySetup, createGroupingAdapter, choices };
