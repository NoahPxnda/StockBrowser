const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { OrganizationStore } = require('./organizationstore');
const { digest, keyOK, divisionsOK } = require('./organizationjobs');
const { poolOptions } = require('./settings');

const JOBS = ['organise', 'details', 'tags'];
const DIVISIONS = ['video', 'music', 'sfx', 'image', 'texture', 'gif'];
const ORDER = ['video', 'image', 'music', 'sfx', 'texture', 'gif'];
const STATES = ['idle', 'running', 'paused', 'blocked', 'completed', 'completed-with-exceptions', 'review', 'cancelling', 'cancelled'];
const REASONS = ['authorization', 'budget', 'request-unknown', 'unavailable', 'conflict', 'store', 'provider', 'invalid-response', 'paused', 'review', 'cancelled'];
const terminal = state => ['completed', 'completed-with-exceptions'].includes(state);
const finished = state => terminal(state) || state === 'cancelled';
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

function staleLease(file) {
    // A lease with no running task is left over from a crash or restart: ours, or a dead process.
    let pid; try { pid = Number(fs.readFileSync(file, 'utf8')); } catch { return true; }
    if (!Number.isSafeInteger(pid) || pid <= 0) return true;
    try { process.kill(pid, 0); return false; } catch (e) { return e.code === 'ESRCH'; }
}

function registeredRoots(settings) {
    const folders = settings.get('localFolders') || [];
    return [settings.get('libraryDir') && { id: 'library', path: path.resolve(settings.get('libraryDir')) },
        ...folders.filter(p => typeof p === 'string' && p).map(p => ({ id: `root-${digest(path.resolve(p).toLowerCase())}`, path: path.resolve(p) }))].filter(Boolean);
}

function choices(value) {
    if (value?.pools !== undefined) {
        if (!value.pools || typeof value.pools !== 'object' || Array.isArray(value.pools)
            || Object.keys(value.pools).some(d => !ORDER.includes(d)) || !Object.keys(value.pools).length
            || value.mode !== undefined && !['automatic', 'guided'].includes(value.mode)) throw new Error('Invalid Library setup choices');
        const pools = {};
        for (const division of ORDER.filter(d => d in value.pools)) {
            const p = value.pools[division];
            if (!p || typeof p !== 'object' || Object.keys(p).some(k => !['roots', 'jobs', 'future', 'organisation', 'tagging'].includes(k))
                || !Array.isArray(p.roots) || !p.roots.length || p.roots.length > 1000 || new Set(p.roots).size !== p.roots.length
                || p.roots.some(id => !keyOK(id) || /[\\/:]/.test(id))
                || !Array.isArray(p.jobs) || !p.jobs.length || p.jobs.some(j => !JOBS.includes(j)) || new Set(p.jobs).size !== p.jobs.length
                || p.jobs.includes('details') && !['music', 'video'].includes(division)
                || p.future !== undefined && typeof p.future !== 'boolean') throw new Error('Invalid Library setup choices');
            const organisation = p.organisation === undefined ? {} : p.organisation, tagging = p.tagging === undefined ? {} : p.tagging;
            if (!organisation || typeof organisation !== 'object' || Array.isArray(organisation)
                || Object.keys(organisation).some(k => !['depth', 'notes', 'rules', 'useFixes', 'onlineAlbums'].includes(k))
                || 'depth' in organisation && !['light', 'balanced', 'detailed'].includes(organisation.depth)
                || ['notes', 'rules'].some(k => k in organisation && (typeof organisation[k] !== 'string' || organisation[k].length > 8000))
                || ['useFixes', 'onlineAlbums'].some(k => k in organisation && typeof organisation[k] !== 'boolean')
                || !tagging || typeof tagging !== 'object' || Array.isArray(tagging)
                || Object.keys(tagging).some(k => !['detail', 'minFiles', 'extraTags', 'folders'].includes(k))
                || 'detail' in tagging && !['few', 'normal', 'lots'].includes(tagging.detail)
                || 'minFiles' in tagging && !['2', '3', '5', '10'].includes(String(tagging.minFiles))
                || 'extraTags' in tagging && (typeof tagging.extraTags !== 'string' || tagging.extraTags.length > 8000)
                || 'folders' in tagging && typeof tagging.folders !== 'boolean') throw new Error('Invalid Library setup choices');
            pools[division] = { roots: [...p.roots].sort(), jobs: JOBS.filter(j => p.jobs.includes(j)), future: p.future === true,
                organisation: { ...organisation }, tagging: { ...tagging, ...('minFiles' in tagging ? { minFiles: String(tagging.minFiles) } : {}) } };
        }
        return { jobs: JOBS.filter(j => Object.values(pools).some(p => p.jobs.includes(j))), divisions: ORDER.filter(d => d in pools),
            future: Object.values(pools).some(p => p.future), mode: value.mode || 'automatic', pools };
    }
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.jobs) || !value.jobs.length
        || value.jobs.length > 3 || new Set(value.jobs).size !== value.jobs.length || value.jobs.some(id => !JOBS.includes(id))
        || !divisionsOK(value.divisions) || 'future' in value && typeof value.future !== 'boolean') throw new Error('Invalid Library setup choices');
    return { jobs: JOBS.filter(id => value.jobs.includes(id)), divisions: DIVISIONS.filter(id => value.divisions.includes(id)), future: value.future === true };
}
// Only Advanced (guided) setups run the old whole-library AI grouping; a simple Organize never does.
function withoutOldGrouping(selected) {
    if (selected.mode !== 'automatic') return selected;
    const pools = {};
    for (const [d, p] of Object.entries(selected.pools)) { const jobs = p.jobs.filter(j => j !== 'organise'); if (jobs.length) pools[d] = { ...p, jobs }; }
    return Object.keys(pools).length ? choices({ mode: 'automatic', pools }) : null;
}
function inventoryOK(items, limit = 200000) {
    return Array.isArray(items) && items.length <= limit && new Set(items.map(i => i?.key)).size === items.length
        && items.every(i => i && Object.keys(i).every(k => ['key', 'fingerprint', 'filename'].includes(k)) && keyOK(i.key) && hashOK(i.fingerprint) && (i.filename === undefined || typeof i.filename === 'string' && i.filename.length <= 256 && !/[\\/\x00-\x1f]/.test(i.filename)));
}
function validate(doc) {
    const fail = () => { throw new Error('Invalid Library setup journal'); };
    doc = { future: false, seen: [], ...doc };
    const fields = [...Object.keys(fresh()), ...(doc.version === 2 ? ['selection', 'poolInventory'] : [])];
    if (!doc || Object.keys(doc).some(k => !fields.includes(k)) || ![1, 2].includes(doc.version) || !Number.isSafeInteger(doc.revision) || doc.revision < 0
        || typeof doc.runId !== 'string' || doc.runId.length > 80 || !STATES.includes(doc.state) || doc.version === 1 && doc.state === 'review'
        || doc.reason !== null && !REASONS.includes(doc.reason) || !inventoryOK(doc.inventory) || !inventoryOK(doc.queue, 10000)
        || typeof doc.future !== 'boolean' || !inventoryOK(doc.seen)
        || !Number.isInteger(doc.cursor) || doc.cursor < 0 || !Array.isArray(doc.stages) || doc.cursor > doc.stages.length) fail();
    const selected = choices(doc.selection || doc);
    const schedule = doc.version === 2 ? ORDER.filter(d => selected.divisions.includes(d)).flatMap(division =>
        (selected.pools?.[division]?.jobs || selected.jobs).filter(id => id !== 'details' || ['video', 'music'].includes(division)).map(id => ({ id, division }))) : doc.jobs.map(id => ({ id }));
    if (doc.version === 2 && (!doc.selection || !doc.poolInventory || Object.keys(doc.poolInventory).some(d => !selected.divisions.includes(d))
        || selected.divisions.some(d => !inventoryOK(doc.poolInventory[d]))
        || JSON.stringify([...new Map(Object.values(doc.poolInventory).flat().map(i => [i.key, i])).values()]) !== JSON.stringify(doc.inventory))) fail();
    if (doc.future !== selected.future || doc.version === 2 && JSON.stringify(selected) !== JSON.stringify(doc.selection)) fail();
    if (JSON.stringify(selected.jobs) !== JSON.stringify(doc.jobs) || JSON.stringify(selected.divisions) !== JSON.stringify(doc.divisions)) fail();
    if (doc.runId && (!hashOK(doc.authorization) || !hashOK(doc.epoch) || doc.epoch !== digest(doc.inventory) || doc.stages.length !== schedule.length)
        || !doc.runId && (doc.stages.length || doc.inventory.length || doc.authorization !== null || doc.epoch !== null)) fail();
    for (const [i, s] of doc.stages.entries()) {
        if (!s || Object.keys(s).some(k => !['id', 'state', 'total', 'processed', 'exceptions', 'checkpoint', ...(doc.version === 2 ? ['division', 'executionId'] : [])].includes(k))
            || s.id !== schedule[i]?.id || doc.version === 2 && (s.division !== schedule[i]?.division || s.executionId !== digest([doc.runId, s.division, s.id])) || !['pending', 'running', 'paused', 'blocked', 'completed', 'completed-with-exceptions'].includes(s.state)
            || ['total', 'processed', 'exceptions'].some(k => !Number.isSafeInteger(s[k]) || s[k] < 0 || s[k] > 200000)
            || s.processed > s.total || s.exceptions > s.processed || s.checkpoint !== null && (typeof s.checkpoint !== 'string' || s.checkpoint.length > 256)
            || i < doc.cursor && !terminal(s.state)) fail();
    }
    if (doc.state === 'review' && (doc.version !== 2 || selected.mode !== 'guided' || !doc.cursor || doc.cursor >= doc.stages.length || doc.stages[doc.cursor - 1].division === doc.stages[doc.cursor].division)) fail();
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
            // Legacy recovery keeps v1 bytes and ordering; replacement starts a new v2 run.
            if (disk?.version === 1 && next.version === 2) {
                const backup = `${this.store.file}.v1-${digest(disk.runId)}.bak`;
                const raw = fs.readFileSync(this.store.file);
                try { fs.writeFileSync(backup, raw, { flag: 'wx' }); }
                catch (e) { if (e.code !== 'EEXIST' || !fs.readFileSync(backup).equals(raw)) throw e; }
            }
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
    const release = (id, cancelled = false) => { adapters.tags?.release?.(id); adapters.organise?.release?.(id, { cancelled }); };
    function status() {
        const d = journal.doc;
        const result = { revision: d.revision, runId: d.runId, state: fault ? 'blocked' : d.state, reason: fault || d.reason,
            future: d.future, jobs: [...d.jobs], divisions: [...d.divisions], job: d.stages[d.cursor]?.id || null, total: d.inventory.length,
            queued: d.queue.length, stages: d.stages.map(({ checkpoint, ...s }, i) => {
                const outcomes = adapters[s.id]?.outcomes?.(s.executionId || d.runId);
                return Object.freeze({ ...s, ...(i === d.cursor && progress ? progress : {}), ...(outcomes ? { outcomes } : {}) });
            }),
            ...(d.reason === 'request-unknown' || d.state === 'cancelled' && d.stages[d.cursor]?.checkpoint === 'tags:request' ? { retryNotice: 'Request outcome unknown. Explicit Retry may incur extra cost.' } : {}),
            ...(d.reason === 'invalid-response' ? { retryNotice: 'AI response could not be used. Explicit Retry may incur extra cost.' } : {}) };
        const stage = d.stages[d.cursor], scoped = d.poolInventory?.[stage?.division] || d.inventory;
        const counts = d.stages.reduce((sum, s, i) => ({ total: sum.total + (i === d.cursor && progress ? progress.total : s.total),
            processed: sum.processed + (i === d.cursor && progress ? progress.processed : s.processed) }), { total: 0, processed: 0 });
        // Unstarted segments remain in the denominator; only committed adapter counts advance it.
        const totalWork = d.stages.reduce((sum, s, i) => sum + (i === d.cursor && progress ? progress.total : s.state === 'pending' || s.state === 'running' && !s.total ? (d.poolInventory?.[s.division] || d.inventory).length : s.total), 0);
        Object.assign(result, { scheduleVersion: d.version, legacy: d.version === 1 && !!d.runId, choices: copy(d.selection || choices(d)), mode: d.selection?.mode || 'automatic',
            division: stage?.division || null, reviewDivision: d.state === 'review' ? d.stages[d.cursor - 1]?.division : null,
            phase: progress?.phase || stage?.id || d.state, filename: progress?.filename || '',
            processed: counts.processed, totalWork, percent: terminal(d.state) ? 100 : totalWork ? Math.min(100, Math.floor(counts.processed * 100 / totalWork)) : 0,
            reviewAvailable: d.stages.some(s => s.processed > 0 || terminal(s.state)), eligible: scoped.length });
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
        return { ...selected, roots: registeredRoots(settings).map(r => ({ id: r.id, name: path.basename(r.path) })), provider, engine, model, disclosureVersion, disclosures,
            budgetK: settings.get('aiBudgetK') || 0, usage: copy(settings.get('aiSpend') || {}),
            authorization: digest([selected, inventoryScope, provider, endpoint, engine, model, disclosureVersion, disclosures]),
            retryNotice: 'Request outcome unknown. Explicit Retry may incur extra cost.' };
    }
    const selection = () => choices(journal.doc.selection || journal.doc);
    const binding = () => info(selection()).authorization;
    const block = reason => save({ ...journal.doc, state: 'blocked', reason });
    function checkRevision(value) {
        if (value.runId !== undefined && value.runId !== journal.doc.runId) throw new Error('Library setup run identity conflict');
        if (fault) throw new Error(`Library setup blocked: ${fault}`);
        if (value.expectedRevision !== undefined && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision !== journal.doc.revision)) throw new Error('Library setup revision conflict');
    }
    function acquire() {
        acquireLock(lease);
    }
    const stageInventory = (d, stage) => (d.poolInventory?.[stage?.division] || d.inventory).filter(i => stage?.id !== 'tags' || d.selection?.pools?.[stage.division]?.tagging?.folders !== false || !i.key.startsWith('folders:'));
    const context = () => {
        const cursor = journal.doc.cursor, parentId = journal.doc.runId, stage = journal.doc.stages[cursor], runId = stage?.executionId || parentId;
        const current = () => journal.doc.cursor === cursor && journal.doc.runId === parentId;
        return { runId, ownerId: parentId, options: poolOptions(settings, stage?.division, copy(selection().pools?.[stage?.division] || {})), epoch: journal.doc.epoch, divisions: stage?.division ? [stage.division] : [...journal.doc.divisions],
        inventory: copy(stageInventory(journal.doc, stage).map(({ key, fingerprint }) => ({ key, fingerprint }))),
        checkpoint: journal.doc.stages[journal.doc.cursor]?.checkpoint, signal: controller.signal,
        authorized: () => current() && !fault && journal.doc.state === 'running' && journal.doc.authorization === binding(),
        progressTo: counts => {
            if (!current()) return;
            if (!counts || Object.keys(counts).some(k => !['total', 'processed', 'exceptions', 'phase', 'key'].includes(k))
                || ['total', 'processed', 'exceptions'].some(k => !Number.isSafeInteger(counts[k]) || counts[k] < 0 || counts[k] > 200000)
                || counts.processed > counts.total || counts.exceptions > counts.processed) throw new Error('Invalid setup progress');
            const items = journal.doc.poolInventory?.[stage?.division] || journal.doc.inventory;
            if (counts.phase !== undefined && (typeof counts.phase !== 'string' || !/^[a-z-]{1,48}$/.test(counts.phase))
                || counts.key !== undefined && !items.some(i => i.key === counts.key)) throw new Error('Invalid setup progress');
            progress = { total: counts.total, processed: counts.processed, exceptions: counts.exceptions,
                phase: counts.phase || stage.id, filename: items.find(i => i.key === counts.key)?.filename || progress?.filename || '' };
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
                const applicable = stageInventory(journal.doc, stage).length && (stage.id !== 'details' || journal.doc.divisions.some(d => ['music', 'video'].includes(d)));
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
                else if (!['paused', 'cancelling', 'cancelled'].includes(next.state)) { next.state = result.state === 'paused' ? 'paused' : 'blocked'; next.reason = result.reason || 'unavailable'; }
                // A pause still acknowledges a settled stage; no successor is dispatched.
                if (next.state === 'running' && next.cursor === next.stages.length) next.state = next.stages.some(s => s.exceptions) ? 'completed-with-exceptions' : 'completed';
                if (next.state === 'cancelling') { next.state = 'cancelled'; next.reason = result.reason === 'request-unknown' ? 'request-unknown' : 'cancelled'; }
                if (next.state === 'running' && selection().mode === 'guided' && next.cursor > 0 && next.cursor < next.stages.length
                    && next.stages[next.cursor - 1].division !== next.stages[next.cursor].division
                    && next.poolInventory[next.stages[next.cursor - 1].division].length) { next.state = 'review'; next.reason = 'review'; }
                save(next);
                progress = null;
                if (!terminal(result.state)) break;
            }
        } catch (error) { if (!fault && journal.doc.state !== 'cancelling') { try { block(/conflict|revision/.test(error.message) ? 'conflict' : 'invalid-response'); } catch { /* save set the storage fault */ } } }
        finally {
            try { if (journal.doc.state === 'cancelling' && !fault) save({ ...journal.doc, state: 'cancelled', reason: 'cancelled' }); }
            catch { /* leave the durable cancellation and in-flight evidence for recovery */ }
            active = null; controller = null; progress = null;
            try {
                fs.unlinkSync(lease);
                if (finished(journal.doc.state)) release(journal.doc.runId, journal.doc.state === 'cancelled');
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
    async function collect(selected) {
        const poolInventory = {};
        for (const division of ORDER.filter(d => selected.divisions.includes(d))) {
            const rows = await inventory([division], selected.pools?.[division]);
            if (!inventoryOK(rows)) throw new Error('Invalid Library setup inventory');
            poolInventory[division] = rows;
        }
        return { poolInventory, items: [...new Map(Object.values(poolInventory).flat().map(i => [i.key, i])).values()] };
    }
    function newSchedule(selected, runId, poolInventory) {
        const stages = ORDER.filter(d => selected.divisions.includes(d)).flatMap(division =>
            (selected.pools?.[division]?.jobs || selected.jobs).filter(id => id !== 'details' || ['video', 'music'].includes(division))
                .map(id => ({ id, division, executionId: digest([runId, division, id]), state: 'pending', checkpoint: null, total: 0, processed: 0, exceptions: 0 })));
        return { version: 2, jobs: selected.jobs, divisions: selected.divisions, future: selected.future,
            selection: selected, poolInventory, stages };
    }
    async function continueRun(value = {}) {
        checkRevision(value);
        if (!value.runId || value.expectedRevision === undefined) throw new Error('Library setup continuation requires run identity and revision');
        if (journal.doc.state !== 'review' || task) return status();
        const selected = value.choices ? choices(value.choices) : selection();
        const authorization = info(selected).authorization;
        if (value.choices && value.authorization !== authorization) throw new Error('Library setup authorization changed; review setup info');
        if (journal.doc.authorization !== authorization && value.authorization !== authorization) {
            save({ ...journal.doc, reason: 'authorization' }); return status();
        }
        const completed = new Set(journal.doc.stages.slice(0, journal.doc.cursor).map(s => s.division));
        if (selected.mode !== 'guided' || [...completed].some(d => JSON.stringify(selected.pools[d]) !== JSON.stringify(selection().pools[d]))
            || selected.divisions.some(d => !completed.has(d) && ORDER.indexOf(d) <= Math.max(...[...completed].map(d => ORDER.indexOf(d))))) {
            throw new Error('Library setup completed scope cannot change');
        }
        acquire();
        try {
            claim(journal.doc.runId);
            let next = journal.doc;
            if (value.choices) {
                const poolInventory = copy(next.poolInventory);
                for (const division of selected.divisions.filter(d => !completed.has(d))) {
                    const rows = await inventory([division], selected.pools[division]);
                    if (!inventoryOK(rows)) throw new Error('Invalid Library setup inventory');
                    poolInventory[division] = rows;
                }
                for (const d of Object.keys(poolInventory)) if (!selected.divisions.includes(d)) delete poolInventory[d];
                checkRevision(value);
                if (info(selected).authorization !== authorization) throw new Error('Library setup authorization changed');
                const schedule = newSchedule(selected, next.runId, poolInventory);
                schedule.stages.splice(0, next.cursor, ...next.stages.slice(0, next.cursor));
                const items = [...new Map(Object.values(poolInventory).flat().map(i => [i.key, i])).values()];
                next = { ...next, ...schedule, inventory: items, epoch: digest(items),
                    seen: [...new Map([...next.seen, ...items].map(i => [i.key, i])).values()] };
                settings.update({ librarySetupChoices: selected });
            }
            save({ ...next, state: next.cursor === next.stages.length ? next.stages.some(s => s.exceptions) ? 'completed-with-exceptions' : 'completed' : 'running', reason: null, authorization });
        } catch (e) { fs.unlinkSync(lease); throw e; }
        dispatch(); return status();
    }
    function cancelRun(value = {}) {
        checkRevision(value);
        if (!value.runId || value.expectedRevision === undefined) throw new Error('Library setup cancellation requires run identity and revision');
        if (!journal.doc.runId || finished(journal.doc.state)) return status();
        // Cancel is explicit: a lease left by a crashed or recycled process must not trap the user in a blocked run.
        if (!task) fs.rmSync(lease, { force: true });
        save({ ...journal.doc, state: task ? 'cancelling' : 'cancelled', reason: 'cancelled' });
        controller?.abort(); active?.pause?.();
        if (!task) release(journal.doc.runId, true);
        return status();
    }
    async function start(value) {
        checkRevision(value);
        const selected = choices(value), disclosure = info(selected);
        if (value.authorization !== disclosure.authorization) throw new Error('Library setup authorization changed; review setup info');
        if (journal.doc.runId && !finished(journal.doc.state)) {
            if (JSON.stringify(selected) === JSON.stringify(selection()) && journal.doc.authorization === value.authorization) return status();
            throw new Error('Library setup already exists; pause and resume the saved run');
        }
        if (starting) throw new Error('Library setup locked');
        starting = true;
        try { acquire(); } catch (e) { starting = false; throw e; }
        const runId = randomUUID();
        try {
            claim(runId);
            const { items, poolInventory } = await collect(selected);
            if (!inventoryOK(items)) throw new Error('Invalid Library setup inventory');
            if (!items.length || selected.jobs.every(id => id === 'details' && !selected.divisions.some(d => ['music', 'video'].includes(d)))) throw new Error('No applicable Library setup jobs');
            if (info(selected).authorization !== disclosure.authorization) throw new Error('Library setup authorization changed');
            const keys = new Set(items.map(i => i.key));
            const next = { ...fresh(), ...newSchedule(selected, runId, poolInventory), runId, state: 'running', authorization: disclosure.authorization,
                inventory: copy(items), epoch: digest(items), queue: copy(journal.doc.queue.filter(i => !keys.has(i.key))), seen: copy(items),
                };
            settings.update({ librarySetupChoices: selected }); save(next);
        } catch (error) { release(runId); fs.unlinkSync(lease); throw error; }
        finally { starting = false; }
        dispatch(); return status();
    }
    function pause(value = {}) {
        if (journal.doc.state === 'review' || journal.doc.state === 'cancelling') { checkRevision(value); return status(); }
        if (!journal.doc.runId || journal.doc.state === 'cancelled' || terminal(journal.doc.state) && !journal.doc.future) return status();
        checkRevision(value);
        if (!task && fs.existsSync(lease)) { if (staleLease(lease)) fs.rmSync(lease, { force: true }); else throw new Error('Another Stock Browser window is running this setup.'); }
        save({ ...journal.doc, state: 'paused', reason: 'paused' });
        controller?.abort(); active?.pause?.();
        return status();
    }
    async function resume(value = {}) {
        checkRevision(value);
        if (task || !journal.doc.runId || terminal(journal.doc.state) || journal.doc.state === 'review') return status();
        if (journal.doc.state === 'cancelled' && (value.retry !== true || value.runId !== journal.doc.runId
            || value.expectedRevision === undefined || value.authorization !== binding())) return status();
        if (journal.doc.authorization !== binding() && value.authorization !== binding()) { block('authorization'); return status(); }
        if (['request-unknown', 'invalid-response'].includes(journal.doc.reason) && value.retry !== true) return status();
        if (selection().mode === 'guided' && journal.doc.cursor > 0 && journal.doc.cursor < journal.doc.stages.length
            && journal.doc.stages[journal.doc.cursor - 1].division !== journal.doc.stages[journal.doc.cursor].division) {
            save({ ...journal.doc, state: 'review', reason: 'review' }); return status();
        }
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
        if (!settings.get('librarySetupChoices') || d.authorization !== binding() || JSON.stringify(choices(settings.get('librarySetupChoices'))) !== JSON.stringify(choices(d.selection || d))) return;
        acquire();
        const runId = randomUUID();
        try {
            claim(runId);
            const selected = selection(), sel = withoutOldGrouping(selected);
            const current = await collect(selected), queued = new Set(d.queue.map(i => i.key));
            const futurePools = Object.fromEntries(Object.entries(current.poolInventory).filter(([division]) => sel?.divisions.includes(division)).map(([division, rows]) => [division,
                rows.filter(i => queued.has(i.key) && (!selected.pools || selected.pools[division].future))]));
            const items = [...new Map(Object.values(futurePools).flat().map(i => [i.key, i])).values()];
            if (!items.length) { release(runId); fs.unlinkSync(lease); return; }
            if (JSON.stringify(sel) !== JSON.stringify(selected)) settings.update({ librarySetupChoices: sel });
            save({ ...fresh(), revision: d.revision, runId, state: 'running', authorization: info(sel).authorization,
                queue: d.queue.filter(i => !items.some(row => row.key === i.key)), seen: [...d.seen, ...items],
                ...newSchedule(sel, runId, futurePools), inventory: items, epoch: digest(items) });
        } catch (e) { release(runId); fs.unlinkSync(lease); throw e; }
        dispatch();
    }
    async function discover() {
        if (discovering || starting || preparing || fault || !journal.doc.runId || journal.doc.state === 'cancelled' || !settings.get('librarySetupChoices')) return status();
        discovering = true;
        try {
            const selected = choices(settings.get('librarySetupChoices'));
            const { items } = await collect(selected);
            const known = new Set([...journal.doc.seen, ...journal.doc.inventory].map(row => row.key));
            // Keep epochs bounded; later scans pick up the remainder after this queue drains.
            enqueue(items.filter(i => !known.has(i.key)).slice(0, 10000));
            await drainFuture();
        } finally { discovering = false; }
        return status();
    }
    function settingsChanged() {
        if (journal.doc.runId && !finished(journal.doc.state) && journal.doc.authorization !== binding()) {
            if (journal.doc.state === 'review') save({ ...journal.doc, reason: 'authorization' });
            else { pause(); block('authorization'); }
        }
    }
    function revoke() {
        adapters.tags?.cancelAdvanced?.();
        if (!journal.doc.runId || journal.doc.state === 'cancelled') return;
        pause();
        save({ ...journal.doc, authorization: digest(randomUUID()), state: 'paused', reason: 'authorization' });
    }
    let prepCache = null;
    async function prepareInfo(value) {
        preparing = true;
        try {
            const result = info(value), { mode, authorization, ...rest } = result, cacheKey = JSON.stringify(rest);
            // Switching Easy/Advanced changes only mode and authorization; reuse the folder scan for a few seconds.
            if (prepCache?.key === cacheKey && Date.now() - prepCache.at < 15000) return { ...prepCache.value, mode, authorization };
            const { items, poolInventory } = await collect(result), counts = {};
            for (const id of result.jobs) {
                const estimates = [];
                for (const division of ORDER.filter(d => result.divisions.includes(d))) {
                    if (!(result.pools?.[division]?.jobs || result.jobs).includes(id) || id === 'details' && !['music', 'video'].includes(division)) continue;
                    const rows = stageInventory({ inventory: items, poolInventory, selection: result }, { id, division });
                    estimates.push(await adapters[id]?.prepare?.({ ...result, divisions: [division], options: poolOptions(settings, division, result.pools?.[division]), inventory: rows }) || { total: rows.length, usd: null });
                }
                counts[id] = estimates.reduce((sum, row) => {
                    const next = { ...sum, ...row };
                    for (const key of Object.keys(row)) if (typeof row[key] === 'number' && !['used', 'budget'].includes(key)) next[key] = (sum[key] || 0) + row[key];
                    if (sum.usd === null || row.usd === null) next.usd = null;
                    return next;
                }, {});
                if (estimates.length > 1 && 'tokens' in counts[id]) Object.assign(counts[id], { price: require('./aispend').usdLabel(counts[id].usd),
                    line: `Combined estimate for ${estimates.length} selected media pools; see total tokens and cost.` });
            }
            const rootCounts = {};
            for (const division of result.divisions) {
                rootCounts[division] = {};
                for (const root of registeredRoots(settings)) rootCounts[division][root.id] = (await inventory([division], { roots: [root.id] })).length;
            }
            const out = { ...result, rootCounts, total: items.length, poolCounts: Object.fromEntries(Object.entries(poolInventory).map(([d, rows]) => [d, rows.length])), estimates: counts,
                costNotice: 'Grouping and catalog costs are unknown. Tag estimates use the selected model; hybrid is an upper bound. Model downloads may use bandwidth.' };
            prepCache = { key: cacheKey, at: Date.now(), value: out };
            return out;
        } finally { preparing = false; }
    }
    if (journal.doc.state === 'cancelling' && !fault) {
        try { acquire(); save({ ...journal.doc, state: 'cancelled', reason: 'cancelled' }); release(journal.doc.runId, true); fs.unlinkSync(lease); }
        catch (e) { fault = /locked/.test(e.message) ? 'conflict' : 'store'; }
    }
    let interrupted = false; // the host died mid-run: main.js resumes it, a user pause stays paused
    if (journal.doc.runId && !finished(journal.doc.state) && !fault) {
        try { claim(journal.doc.runId); } catch { fault = 'conflict'; }
        if (journal.doc.state === 'running') interrupted = true;
        if (journal.doc.state === 'running') journal.doc = { ...journal.doc, state: 'paused', reason: 'paused' };
    }
    const scope = async value => {
        const selected = choices(value), { items } = await collect(selected);
        return { keys: items.map(i => i.key).sort(), fingerprint: digest(items), authorization: info(selected).authorization };
    };
    return { start, status, pause, resume, resumeInterrupted: () => interrupted ? (interrupted = false, resume({})) : Promise.resolve(status()), continue: continueRun, cancel: cancelRun, info, prepareInfo, scope, enqueue, discover, revoke, settingsChanged, ownsAutomation: () => !!settings.get('librarySetupChoices') || !!journal.doc.runId && !terminal(journal.doc.state), whenIdle: async () => { while (task) await task; return status(); } };
}

function createGroupingAdapter(run, info, snapshot = null) {
    const outcome = status => {
        const exceptions = (status.unresolved || 0) + (status.failed || 0) + (status.pending || 0);
        const complete = status.state === 'completed' || status.state === 'partial' && !status.reasons?.some(r => r !== 'unavailable');
        return { state: complete ? exceptions ? 'completed-with-exceptions' : 'completed' : status.state === 'paused' ? 'paused' : 'blocked',
            reason: status.retryNotice && status.reasons?.[0] === 'paused' ? 'request-unknown' : status.reasons?.[0] || (status.retryNotice ? 'request-unknown' : 'unavailable'),
            total: status.total || 0, processed: complete ? status.total || 0 : status.processed || 0, exceptions: complete ? exceptions : (status.unresolved || 0) + (status.failed || 0) };
    };
    const runStage = async ctx => {
        ctx.checkpointTo(ctx.runId);
        snapshot?.(ctx.runId); // Undo organize goes back to here: before this run's first organization commit
        run.start({ divisions: ctx.divisions, retry: ctx.retry, setup: { owner: ctx.ownerId || ctx.runId, executionId: ctx.runId, options: ctx.options, inventory: ctx.inventory, authorized: ctx.authorized,
            progressTo: s => ctx.progressTo({ total: s.total || 0, processed: s.processed || 0, exceptions: (s.unresolved || 0) + (s.failed || 0), ...(s.phase ? { phase: s.phase } : {}), ...(s.key ? { key: s.key } : {}) }) } });
        return outcome(await run.whenIdle());
    };
    return { info, claim: run.setupClaim, release: run.setupRelease, pause: run.pause, run: runStage,
        recover: ctx => {
            const saved = run.setupStatus(ctx.ownerId || ctx.runId, ctx.runId);
            if (saved && (saved.state === 'completed' || saved.state === 'partial' && !saved.reasons?.some(r => r !== 'unavailable'))) return outcome(saved);
            if (saved?.retryNotice && !ctx.retry) return outcome({ ...saved, state: 'blocked' });
            return runStage(ctx);
        } };
}

module.exports = { createLibrarySetup, createGroupingAdapter, choices, registeredRoots };
