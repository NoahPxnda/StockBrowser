const fs = require('node:fs');
const path = require('node:path');
const { OrganizationStore } = require('./organizationstore');
const { validateState } = require('./organization');
const { digest, keyOK } = require('./organizationjobs');
const enrichment = require('./enrichment');
const { prepareAlbumCandidates } = require('./albumcandidates');
const albumreview = require('./albumreview');

const done = r => ['changed', 'unchanged', 'unmatched', 'review'].includes(r?.outcome);
const norm = value => String(value || '').normalize('NFKC').trim().toLowerCase();

// Execution evidence belongs to setup, never to placements or the user's settings export.
function createMusicDetailsAdapter({ file, organization, readMetadata, inspectAudio, lookupReleases, covers }) {
    const store = new OrganizationStore(file);
    let journal;
    function load(runId) {
        try {
            let saved;
            try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); }
            catch (error) { if (error.code !== 'ENOENT') throw error; }
            if (saved !== undefined && (!saved || saved.version !== 1 || Object.keys(saved).length !== 4
                || Object.keys(saved).some(k => !['version', 'runId', 'records', 'pending'].includes(k))
                || typeof saved.runId !== 'string' || saved.runId.length > 80 || !Array.isArray(saved.records)
                || new Set(saved.records.map(r => r?.id)).size !== saved.records.length
                || saved.records.length > 200000 || saved.records.some(r => !r || typeof r.id !== 'string'
                    || !/^[a-f0-9]{64}$/.test(r.fingerprint) || !Array.isArray(r.keys) || r.keys.length > 200000
                    || !r.keys.every(keyOK) || new Set(r.keys).size !== r.keys.length
                    || !['pending', 'changed', 'unchanged', 'unmatched', 'review', 'failed'].includes(r.outcome)))) {
                throw new Error('Invalid music details journal');
            }
            if (saved?.pending) {
                validateState(saved.pending.state);
                if (digest(saved.pending.state) !== saved.pending.digest) throw new Error('Invalid details commit');
            }
            journal = saved?.runId === runId ? saved : { version: 1, runId, records: [], pending: null };
        } catch (error) { error.reason = 'store'; throw error; }
    }
    const save = () => { try { store.write(journal); } catch (error) { error.reason = 'store'; throw error; } };
    function input(ctx) {
        const value = organization.proposalInput('music', null, 'automatic');
        const selected = new Set(ctx.inventory.map(i => i.key));
        value.keys = new Set([...value.keys].filter(key => selected.has(key)));
        return value;
    }
    async function targets(value, metadataCache, check) {
        const result = [], grouped = new Set();
        for (const group of value.state.groups.filter(g => g.division === 'music' && g.role === 'set')) {
            const keys = value.state.placements.filter(p => p.groupId.value === group.id).map(p => p.assetKey).sort();
            if (!keys.some(k => value.keys.has(k))) continue;
            keys.forEach(k => grouped.add(k));
            result.push({ id: group.id, group, keys, partial: keys.some(k => !value.keys.has(k)) });
        }
        const loose = new Map();
        for (const asset of value.state.assets.filter(a => value.keys.has(a.key) && !grouped.has(a.key))) {
            check();
            let facts; try { const s = fs.statSync(asset.path); facts = [s.size, s.mtimeMs]; } catch { facts = null; }
            const token = digest([asset.key, facts]);
            if (!metadataCache.has(token)) metadataCache.set(token, await readMetadata(asset.path));
            check();
            const meta = metadataCache.get(token);
            const collection = meta?.album && meta?.album_artist
                ? digest([path.dirname(asset.path), norm(meta.album), norm(meta.album_artist)]) : asset.key;
            if (!loose.has(collection)) loose.set(collection, []);
            loose.get(collection).push(asset.key);
        }
        for (const keys of loose.values()) result.push({ id: `loose:${digest(keys.sort())}`, keys });
        return result.sort((a, b) => a.id.localeCompare(b.id));
    }
    function fingerprint(value, target) {
        const assets = new Map(value.state.assets.map(a => [a.key, a]));
        const group = value.state.groups.find(g => g.id === target.id);
        return digest([group || null, value.state.groups.find(g => g.id === group?.parent?.value)?.label, target.keys.map(key => {
            const asset = assets.get(key);
            let stat; try { const s = fs.statSync(asset?.path); stat = [s.size, s.mtimeMs]; } catch { stat = null; }
            return [asset, value.state.placements.find(p => p.assetKey === key), stat];
        }), covers?.manual(target.id), value.state.groups.flatMap(g => g.albumRejections?.value || [])
            .filter(r => r.memberHash === enrichment.memberHash(target.keys))]);
    }
    function record(value) {
        const at = journal.records.findIndex(r => r.id === value.id);
        if (at < 0) journal.records.push(value); else journal.records[at] = value;
    }
    function reconcile(ctx) {
        const pending = journal.pending;
        if (!pending) return;
        const now = organization.current();
        if (digest(now.state) !== pending.digest) {
            if (now.revision !== pending.revision || digest(now.state) !== pending.before) throw new Error('Details revision conflict');
            if (fingerprint(input(ctx), { id: pending.record.id, keys: pending.record.keys }) !== pending.fingerprint) throw new Error('Details media conflict');
            organization.commitCandidate(pending.input, pending.state, 'ai');
        }
        record(pending.record); journal.pending = null; save();
    }
    async function run(ctx) {
        const check = () => { if (ctx.signal.aborted || !ctx.authorized()) throw new Error('Details paused'); };
        let total = 0;
        const counts = () => {
            const rows = journal?.records || [], processed = rows.filter(r => r.outcome !== 'pending').length;
            return { total, processed: Math.min(total, processed), exceptions: Math.min(total, rows.filter(r => ['review', 'unmatched', 'failed'].includes(r.outcome)).length) };
        };
        try {
            load(ctx.runId); check(); reconcile(ctx);
            if (!ctx.divisions.includes('music')) return { state: 'completed', total: 0, processed: 0, exceptions: 0 };
            const metadataCache = new Map();
            const list = await targets(input(ctx), metadataCache, check); total = list.length;
            journal.records = journal.records.filter(r => list.some(t => t.id === r.id));
            for (const target of list) {
                check();
                const current = input(ctx), fresh = (await targets(current, metadataCache, check)).find(t => t.id === target.id);
                if (!fresh || digest(fresh.keys) !== digest(target.keys)) throw new Error('Details membership conflict');
                const fp = fingerprint(current, fresh), previous = journal.records.find(r => r.id === target.id);
                if (previous?.fingerprint === fp && done(previous)) continue;
                const row = previous?.fingerprint === fp ? previous : { id: target.id, fingerprint: fp, outcome: 'pending', keys: target.keys, review: null, evidence: null };
                record(row); save(); ctx.checkpointTo(digest([ctx.runId, target.id, fp]));
                if (target.partial || target.keys.length > enrichment.LIMITS.MEMBERS) {
                    row.outcome = 'unmatched'; save(); ctx.progressTo(counts()); continue;
                }
                const scoped = { ...current, keys: new Set(target.keys) };
                let loose = false;
                if (!target.group) {
                    loose = true;
                    const metas = [];
                    for (const key of target.keys) {
                        check(); metas.push(await readMetadata(current.state.assets.find(a => a.key === key).path));
                    }
                    check();
                    const first = metas[0];
                    if (!first?.album || !first?.album_artist || !metas.every(m => norm(m?.album) === norm(first.album) && norm(m?.album_artist) === norm(first.album_artist))) {
                        row.outcome = 'unmatched'; save(); ctx.progressTo(counts()); continue;
                    }
                    scoped.state = structuredClone(current.state);
                    scoped.state.groups.push({ id: target.id, role: 'set', division: 'music', label: { value: first.album, origin: 'source' } });
                    for (const p of scoped.state.placements.filter(p => scoped.keys.has(p.assetKey))) p.groupId = { value: target.id, origin: 'source' };
                }
                const prepared = await enrichment.prepare(organization, { readMetadata, scopedInput: scoped, check, covers: null });
                check();
                for (const c of prepared.candidates) {
                    const group = scoped.state.groups.find(g => g.id === c.groupId);
                    const oldMembership = group.enrichment && group.enrichment.value.memberHash !== enrichment.memberHash(c.keys);
                    c.fields = c.fields.filter(f => !oldMembership && !(f.field === 'title' && (group.albumIdentity || group.albumEdition
                        || scoped.state.groups.some(g => g.albumRejections?.value.some(r => r.kind === 'label'
                            && r.memberHash === enrichment.memberHash(c.keys) && r.target.label === f.after)))));
                }
                row.embedded = prepared.candidates.map(c => ({ groupId: c.groupId, found: c.found, keys: c.keys }));
                const units = prepared.candidates.map(c => ({ id: c.groupId, groupId: c.groupId, fields: c.fields }));
                if (!row.evidence) {
                    row.evidence = await prepareAlbumCandidates(scoped, { readMetadata, inspectAudio, lookup: lookupReleases, check, signal: ctx.signal });
                    check(); save(); // A completed catalog response is durable before any content commit.
                }
                if (!row.review) {
                    const review = await albumreview.prepare(scoped, row.evidence, { covers, check, signal: ctx.signal });
                    row.review = albumreview.display(review);
                    for (const unit of row.review) for (const c of unit.candidates) for (const art of c.artwork) art.thumb = null;
                    save();
                }
                const unavailable = row.evidence.outcomes.unavailable > 0 || row.evidence.collections.some(c => c.searchState !== 'completed');
                const hasReview = row.review.some(u => u.candidates.length);
                const changed = !loose && units.some(u => u.fields.length);
                row.outcome = unavailable ? 'failed' : hasReview ? 'review' : changed ? 'changed'
                    : prepared.outcomes.uncertain || loose ? 'unmatched' : 'unchanged';
                row.changed = !!previous?.changed || changed;
                // Identity, editions, partial membership and picture suitability retain explicit review consent.
                if (changed) {
                    enrichment.verify(prepared, units);
                    const candidate = enrichment.candidate(prepared, units, units.map(u => ({ id: u.id })), { automatic: true });
                    check();
                    const after = { ...current, state: candidate.state };
                    row.fingerprint = fingerprint(after, fresh);
                    journal.pending = { revision: current.revision, before: digest(current.state), fingerprint: fp, state: candidate.state,
                        digest: digest(candidate.state), input: { revision: current.revision, inventoryFingerprint: current.inventoryFingerprint }, record: row };
                    record({ ...row, outcome: 'pending', changed: !!previous?.changed });
                    save(); reconcile(ctx);
                } else {
                    if (fingerprint(input(ctx), fresh) !== fp) throw new Error('Details revision conflict');
                    save();
                }
                ctx.progressTo(counts());
                if (unavailable) {
                    row.evidence = null; row.review = null; save();
                    return { state: 'blocked', reason: 'unavailable', ...counts() };
                }
            }
            return { state: counts().exceptions ? 'completed-with-exceptions' : 'completed', ...counts() };
        } catch (error) {
            return { state: ctx.signal.aborted || !ctx.authorized() ? 'paused' : 'blocked',
                reason: /conflict|revision|changed/.test(error.message) ? 'conflict' : ctx.signal.aborted || !ctx.authorized() ? 'paused'
                    : error.reason || (/journal|commit|ENOENT|EACCES|EPERM|ENOSPC/.test(error.message) ? 'store' : 'unavailable'), ...counts() };
        }
    }
    return { info: () => ({ sent: 'Unanimous embedded music details are saved locally. Album query text goes to MusicBrainz; candidate artwork uses Cover Art Archive. No media upload or AI requests. Identity, editions and artwork remain optional review.', policy: 'music-details-v1' }),
        run, recover: run,
        outcomes: runId => {
            try { if (journal?.runId !== runId) load(runId); } catch { return null; }
            if (journal.runId !== runId) return null;
            const rows = journal.records;
            return Object.freeze({ changed: rows.filter(r => r.changed).length,
                unchanged: rows.filter(r => r.outcome === 'unchanged' && !r.changed).length,
                unmatched: rows.filter(r => r.outcome === 'unmatched').length,
                failed: rows.filter(r => r.outcome === 'failed').length, review: rows.filter(r => r.outcome === 'review').length });
        },
        results: () => journal ? structuredClone(journal.records) : [] };
}

module.exports = { createMusicDetailsAdapter };
