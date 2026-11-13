const { affectedGrouping } = require('./organizationproposals');
const { randomUUID } = require('node:crypto');
const { proposeOrganization } = require('./organize');
const { throwIfCancelled } = require('./cancel');
const enrichment = require('./enrichment');
const { Spend, budgetNote } = require('./aispend');
const { siblingMoves, confidentProposals } = require('./autofile');
const { prepareAlbumCandidates } = require('./albumcandidates');

function createOrganizeRun({ settings, organization, ai, searcher, refreshInventory = async () => {}, progressTo = () => {}, readMetadata = null, inspectAudio = null, lookupReleases = null, covers = null, log = null, stat = require('node:fs').statSync }) {
    const devEnabled = () => settings.get('devMode') ?? !!log?.checks;
    const trace = (event, fields) => { if (devEnabled()) log?.info('organize', event, { event, ...fields }); };
    let controller = null;
    let review = null;
    let busy = false;
    let stopped = false;
    let stopRequested = false, canStop = false;
    const spend = new Spend(settings);
    const budgetError = () => new Error(budgetNote(spend, 'Organize'));
    const needBudget = () => { if (spend.over()) throw budgetError(); };
    // An AI client that adds every answer's tokens to the monthly ledger and aborts the run once the limit is crossed.
    const client = token => {
        const c = new ai.AiClient(ai.connection(settings), null, log);
        c.onUsage = u => { spend.record(u); if (spend.over()) { stopped = true; token.abort(); } };
        return c;
    };
    const obsolete = () => new Error('That review is out of date. Run Organize again.');
    const cancel = () => { controller?.abort(); controller = null; review = null; };
    const owned = (id, token) => {
        throwIfCancelled(token.signal);
        if (controller !== token || (id && review?.id !== id)) throw obsolete();
    };
    const exclusive = async (work, start = false) => {
        if (busy) throw new Error('Organize is already running.');
        if (start) { cancel(); controller = new AbortController(); stopped = false; stopRequested = false; }
        const token = controller;
        if (!token || token.signal.aborted) throw obsolete();
        busy = true;
        try { const result = await work(token); owned(null, token); return result; }
        catch (error) { if (start && controller === token) cancel(); throw stopped ? budgetError() : error; }
        finally { busy = false; canStop = false; }
    };
    const show = plan => {
        const selected = plan.mode === 'remove' ? [] : plan.proposals.map(p => ({ id: p.id }));
        const candidate = organization.candidate(plan.input, plan.proposals, selected, { mode: plan.mode, includeProtected: plan.includeProtected });
        const units = candidate.units || plan.proposals;
        const covered = new Set(plan.proposals.flatMap(p => p.evidence || []).filter(key => plan.input.keys.has(key)));
        const fixed = new Set(plan.proposals.filter(p => p.fromFix).flatMap(p => p.changes.filter(c => c.kind === 'placement' && c.field === 'groupId').map(c => c.id)));
        return { id: plan.id, mode: plan.mode, scope: plan.scope, fixed: fixed.size,
            suppressed: plan.input.suppressed || [],
            proposals: units.map(p => ({ ...p, type: 'proposal', status: p.status || 'changed', checked: true })),
            coverage: plan.proposals.coverage || null,
            outcomes: { changed: units.length, unchanged: 0, uncertain: plan.mode === 'remove' ? 0 : Math.max(0, plan.input.files.length - covered.size), failed: 0, ...candidate.outcomes, skipped: plan.proposals.skipped || 0, skippedWhy: plan.proposals.skippedWhy || null } };
    };
    // Explicit album-details review: embedded-tag consensus for committed Music albums, one AI token pick.
    async function previewEnrich(token) {
        const check = () => owned(null, token);
        if (!settings.get('aiProvider')) throw new Error('Connect an AI first using AI connections at the bottom of Settings → AI.');
        needBudget();
        await refreshInventory();
        check();
        const prepared = await enrichment.prepare(organization, { readMetadata, stat, check, covers });
        if (covers) await enrichment.gather(prepared, covers, { check, signal: token.signal });
        let proposals = [], usage = null;
        if (prepared.candidates.length) {
            ({ units: proposals, usage } = await enrichment.propose(new ai.AiClient(ai.connection(settings), null, log), prepared, { check, settings }));
            if (covers) proposals = await enrichment.stageCovers(prepared, proposals, covers, { check, signal: token.signal });
        }
        check();
        const plan = { id: randomUUID(), mode: 'enrich', scope: 'music', input: prepared.input, prepared, proposals, includeProtected: false, notes: '' };
        review = plan;
        return { id: plan.id, mode: 'enrich', scope: 'music', suppressed: [], coverage: null, usage,
            proposals: proposals.map(p => ({ ...p, type: 'proposal', checked: true })),
            outcomes: { changed: proposals.length, unchanged: 0, uncertain: 0, skipped: 0, failed: 0, ...prepared.outcomes } };
    }
    const validateExperiment = (value, mode) => {
        if (value === undefined) return null;
        if (!devEnabled() || !['organize', 'rebuild'].includes(mode)) throw new Error('Organizer experiments require developer mode and an organization review.');
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !['batchSize', 'maxBatches', 'globalReview'].includes(k))) throw new Error('Invalid organizer experiment.');
        const { batchSize = 80, maxBatches = 0, globalReview = true } = value;
        if (!Number.isInteger(batchSize) || batchSize < 20 || batchSize > 80 || !Number.isInteger(maxBatches) || maxBatches < 0 || maxBatches > 100 || typeof globalReview !== 'boolean') throw new Error('Invalid organizer experiment: size 20–80, cap 0–100, review true or false.');
        return Object.freeze({ batchSize, maxBatches, globalReview });
    };
    async function preview({ mode = 'organize', scope, target = null, includeProtected = false, notes = '', rules = null, useFixes = false, experiment } = {}) {
        const options = validateExperiment(experiment, mode);
        return exclusive(async token => {
            if (!['organize', 'rebuild', 'remove', 'enrich'].includes(mode)) throw new Error('Unknown organization mode.');
            if (!['video', 'music', 'sfx', 'image', 'texture', 'gif', 'all'].includes(scope)) throw new Error('Choose an exact organization scope.');
            if (mode === 'enrich') {
                if (scope !== 'music' && scope !== 'all') throw new Error('Album details apply to Music albums only.');
                return previewEnrich(token);
            }
            progressTo({ phaseName: 'preparation', label: 'Preparing inventory…', step: 0, steps: 1 });
            await refreshInventory();
            owned(null, token);
            const input = organization.proposalInput(scope, target, mode);
            owned(null, token);
            let proposals = [];
            const examples = useFixes && mode === 'organize' ? organization.fixes.recent(20) : [];
            if (mode !== 'remove') {
                if (!settings.get('aiProvider')) throw new Error('Connect an AI first using AI connections at the bottom of Settings → AI.');
                needBudget();
                if (readMetadata) {
                    const pending = input.files.filter(f => f.kind === 'audio' && f.path && !f.album);
                    progressTo({ phaseName: 'preparation', label: 'Reading embedded audio tags…', step: 0, steps: 1 });
                    const worker = async () => { for (let f = pending.shift(); f; f = pending.shift()) { owned(null, token); const meta = await readMetadata(f.path).catch(() => null); owned(null, token); if (meta) Object.assign(f, { album: meta.album || f.album, artist: meta.album_artist || meta.artist || f.artist, track: meta.track || f.track, disc: meta.disc || f.disc }); } };
                    await Promise.all(Array.from({ length: Math.min(4, pending.length) }, worker));
                }
                canStop = true;
                proposals = await proposeOrganization(client(token), input, { experiment: options, signal: token.signal, shouldStop: () => stopRequested, notes: [notes, ...Object.values(rules || {})].filter(Boolean).join('\n'), onProgress: progressTo, examples, trace });
                canStop = false;
                owned(null, token);
            }
            const plan = { id: randomUUID(), mode, scope, target, includeProtected: !!includeProtected, input, proposals, notes, examples, experiment: options };
            const result = show(plan);
            owned(null, token);
            review = plan;
            return result;
        }, true);
    }
    async function refine({ id, text = '', names = {} } = {}) {
        return exclusive(async token => {
            const plan = review;
            if (!plan || plan.id !== id || plan.mode === 'remove' || plan.mode === 'enrich') throw obsolete();
            if (plan.experiment) validateExperiment(plan.experiment, plan.mode);
            const ask = String(text).trim();
            if (!ask) throw new Error('Type what you want changed first.');
            const renamed = Object.entries(names || {}).filter(([key, value]) => plan.proposals.some(p => p.id === key) && typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 120);
            if (Object.keys(names || {}).length !== renamed.length) throw new Error('Invalid proposal name edit.');
            needBudget();
            canStop = true;
            stopRequested = false;
            const proposed = await proposeOrganization(client(token), plan.input, { experiment: plan.experiment, shouldStop: () => stopRequested, signal: token.signal, notes: `${plan.notes}\nCurrent proposed names: ${JSON.stringify(Object.fromEntries(renamed))}\nUser request: ${ask}`, onProgress: progressTo, examples: plan.examples, trace });
            owned(id, token);
            const changed = { ...plan, proposals: proposed };
            const result = show(changed);
            owned(id, token);
            plan.proposals = proposed;
            return { proposals: result.proposals, outcomes: result.outcomes, coverage: result.coverage, applied: proposed.length, skipped: 0, reasons: [] };
        });
    }
    function apply({ id, picks = [] } = {}) {
        if (busy) throw new Error('Organize is already running.');
        const plan = review;
        if (!plan || plan.id !== id || !controller || controller.signal.aborted) throw obsolete();
        if (!Array.isArray(picks) || !picks.length) throw new Error('Select at least one change.');
        const allowed = new Set((plan.mode === 'remove' ? ['remove-scope'] : plan.proposals.map(p => p.id)));
        if (picks.some(p => !p || !allowed.has(p.id)) || new Set(picks.map(p => p.id)).size !== picks.length) throw new Error('Unknown or duplicate proposal. Run Organize again.');
        if (plan.mode === 'enrich') {
            enrichment.verify(plan.prepared, plan.proposals.filter(p => picks.some(x => x.id === p.id)), { stat });
            const candidate = enrichment.candidate(plan.prepared, plan.proposals, picks, { covers });
            organization.commitCandidate(plan.input, candidate.state, 'ai');
            searcher?.cache?.clear();
            cancel();
            return { changes: picks.length };
        }
        const proposals = plan.proposals.map(p => {
            const picked = picks.find(x => x.id === p.id);
            if (!picked?.name || picked.name === p.name) return p;
            const name = String(picked.name).trim();
            if (!name || name.length > 120) throw new Error('Invalid organization name.');
            const first = p.create.find(g => g.kind === 'group');
            return first ? { ...p, create: p.create.map(g => g === first ? { ...g, label: name } : g) } : p;
        });
        const candidate = organization.candidate(plan.input, proposals, picks, { mode: plan.mode, includeProtected: plan.includeProtected });
        if (JSON.stringify(candidate.state) === JSON.stringify(plan.input.state)) throw new Error('Nothing selected to change.');
        const committed = organization.commitCandidate(plan.input, candidate.state, plan.mode === 'remove' ? 'manual' : 'ai');
        const affected = plan.mode === 'remove' ? {} : affectedGrouping(plan.input.state, committed?.state || candidate.state);
        searcher?.cache?.clear();
        cancel();
        drain();
        return { changes: picks.length, ...affected };
    }
    // New downloads: rules first (folder siblings), then a scoped AI run that may only place into existing groups.
    const queued = new Set();
    let draining = false;
    const drain = () => {
        if (draining || !queued.size || busy || review) return;
        draining = true;
        setImmediate(() => { draining = false; const keys = [...queued]; queued.clear(); autoFile(keys).catch(e => log?.info?.('autofile', e.message)); });
    };
    async function autoFile(keys) {
        keys.forEach(k => queued.add(k));
        if (busy || review || settings.get('autoFileNew') === false) return { queued: true };
        const todo = [...queued]; queued.clear();
        const filed = [];
        const labelOf = (state, key) => { const id = state.placements.find(p => p.assetKey === key)?.groupId.value; return state.groups.find(g => g.id === id)?.label.value || ''; };
        organization.hydrateInventory();
        const doc = organization.current();
        const { moves, rest } = siblingMoves(doc.state, organization.inventory, todo.filter(k => doc.state.placements.some(p => p.assetKey === k)));
        if (moves.length) {
            const after = organization.change(s => { for (const m of moves) s.placements.find(p => p.assetKey === m.key).groupId = { value: m.groupId, origin: 'ai' }; }, undefined, 'ai').state;
            for (const m of moves) filed.push({ key: m.key, label: labelOf(after, m.key) });
        }
        let left = rest.length;
        if (rest.length && settings.get('aiProvider') && !spend.over()) {
            try {
                await exclusive(async token => {
                    const input = organization.proposalInput('all', { assetKeys: rest }, 'organize');
                    const proposals = await proposeOrganization(client(token), input, { signal: token.signal, notes: 'Place each new file into an existing group only when it clearly belongs there. Do not create, rename or nest groups.' });
                    owned(null, token);
                    const kept = confidentProposals(proposals, input.state);
                    if (!kept.length) return;
                    const candidate = organization.candidate(input, kept, kept.map(p => ({ id: p.id })), { mode: 'organize' });
                    const after = organization.commitCandidate(input, candidate.state, 'ai').state;
                    for (const key of rest) {
                        const was = input.state.placements.find(p => p.assetKey === key)?.groupId.value;
                        const now = after.placements.find(p => p.assetKey === key)?.groupId.value;
                        if (now && now !== was) { filed.push({ key, label: labelOf(after, key) }); left--; }
                    }
                }, true);
            } catch (e) { log?.info?.('autofile', e.message); } finally { cancel(); }
        }
        drain();
        return { filed, left };
    }
    const stopHere = () => {
        if (!devEnabled() || !busy || !canStop || !controller || controller.signal.aborted) return false;
        stopRequested = true;
        return true;
    };
    return { preview, refine, apply, stopHere, cancel: () => { cancel(); drain(); }, autoFile,
        prepareAlbumCandidates: (input, { signal, check } = {}) => prepareAlbumCandidates(input, { readMetadata, inspectAudio, lookup: lookupReleases, stat, signal, check }) };
}

module.exports = { createOrganizeRun };
