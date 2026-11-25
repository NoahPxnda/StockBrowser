const { affectedGrouping, clearScope } = require('./organizationproposals');
const { randomUUID } = require('node:crypto');
const { proposeOrganization, proposeLeftovers, leftoverEstimate, compatibleProposals, WHAT_IS_SENT } = require('./organize');
const { throwIfCancelled } = require('./cancel');
const enrichment = require('./enrichment');
const { Spend, budgetNote } = require('./aispend');
const { siblingMoves, automaticProposals } = require('./autofile');
const { OrganizationJobs, digest, keyOK, withoutPaths, divisionsOK } = require('./organizationjobs');
const path = require('node:path');
const { prepareAlbumCandidates } = require('./albumcandidates');
const albumreview = require('./albumreview');

// Files whose placement differs between the input state and a candidate state.
function changedKeys(input, candidateState) {
    const index = state => new Map(state.placements.map(p => [p.assetKey, p]));
    const before = index(input.state), after = index(candidateState);
    return input.files.filter(f => JSON.stringify(before.get(f.id)) !== JSON.stringify(after.get(f.id))).map(f => f.id);
}

function createOrganizeRun({ settings, organization, ai, searcher, refreshInventory = async () => {}, progressTo = () => {}, statusTo = () => {}, taggingStatus = () => 'unavailable', readMetadata = null, inspectAudio = null, lookupReleases = null, covers = null, log = null, stat = require('node:fs').statSync }) {
    const devEnabled = () => settings.get('devMode') ?? !!log?.checks;
    const trace = (event, fields) => { if (devEnabled()) log?.info('organize', event, { event, ...fields }); };
    let controller = null;
    let review = null;
    let busy = false;
    let stopped = false;
    let stopRequested = false, canStop = false;
    let setupOwner = null, setupAuthorized = null, setupProgress = null, setupOptions = null, setupFiles = null;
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
        if (setupOwner) throw new Error('Library setup owns organization.');
        if (busy) throw new Error('Organize is already running.');
        if (start) { cancel(); controller = new AbortController(); stopped = false; stopRequested = false; }
        const token = controller;
        if (!token || token.signal.aborted) throw obsolete();
        busy = true;
        try { const result = await work(token); owned(null, token); return result; }
        catch (error) { if (start && controller === token) cancel(); throw stopped ? budgetError() : error; }
        finally { busy = false; canStop = false; drain(); }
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
    async function previewEnrich(token, target) {
        const check = () => owned(null, token);
        const online = settings.get('albumOnlineMatching') === true;
        if (settings.get('aiProvider')) needBudget();
        await refreshInventory();
        check();
        const input = organization.proposalInput('music', target, 'organize');
        let evidence = online ? await prepareAlbumCandidates(input, { readMetadata, inspectAudio, lookup: lookupReleases, stat, check, signal: token.signal })
            : { collections: albumreview.localCollections(input), outcomes: {} };
        if (online && evidence.outcomes.unavailable && !evidence.collections.length) evidence = { ...evidence, collections: albumreview.localCollections(input, false) };
        if (online) evidence.collections = [...evidence.collections, ...albumreview.localCollections(input).filter(c => !evidence.collections.some(e => e.groupId === c.groupId))].slice(0, 4);
        if (!settings.get('aiProvider') && !online && !evidence.collections.length) throw new Error('Enable online album matching for catalog evidence, or connect an AI for embedded details.');
        const albums = evidence.collections.length ? await albumreview.prepare(input, evidence, { covers, check, signal: token.signal }) : null;
        const prepared = settings.get('aiProvider') ? await enrichment.prepare(organization, { readMetadata, stat, check, covers: null, scopedInput: input }) : { input, candidates: [], outcomes: {} };
        let proposals = [], usage = null;
        if (prepared.candidates.length) {
            ({ units: proposals, usage } = await enrichment.propose(new ai.AiClient(ai.connection(settings), null, log), prepared, { check, settings }));
        }
        check();
        const plan = { id: randomUUID(), mode: 'enrich', scope: 'music', input, prepared, albums, proposals, includeProtected: false, notes: '' };
        review = plan;
        return { id: plan.id, mode: 'enrich', scope: 'music', suppressed: [], coverage: null, usage,
            proposals: [...(albums ? albumreview.display(albums) : []), ...proposals.map(p => ({ ...p, type: 'proposal', checked: true }))],
            outcomes: { changed: proposals.length, unchanged: 0, ...prepared.outcomes, uncertain: (evidence.outcomes.incomplete || 0) + (prepared.outcomes.uncertain || 0), skipped: (evidence.outcomes.skipped || 0) + (prepared.outcomes.skipped || 0), failed: 0 }, albumEvidence: evidence.outcomes };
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
        if (setupOwner) throw new Error('Library setup owns organization.');
        const options = validateExperiment(experiment, mode);
        if (scheduled) { clearImmediate(scheduled); scheduled = null; }
        if (automatic) {
            automatic.abort(); await task;
            if (jobs && jobs.doc.reason === 'invalid-response') { jobs.doc.state = 'idle'; jobs.doc.reason = null; save(); }
        }
        return exclusive(async token => {
            if (!['organize', 'rebuild', 'remove', 'enrich'].includes(mode)) throw new Error('Unknown organization mode.');
            if (!['video', 'music', 'sfx', 'image', 'texture', 'gif', 'all'].includes(scope)) throw new Error('Choose an exact organization scope.');
            if (mode === 'enrich') {
                if (scope !== 'music' && scope !== 'all') throw new Error('Album details apply to Music albums only.');
                return previewEnrich(token, target);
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
        const allowed = new Set((plan.mode === 'remove' ? ['remove-scope'] : [...plan.proposals.map(p => p.id), ...(plan.albums?.units.map(u => u.id) || [])]));
        if (picks.some(p => !p || !allowed.has(p.id)) || new Set(picks.map(p => p.id)).size !== picks.length) throw new Error('Unknown or duplicate proposal. Run Organize again.');
        if (plan.mode === 'enrich') {
            const albumPicks = picks.filter(p => plan.albums?.units.some(u => u.id === p.id));
            if (albumPicks.length) return exclusive(async token => {
                const check = () => owned(id, token);
                check();
                albumreview.verify(plan.albums, stat, albumPicks);
                let state = await albumreview.accept(plan.albums, albumPicks, { covers, check, signal: token.signal });
                const embedded = picks.filter(p => !albumPicks.includes(p));
                if (embedded.length) {
                    if (albumPicks.some(p => p.action !== 'accept')) throw new Error('Save rejection or reset separately from acceptance.');
                    for (const u of plan.proposals.filter(u => embedded.some(p => p.id === u.id))) {
                        const albumPick = albumPicks.find(p => plan.albums.units.find(a => a.id === p.id)?.groupId === u.groupId);
                        const pick = embedded.find(p => p.id === u.id);
                        if (albumPick && (albumPick.split || albumPick.fields.includes('display-name') && (!pick.fields || pick.fields.includes('title')))) throw new Error('Overlapping split or name selections. Save one review, then refresh.');
                    }
                    enrichment.verify(plan.prepared, plan.proposals.filter(p => embedded.some(x => x.id === p.id)), { stat });
                    const candidate = enrichment.candidate(plan.prepared, plan.proposals, embedded, { covers });
                    for (const u of plan.proposals.filter(u => embedded.some(p => p.id === u.id))) {
                        const fresh = candidate.state.groups.find(g => g.id === u.groupId);
                        Object.assign(state.groups.find(g => g.id === u.groupId), fresh);
                    }
                }
                check(); albumreview.verify(plan.albums, stat, albumPicks, { state, covers });
                organization.commitCandidate(plan.input, state, 'manual');
                searcher?.cache?.clear();
                // Invalidate the review without aborting the exclusive operation's ownership check.
                review = null;
                return { changes: picks.length, ...affectedGrouping(plan.input.state, state) };
            });
            enrichment.verify(plan.prepared, plan.proposals.filter(p => picks.some(x => x.id === p.id)), { stat });
            const candidate = enrichment.candidate(plan.prepared, plan.proposals, picks, { covers });
            organization.commitCandidate(plan.input, candidate.state, 'manual');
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
    const jobs = organization.store?.file ? new OrganizationJobs(path.join(path.dirname(organization.store.file), 'organization-jobs.json')) : null;
    let automatic = null, scheduled = null, task = Promise.resolve(), explicit = false, initial = false, followOn = false;
    const authorization = () => ({ version: 1, provider: String(settings.get('aiProvider') || ''),
        policy: 'metadata-only-v1', endpoint: digest((settings.get('aiServers') || {})[settings.get('aiProvider')] || '') });
    const authorized = () => JSON.stringify(settings.get('organizationAuthorization')) === JSON.stringify(authorization());
    const hasPendingWork = () => !!jobs && (jobs.doc.requests.length > 0 || !!jobs.doc.candidate || jobs.doc.work.some(w => w.outcome === 'pending'));
    const canDiscardPending = () => !!jobs && !jobs.error && !jobs.doc.setup && !automatic && !scheduled && !busy && !review && !setupOwner && hasPendingWork();
    const status = ({ exceptions = false } = {}) => ({ ...(jobs?.snapshot(exceptions) || { state: 'idle', pending: 0 }), tagging: taggingStatus(),
        canDiscardPending: canDiscardPending(),
        ...(jobs?.doc.reason === 'invalid-response' ? { retryNotice: 'Some AI replies were unreadable. Readable results were saved; the other files stay pending. Explicit Retry may incur extra cost.' } : {}),
        ...(jobs?.doc.reason === 'request-unknown' || !automatic && jobs?.doc.requests.some(r => r.state === 'sent') ? { retryNotice: 'Request outcome unknown. Explicit Retry may incur extra cost.' } : {}) });
    const publish = () => { const snapshot = status(); statusTo(snapshot); if (setupOwner) { const key = jobs?.doc.work.find(w => w.outcome === 'pending')?.key; setupProgress?.({ ...snapshot, ...(key ? { key } : {}) }); } };
    const save = () => {
        try { jobs.save(); }
        catch (e) { jobs.error = e; jobs.doc.state = 'blocked'; jobs.doc.reason = 'store'; publish(); throw e; }
        publish();
    };
    const saveRequest = r => {
        try { jobs.saveRequest(r); }
        catch (e) { jobs.error = e; jobs.doc.state = 'blocked'; jobs.doc.reason = 'store'; publish(); throw e; }
    };
    const block = reason => { jobs.doc.state = 'blocked'; jobs.doc.reason = reason; save(); };
    const fingerprint = file => {
        let facts = null;
        if (file.path) { try { const s = stat(file.path); facts = [s.size, s.mtimeMs]; } catch { facts = 'unavailable'; } }
        return digest([file.id, file.kind, file.division, file.name, file.album, file.artist, file.track, file.disc, file.description, file.genre, file.tags, facts]);
    };
    const inputFingerprint = input => digest([input.inventoryFingerprint, input.files.map(f => [f.id, fingerprint(f)]).sort()]);
    // Rebuilding the tagged inventory for every file froze the app on each settings save, so an
    // unchanged organization (same document, same authorization, nothing to re-check) is skipped.
    let reconciledAt = '';
    function reconcile(all = false) {
        if (!jobs || jobs.error) return;
        const stamp = JSON.stringify([organization.doc?.revision ?? null, authorized(), jobs.doc.divisions || null, jobs.doc.setup?.inventory?.length ?? null]);
        if (!all && stamp === reconciledAt && !jobs.doc.work.some(w => w.outcome === 'unresolved')) return;
        reconciledAt = stamp;
        organization.hydrateInventory();
        // No baseline means no run ever started: today's files count as known, so launch never queues the old whole-library AI grouping.
        if (!all && !jobs.doc.baseline.length) { jobs.doc.baseline = [...organization.inventory.keys()]; save(); return; }
        const input = organization.proposalInput(jobs.doc.divisions || 'all', null, 'automatic');
        const baseline = new Set(jobs.doc.baseline);
        const setupKeys = jobs.doc.setup && new Set(jobs.doc.setup.inventory.map(i => i.key));
        const byKey = new Map(jobs.doc.work.map(w => [w.key, w]));
        const canAdd = all || authorized();
        for (const f of input.files) {
            if (setupKeys && !setupKeys.has(f.id)) continue;
            const w = byKey.get(f.id);
            // The fingerprint stats the file, so only compute it where it is used (8.7k stats froze the app).
            if (!w) {
                if (!canAdd || !(all || !baseline.has(f.id))) continue;
                const row = { key: f.id, fingerprint: fingerprint(f), outcome: 'pending', reason: null };
                jobs.doc.work.push(row); byKey.set(f.id, row);
            }
            else if (w.outcome === 'unresolved') {
                const fp = fingerprint(f);
                if (w.fingerprint !== fp) Object.assign(w, { fingerprint: fp, outcome: 'pending', reason: null });
            }
        }
        save();
    }
    function enqueue(keys) {
        if (!Array.isArray(keys) || keys.length > 200000 || !keys.every(keyOK)) throw new Error('Invalid organization asset keys');
        if (!jobs || jobs.error) return status();
        if (setupOwner) return status();
        organization.hydrateInventory();
        const input = organization.proposalInput(jobs.doc.divisions || 'all', null, 'automatic');
        const files = new Map(input.files.map(f => [f.id, f]));
        const queued = new Set(jobs.doc.work.map(w => w.key));
        for (const key of new Set(keys)) if ((!jobs.doc.divisions || files.has(key)) && !queued.has(key)) {
            jobs.doc.work.push({ key, fingerprint: files.has(key) ? fingerprint(files.get(key)) : digest(key), outcome: 'pending', reason: null });
            if (automatic) followOn = true;
        }
        save(); drain(); return status();
    }
    function pause(held = false) {
        automatic?.abort();
        if (scheduled) { clearImmediate(scheduled); scheduled = null; }
        if (!jobs || jobs.error) return status();
        jobs.doc.state = 'paused'; jobs.doc.reason = 'paused';
        if (held) {
            for (const w of jobs.doc.work) if (w.outcome === 'pending' || jobs.doc.undoKeys.includes(w.key)) { w.outcome = 'held'; w.reason = 'paused'; }
            jobs.doc.candidate = null;
        }
        save(); return status();
    }
    organization.onBeforeUndo = () => pause(true);
    const invalidate = () => { if (automatic) { automatic.abort(); block('conflict'); } cancel(); };
    const settlement = r => {
        if (r.settled) return;
        const settled = settings.get('organizationSpendSettlements') || [];
        if (!settled.includes(r.id) && r.usage && (r.usage.input || r.usage.output)) {
            const l = spend.ledger();
            settings.update({ aiSpend: { month: l.month, input: l.input + r.usage.input, output: l.output + r.usage.output, calls: l.calls + 1 },
                organizationSpendSettlements: [...settled, r.id] });
        }
        r.settled = true; saveRequest(r);
    };
    const checkpointClient = (token, inputHash) => {
        const c = new ai.AiClient(ai.connection(settings), null, log);
        return { conn: c.conn, ask: async (text, image, n, options = {}) => {
            const id = digest([text, image, n, ai.connection(settings), authorization(), inputHash]);
            let r = jobs.doc.requests.find(r => r.id === id);
            if (r?.state === 'answered') { settlement(r); options.onResponse?.(r.facts || { finish: 'unknown' }); return r.answer; }
            if (r) { block('request-unknown'); throw new Error('Request outcome unknown. Explicit Retry may incur extra cost.'); }
            if (token.signal.aborted) throw new Error('Organization paused');
            if (!authorized() || setupOwner && !setupAuthorized?.()) { block('authorization'); throw new Error('Organization authorization changed'); }
            if (spend.over()) { block('budget'); throw budgetError(); }
            r = { id, state: 'sent', settled: false }; jobs.doc.requests.push(r); saveRequest(r);
            let usage = { input: 0, output: 0 }, facts = { finish: 'unknown' };
            c.onUsage = u => { usage = { input: u.input || 0, output: u.output || 0 }; };
            let answer;
            try { answer = await c.ask(text, image, n, { ...options, signal: token.signal, onResponse: f => { facts = { finish: f.finish || 'unknown' }; if (f.usage) usage = { input: f.usage.input || 0, output: f.usage.output || 0 }; } }); }
            catch (e) { if (jobs.doc.state !== 'paused') block('request-unknown'); throw e; }
            Object.assign(r, { state: 'answered', answer, usage, facts }); saveRequest(r); settlement(r);
            options.onResponse?.(facts);
            return answer;
        } };
    };
    const acknowledge = (keys, changed) => {
        const input = organization.proposalInput('all', { assetKeys: keys }, 'automatic');
        const keySet = new Set(keys), changedSet = new Set(changed), byId = new Map(input.files.map(f => [f.id, f]));
        for (const w of jobs.doc.work.filter(w => keySet.has(w.key))) {
            const f = byId.get(w.key);
            w.outcome = changedSet.has(w.key) ? 'changed' : f && (f.groupId || ['manual', 'legacy'].includes(f.groupOrigin) || f.excluded.length) ? 'unchanged' : 'unresolved';
            w.reason = w.outcome === 'unresolved' ? 'uncertain' : null;
            if (f) w.fingerprint = fingerprint(f);
        }
        jobs.doc.candidate = null; jobs.doc.requests = [];
        // Settings and spend settlement IDs are written atomically; prune only after journal acknowledgment.
        save(); settings.update({ organizationSpendSettlements: [] });
    };
    const enrichInput = async (input, check) => {
        input.inspectionFailures = [];
        if (readMetadata) for (const f of input.files.filter(f => f.kind === 'audio' && f.path && !f.album)) {
            const meta = await readMetadata(f.path).catch(() => { input.inspectionFailures.push(f.id); return null; }); check();
            if (meta) Object.assign(f, { album: meta.album || f.album, artist: meta.album_artist || meta.artist || f.artist, track: meta.track || f.track, disc: meta.disc || f.disc });
        }
    };
    async function recoverCandidate(check) {
        const c = jobs.doc.candidate;
        if (!c) return false;
        const doc = organization.current();
        if (doc.revision === c.revision + 1 && digest(withoutPaths(doc.state)) === c.digest) {
            jobs.doc.undoRevision = doc.revision; jobs.doc.undoKeys = c.changed; acknowledge(c.keys, c.changed); return true;
        }
        if (doc.revision !== c.revision) { block('conflict'); return true; }
        const input = organization.proposalInput('all', { assetKeys: c.keys }, 'automatic');
        await enrichInput(input, check); check();
        if (inputFingerprint(input) !== c.input) { block('conflict'); return true; }
        // Candidate passed the compiler before journaling; commitCandidate rechecks revision and inventory.
        const docAssets = new Map(doc.state.assets.map(a => [a.key, a]));
        const state = { ...c.state, assets: c.state.assets.map(a => ({ ...a, ...(docAssets.get(a.key)?.path ? { path: docAssets.get(a.key).path } : {}) })) };
        check();
        if (!authorized() || setupOwner && !setupAuthorized?.()) { block('authorization'); return true; }
        organization.commitCandidate(input, state, 'ai');
        jobs.doc.undoRevision = c.revision + 1; jobs.doc.undoKeys = c.changed; acknowledge(c.keys, c.changed); return true;
    }
    async function execute() {
        const token = new AbortController(); automatic = token;
        const check = () => { if (token.signal.aborted || jobs.doc.state === 'paused') throw new Error('Organization paused'); };
        try {
            await refreshInventory(); check();
            if (initial) { organization.hydrateInventory(); jobs.doc.baseline = [...organization.inventory.keys()]; }
            reconcile(initial); initial = false;
            if (!authorized()) { block('authorization'); return; }
            if (jobs.doc.setup) {
                if (!setupOwner || setupOwner !== jobs.doc.setup.owner || !setupAuthorized?.()) { block('authorization'); return; }
                const expected = new Map(jobs.doc.setup.inventory.map(i => [i.key, i.fingerprint]));
                const files = new Map(organization.proposalInput(jobs.doc.divisions, null, 'automatic').files.map(f => [f.id, f]));
                for (const w of jobs.doc.work.filter(w => w.outcome === 'pending')) {
                    const f = files.get(w.key);
                    if (f && fingerprint(f) !== expected.get(w.key)) { block('conflict'); return; }
                }
            }
            if (await recoverCandidate(check)) {
                jobs.doc.phase = 'complete';
                if (jobs.doc.state !== 'blocked') { jobs.doc.state = jobs.doc.work.some(w => ['pending', 'held', 'failed', 'unresolved'].includes(w.outcome)) ? 'partial' : 'completed'; followOn = jobs.doc.work.some(w => w.outcome === 'pending'); }
                save(); return;
            }
            if (jobs.doc.requests.some(r => r.state === 'sent')) { block('request-unknown'); return; }
            const pending = jobs.doc.work.filter(w => w.outcome === 'pending');
            if (!pending.length) {
                if (!jobs.doc.work.length) { jobs.doc.state = 'completed'; jobs.doc.phase = 'complete'; save(); }
                return;
            }
            const available = pending.filter(w => {
                const a = organization.inventory.get(w.key);
                if (!a) { w.reason = 'unavailable'; return false; }
                const file = a.path || a.localFile;
                try { const found = !file || stat(file).isFile?.() !== false; w.reason = found ? null : 'unavailable'; return found; }
                catch { w.reason = 'unavailable'; return false; }
            });
            if (!available.length) { block('unavailable'); return; }
            jobs.doc.runId = jobs.doc.runId || randomUUID(); jobs.doc.state = 'running'; jobs.doc.phase = 'preparation'; jobs.doc.reason = null; save();
            const input = organization.proposalInput('all', { assetKeys: available.map(w => w.key) }, 'automatic');
            await enrichInput(input, check);
            const fingerprintBefore = inputFingerprint(input);
            const { moves, rest } = siblingMoves(input.state, organization.inventory, [...input.keys]);
            const placedBy = new Map(input.state.placements.map(p => [p.assetKey, p]));
            const siblings = moves.map(m => ({ id: randomUUID(), create: [], changes: [{ kind: 'placement', id: m.key, field: 'groupId', before: placedBy.get(m.key).groupId.value, after: m.groupId }], evidence: [m.key], affected: [m.key] }));
            let proposals = [];
            let blockedReason = null;
            const unread = new Set();
            if (rest.length) {
                if (!settings.get('aiProvider')) blockedReason = 'provider';
                else if (spend.over()) blockedReason = 'budget';
                else {
                    jobs.doc.phase = 'grouping'; save();
                    const restSet = new Set(rest);
                    const scoped = { ...input, keys: restSet, files: input.files.filter(f => restSet.has(f.id)) };
                    const reviewed = await proposeOrganization(checkpointClient(token, fingerprintBefore), scoped, { signal: token.signal, examples: setupOptions?.useFixes === false ? [] : organization.fixes.recent(20), depth: setupOptions?.depth, notes: [setupOptions?.rules, setupOptions?.notes].filter(Boolean).join('\n'), onProgress: progressTo });
                    check();
                    // Unreadable batches keep only their own files pending; the readable ones are applied.
                    for (const k of reviewed.coverage?.failedKeys || []) unread.add(k);
                    if (unread.size) blockedReason = 'invalid-response';
                    proposals = automaticProposals(reviewed, scoped, setupOptions);
                }
            }
            check();
            if (jobs.doc.state === 'blocked') return;
            const kept = [...siblings, ...proposals];
            const candidate = organization.candidate(input, kept, kept.map(p => ({ id: p.id })), { mode: 'organize' });
            // New downloads: a sibling rule is strong evidence, an AI placement is a guess the user can check.
            const placed = new Map([...moves.map(m => [m.key, { level: 'high', reasons: ['sibling'] }]),
                ...proposals.flatMap(p => p.changes.filter(c => c.kind === 'placement' && c.field === 'groupId').map(c => [c.id, { level: 'medium', reasons: ['ai'] }]))]);
            for (const pl of candidate.state.placements) if (placed.has(pl.assetKey)) pl.evidence = placed.get(pl.assetKey);
            check();
            // Hydration can change while a model is running; compare fresh factual evidence as well as revisions.
            const fresh = organization.proposalInput('all', { assetKeys: [...input.keys] }, 'automatic');
            await enrichInput(fresh, check); check();
            if (inputFingerprint(fresh) !== fingerprintBefore || fresh.revision !== input.revision) { block('conflict'); return; }
            if (!authorized() || setupOwner && !setupAuthorized?.()) { block('authorization'); return; }
            const changed = changedKeys(input, candidate.state);
            if (JSON.stringify(candidate.state) !== JSON.stringify(input.state)) {
                const checkpoint = withoutPaths(candidate.state);
                jobs.doc.phase = 'commit'; jobs.doc.candidate = { revision: input.revision, input: fingerprintBefore, state: checkpoint, digest: digest(checkpoint), keys: [...input.keys], changed }; save();
                check();
                const result = organization.commitCandidate(input, candidate.state, 'ai');
                jobs.doc.undoRevision = result.revision; jobs.doc.undoKeys = changed; searcher?.cache?.clear();
            }
            acknowledge([...input.keys].filter(k => !unread.has(k)), changed);
            for (const w of jobs.doc.work) if (w.outcome === 'unresolved' && input.inspectionFailures.includes(w.key)) w.reason = 'inspection';
            if (blockedReason) { for (const w of available.filter(w => !changed.includes(w.key) && (!unread.size || unread.has(w.key)))) { w.outcome = 'pending'; w.reason = blockedReason; } }
            jobs.doc.phase = 'complete';
            jobs.doc.state = blockedReason ? 'blocked' : jobs.doc.work.some(w => ['pending', 'unresolved', 'failed'].includes(w.outcome)) ? 'partial' : 'completed';
            jobs.doc.reason = blockedReason || (jobs.doc.work.some(w => w.outcome === 'pending' && w.reason === 'unavailable') ? 'unavailable' : null); save();
        } catch (e) {
            if (!jobs.error && jobs.doc.state !== 'paused' && !['conflict', 'budget', 'authorization'].includes(jobs.doc.reason)) {
                block(jobs.doc.requests.some(r => r.state === 'sent') ? 'request-unknown' : /revision|inventory/.test(e.message) ? 'conflict' : /unreadable|Invalid organization proposal: model response/i.test(e.message) ? 'invalid-response' : /AI|key|model/.test(e.message) ? 'provider' : 'invalid-response');
            }
            log?.info?.('autofile', e.message);
        } finally { automatic = null; explicit = false; publish(); if (followOn) { followOn = false; drain(); } }
    }
    function drain() {
        if (!jobs || jobs.error || scheduled || automatic || busy || review || setupOwner && !explicit || jobs.doc.setup && !setupOwner || jobs.doc.state === 'paused' || jobs.doc.state === 'blocked'
            || !explicit && settings.get('autoFileNew') === false || !explicit && !jobs.doc.work.some(w => w.outcome === 'pending') && !jobs.doc.candidate) return;
        scheduled = setImmediate(() => { scheduled = null; task = execute(); });
    }
    // Improve with AI: one bounded pass over what folder evidence left undecided, applied without a review screen
    // under the automatic safety rules. New groups get medium evidence, so they show Needs a look; Undo organize reverts the run.
    async function leftovers({ estimate = false } = {}) {
        if (automatic || scheduled || busy || review) throw new Error('Organize is already running.');
        if (!settings.get('aiProvider')) throw new Error('Connect an AI first using AI connections at the bottom of Settings → AI.');
        busy = true;
        const token = new AbortController();
        stopped = false;
        try {
            await refreshInventory();
            const input = organization.proposalInput('all', null, 'leftovers');
            if (estimate) return { ...leftoverEstimate(input), sent: WHAT_IS_SENT };
            needBudget();
            await enrichInput(input, () => throwIfCancelled(token.signal));
            const proposals = await proposeLeftovers(client(token), input, { signal: token.signal, onProgress: progressTo, trace });
            const safe = automaticProposals(proposals, input, { leftovers: true });
            const kept = [...await compatibleProposals(input, safe, true, token.signal)];
            const unsafe = proposals.length - kept.length;
            for (const p of proposals) if (!kept.includes(p)) trace('organize.skip', { division: p.division, why: 'unsafe', name: String(p.name || 'row').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60) });
            const done = { requests: proposals.coverage.calls, applied: kept.length, skipped: unsafe + proposals.coverage.skippedWhy.unsure + proposals.coverage.skippedWhy.invalid,
                skippedBy: { ...proposals.coverage.reasons, unsafe } };
            if (!kept.length) return done;
            const candidate = organization.candidate(input, kept, kept.map(p => ({ id: p.id })), { mode: 'organize' });
            const made = new Set(kept.flatMap(p => p.create.filter(c => c.kind === 'group').map(c => c.id)));
            // Franchises the AI made or extended (children it added) need a look; so do its new sets.
            const parents = new Set(candidate.state.groups.filter(g => g.role === 'set' && g.parent?.value && g.parent.origin === 'ai'
                && input.state.groups.find(x => x.id === g.id)?.parent?.value !== g.parent.value).map(g => g.parent.value));
            for (const g of candidate.state.groups) if (made.has(g.id) || parents.has(g.id)) {
                g.metadata = { value: { ...(g.metadata?.value || {}), evidence: { level: 'medium', reasons: [g.role === 'umbrella' ? 'ai-franchise' : 'ai'] } }, origin: 'ai' };
            }
            organization.runSnapshot(randomUUID()); // Undo organize goes back to before this run
            const committed = organization.commitCandidate(input, candidate.state, 'ai');
            searcher?.cache?.clear();
            return { ...done, ...affectedGrouping(input.state, committed?.state || candidate.state) };
        } catch (error) { throw stopped ? budgetError() : error; }
        finally { busy = false; drain(); }
    }
    function start({ retry = false, restart = false, divisions, setup, mode, estimate } = {}) {
        if (mode === 'leftovers') return leftovers({ estimate });
        if (setupOwner && setup?.owner !== setupOwner) throw new Error('Library setup owns organization.');
        if (divisions !== undefined && !divisionsOK(divisions)) throw new Error('Invalid organization divisions');
        if (!jobs || jobs.error) return status();
        if (automatic || busy || review) return status();
        if (setup) {
            if (setup.owner !== setupOwner || restart) throw new Error('Invalid Library setup owner');
            setupAuthorized = setup.authorized;
            setupProgress = setup.progressTo;
            setupOptions = setup.options?.organisation;
            if (jobs.doc.setup?.owner !== setup.owner || jobs.doc.runId !== (setup.executionId || setup.owner)) {
                if (jobs.doc.requests.length || jobs.doc.candidate || jobs.doc.work.some(w => w.outcome === 'pending')) {
                    block(jobs.doc.requests.some(r => r.state === 'sent') ? 'request-unknown' : 'conflict'); return status();
                }
                Object.assign(jobs.doc, { runId: setup.executionId || setup.owner, baseline: [], work: [], requests: [], candidate: null,
                    setup: { owner: setup.owner, inventory: setup.inventory }, undoRevision: null, undoKeys: [] });
            }
        } else delete jobs.doc.setup;
        if (restart) {
            if (!settings.get('aiProvider')) throw new Error('Connect an AI before organizing from scratch.');
            if (spend.over()) throw budgetError();
            const input = organization.proposalInput(divisions || 'all', null, 'automatic');
            const state = clearScope(input.state, input, { mode: 'rebuild', includeProtected: true });
            // A full restart releases album membership too; accepted album metadata stays on its owner.
            for (const p of state.placements) if (input.keys.has(p.assetKey)) {
                p.groupId = { value: null, origin: 'ai' };
                delete p.section;
                delete p.order;
            }
            const reset = JSON.stringify(state) !== JSON.stringify(input.state) ? organization.commitCandidate(input, state, 'manual') : null;
            Object.assign(jobs.doc, { runId: randomUUID(), baseline: [], work: [], requests: [], candidate: null,
                undoRevision: reset?.revision ?? null, undoKeys: reset ? [...input.keys] : [] });
            retry = false;
        }
        if (restart || !retry) {
            if (divisions) jobs.doc.divisions = [...divisions];
            else delete jobs.doc.divisions;
        }
        settings.update({ organizationAuthorization: authorization() });
        if (!jobs.doc.baseline.length) { organization.hydrateInventory(); jobs.doc.baseline = [...organization.inventory.keys()]; }
        if (retry) {
            if (jobs.doc.reason === 'invalid-response') {
                for (const r of jobs.doc.requests) if (r.state === 'answered') settlement(r);
                jobs.doc.requests = [];
            }
            if (jobs.doc.reason === 'conflict') jobs.doc.candidate = null;
            jobs.doc.requests = jobs.doc.requests.filter(r => r.state !== 'sent');
            for (const w of jobs.doc.work) if (['held', 'failed', 'unresolved'].includes(w.outcome)) { w.outcome = 'pending'; w.reason = null; }
        }
        jobs.doc.state = 'idle'; jobs.doc.reason = null; explicit = true; initial = setup ? !jobs.doc.work.length : !retry;
        save(); drain(); return status();
    }
    async function whenIdle() { do { if (scheduled) await new Promise(resolve => setImmediate(resolve)); await task; } while (scheduled || automatic); return status(); }
    async function autoFile(keys) { enqueue(keys); if (jobs?.doc.state === 'paused' || busy || review || settings.get('autoFileNew') === false) return { queued: true }; await whenIdle();
        const doc = organization.current(); return { filed: (jobs?.doc.work || []).filter(w => keys.includes(w.key) && w.outcome === 'changed').map(w => {
            const id = doc.state.placements.find(p => p.assetKey === w.key)?.groupId.value;
            return { key: w.key, label: doc.state.groups.find(g => g.id === id)?.label.value || '' };
        }), left: keys.filter(k => jobs?.doc.work.find(w => w.key === k)?.outcome !== 'changed').length }; }
    const stopHere = () => {
        if (!devEnabled() || !busy || !canStop || !controller || controller.signal.aborted) return false;
        stopRequested = true;
        return true;
    };
    const assertSetupReady = owner => {
        if (automatic || scheduled || busy || review || setupOwner && setupOwner !== owner) throw new Error('Organization is already running.');
        if (!jobs?.doc.setup && hasPendingWork()) throw new Error('Discard the unfinished organizer run before starting Library Setup.');
    };
    return { preview, refine, apply, stopHere, assertSetupReady, discardPending: () => {
        if (!canDiscardPending()) throw new Error('No unfinished organizer run is available to discard.');
        for (const request of jobs.doc.requests) if (request.state === 'answered') settlement(request);
        const { undoRevision, undoKeys } = jobs.doc;
        jobs.doc = { version: 1, runId: '', state: 'idle', phase: 'idle', reason: null, baseline: [], work: [], requests: [], candidate: null, undoRevision, undoKeys };
        save();
    }, cancel: () => {
            if (automatic || scheduled) pause(); cancel(); drain();
            // A blocked job has no live run to stop; Cancel drops it so Recover does not come back. Undo of earlier changes stays.
            if (jobs && jobs.doc.state === 'blocked' && jobs.doc.reason !== 'store') { const { undoRevision, undoKeys } = jobs.doc; jobs.doc = { version: 1, runId: '', state: 'idle', phase: 'idle', reason: null, baseline: [], work: [], requests: [], candidate: null, undoRevision, undoKeys }; save(); }
        }, autoFile, start, status, enqueue, pause, whenIdle, invalidate,
        setupInventory: (divisions, pool) => {
            organization.hydrateInventory();
            const roots = require('./librarysetup').registeredRoots(settings);
            if (pool?.roots?.some(id => !roots.some(r => r.id === id))) throw new Error('Invalid Library setup registered root');
            const selected = pool ? roots.filter(r => pool.roots.includes(r.id)) : null;
            // Setup info asks once per division and root in one burst; the shared file list is built once per burst.
            const stamp = JSON.stringify([divisions, organization.current()?.revision, settings.get('folderTypes') || {}, settings.get('localFolders') || [], settings.get('scanExclude') || []]);
            if (setupFiles?.stamp !== stamp || Date.now() - setupFiles.at > 2000) {
                const fitsType = require('./sources/folders').typeAllows(settings);
                setupFiles = { stamp, at: Date.now(), files: organization.proposalInput(divisions, null, 'automatic').files.filter(fitsType) };
            }
            return setupFiles.files.filter(f => !selected || selected.some(r => {
                const relative = path.relative(r.path, f.path || '');
                return !!f.path && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
            })).map(f => ({ key: f.id, fingerprint: fingerprint(f), filename: path.basename(f.path || f.name || '').replace(/[\\/\x00-\x1f]/g, '').slice(0, 256) }));
        },
        setupClaim: owner => {
            assertSetupReady(owner);
            // An earlier setup run's leftover job cannot be resumed once a new setup replaces that run; drop it like a cancelled blocked job. Undo stays.
            if (jobs && jobs.doc.setup && jobs.doc.setup.owner !== owner) { const { undoRevision, undoKeys } = jobs.doc; jobs.doc = { version: 1, runId: '', state: 'idle', phase: 'idle', reason: null, baseline: [], work: [], requests: [], candidate: null, undoRevision, undoKeys }; save(); }
            setupOwner = owner;
        },
        setupRelease: (owner, { cancelled = false } = {}) => {
            if (setupOwner !== owner) return;
            setupOwner = null; setupAuthorized = null; setupProgress = null; setupOptions = null;
            if (jobs?.doc.setup?.owner === owner) {
                if (cancelled) {
                    for (const w of jobs.doc.work) if (w.outcome === 'pending') { w.outcome = 'held'; w.reason = 'paused'; }
                } else delete jobs.doc.setup;
                save();
            }
        },
        setupStatus: (owner, executionId = owner) => jobs?.doc.setup?.owner === owner && jobs.doc.runId === executionId ? status() : null,
        wake: async () => { if (!jobs || jobs.error) return status(); await refreshInventory(); reconcile(); if (jobs.doc.state === 'blocked' && !['request-unknown', 'conflict'].includes(jobs.doc.reason)) { jobs.doc.state = 'idle'; jobs.doc.reason = null; save(); } drain(); return status(); },
        prepareAlbumCandidates: (input, { signal, check } = {}) => prepareAlbumCandidates(input, { readMetadata, inspectAudio, lookup: lookupReleases, stat, signal, check }) };
}

module.exports = { createOrganizeRun, changedKeys };
