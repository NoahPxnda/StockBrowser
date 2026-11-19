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
        const members = new Map();
        for (const p of value.state.placements) if (p.groupId.value) {
            if (!members.has(p.groupId.value)) members.set(p.groupId.value, []);
            members.get(p.groupId.value).push(p.assetKey);
        }
        let scanned = 0;
        for (const group of value.state.groups.filter(g => g.division === 'music' && g.role === 'set')) {
            if (++scanned % 32 === 0) { await new Promise(setImmediate); check(); }
            const keys = (members.get(group.id) || []).sort();
            if (!keys.some(k => value.keys.has(k))) continue;
            keys.forEach(k => grouped.add(k));
            result.push({ id: group.id, group, keys, partial: keys.some(k => !value.keys.has(k)) });
        }
        const loose = new Map();
        for (const asset of value.state.assets.filter(a => value.keys.has(a.key) && !grouped.has(a.key))) {
            if (++scanned % 32 === 0) await new Promise(setImmediate);
            check();
            let facts; try { const s = fs.statSync(asset.path); facts = [s.size, s.mtimeMs]; } catch { facts = null; }
            const token = digest([asset.key, facts]);
            if (!metadataCache.has(token)) metadataCache.set(token, await readMetadata(asset.path));
            check();
            const meta = metadataCache.get(token);
            // Tracks without album and artist tags cannot match a release: skip them, they are not exceptions.
            if (!meta?.album || !meta?.album_artist) continue;
            const collection = digest([path.dirname(asset.path), norm(meta.album), norm(meta.album_artist)]);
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
                await new Promise(setImmediate);
                check();
                const current = input(ctx), fresh = (await targets(current, metadataCache, check)).find(t => t.id === target.id);
                if (!fresh || digest(fresh.keys) !== digest(target.keys)) throw new Error('Details membership conflict');
                const fp = fingerprint(current, fresh), previous = journal.records.find(r => r.id === target.id);
                if (previous?.fingerprint === fp && done(previous)) continue;
                const row = previous?.fingerprint === fp ? previous : { id: target.id, fingerprint: fp, outcome: 'pending', keys: target.keys, review: null, evidence: null };
                record(row); save(); ctx.checkpointTo(digest([ctx.runId, target.id, fp]));
                ctx.progressTo({ ...counts(), phase: 'details', key: target.keys[0] });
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
                    row.evidence = await prepareAlbumCandidates(scoped, { readMetadata, inspectAudio, lookup: ctx.options?.organisation?.onlineAlbums === false ? async () => ({ searchState: 'completed', releases: [] }) : lookupReleases, check, signal: ctx.signal });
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

// A strong catalog match (exact show, or exact film title and year) is high confidence and clears "Needs a look". Written with
// source origin so Undo organize still works; a group with any hand decision is never touched.
function raiseCatalogEvidence(organization, ids) {
    const wanted = new Set(ids.filter(Boolean));
    if (!wanted.size) return;
    try {
        organization.change(state => {
            for (const g of state.groups) {
                const level = g.metadata?.value?.evidence?.level;
                if (!wanted.has(g.id) || g.metadata.origin !== 'source' || g.label?.origin === 'manual' || !['medium', 'low'].includes(level)) continue;
                if (state.placements.some(p => p.groupId.value === g.id && p.groupId.origin === 'manual')) continue;
                g.metadata = { ...g.metadata, value: { ...g.metadata.value, evidence: { level: 'high', reasons: ['catalog'] } } };
            }
        }, undefined, 'source');
    } catch { /* confidence is optional; a stale revision leaves the flag for the next run */ }
}

// TV provider evidence is derived data, separate from manual organization decisions.
const { TvInfo, cleanShowName, ATTRIBUTION } = require('./tvinfo');
const { parseFilm } = require('./filminfo');
const { episodeNumber, seasonNumber } = require('./foldergroups');

function createTvDetailsAdapter({ file, organization, tv, covers }) {
    const store = new OrganizationStore(file);
    let journal = null;
    function load() {
        if (journal) return;
        let saved;
        try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); }
        catch (e) { if (e.code !== 'ENOENT') throw e; saved = { version: 1, runId: '', records: [], library: [] }; }
        if (saved?.version !== 1 || typeof saved.runId !== 'string' || !Array.isArray(saved.records) || saved.records.length > 200000
            || saved.records.some(r => !r || typeof r.id !== 'string' || !/^[a-f0-9]{64}$/.test(r.fingerprint)
                || !Array.isArray(r.keys) || r.keys.length > 200000 || !r.keys.every(keyOK)
                || !Array.isArray(r.assets) || r.assets.length > r.keys.length || !r.art || typeof r.art !== 'object' || Array.isArray(r.art)
                || Object.values(r.art).some(b => !require('./enrichmentcovers').BLOB.test(b))
                || r.assets.some(a => !a || !r.keys.includes(a.key) || !/^[a-f0-9]{64}$/.test(a.fingerprint) || !a.details || !a.source
                    || a.source.provider !== 'tvmaze' || !Number.isSafeInteger(a.source.showId) || !Number.isSafeInteger(a.source.episodeId))
                || !['pending', 'changed', 'unmatched', 'review', 'failed'].includes(r.outcome))) throw new Error('Invalid TV details journal');
        if (!Array.isArray(saved.library) || saved.library.length > 200000 || saved.library.some(r => !r || typeof r.id !== 'string' || !r.show || !r.art || !Array.isArray(r.assets) || r.assets.some(a => !a || !keyOK(a.key)))) throw new Error('Invalid TV details journal');
        journal = saved;
    }
    const save = () => store.write(journal);
    const index = state => ({ placements: new Map(state.placements.map(p => [p.assetKey, p])), groups: new Map(state.groups.map(g => [g.id, g])), assets: new Map(state.assets.map(a => [a.key, a])) });
    function facts(state, asset, view = index(state)) {
        const placement = view.placements.get(asset.key);
        const group = view.groups.get(placement?.groupId.value);
        const parent = view.groups.get(group?.parent?.value);
        let stat = null;
        try { const s = fs.statSync(asset.path); stat = [s.size, s.mtimeMs]; } catch { /* missing assets cannot use old evidence */ }
        return { fingerprint: digest([asset, placement, group, parent, stat]), group, parent, stat };
    }
    function targets(ctx) {
        const state = organization.current().state, selected = new Set(ctx.inventory.map(i => i.key)), result = new Map();
        const view = index(state);
        for (const asset of state.assets.filter(a => a.division === 'video' && selected.has(a.key))) {
            if (parseFilm(asset.path)) continue; // film targets belong to the film adapter
            const f = facts(state, asset, view), n = episodeNumber(asset.path);
            const base = path.basename(asset.path, path.extname(asset.path));
            const marked = /^(.*?)(?:\bS\d{1,3}[\s._-]?E\d{1,4}|\b\d{1,2}x\d{2,3}\b|\b(?:episode|ep)[\s._-]*\d+|(?<![\w\[(])e[\s._-]*\d{2,4}\b)/i.exec(base);
            // A season is explicit in the filename or a labelled ancestor, never inferred as Season 1.
            const season = n.season ?? seasonNumber(f.group?.label.value) ?? seasonNumber(path.basename(path.dirname(asset.path)));
            // Stock clips and other unlabelled video are not episodes: skip silently, never look them up.
            if (!marked && season === null) continue;
            const name = cleanShowName(marked?.[1] || f.parent?.label.value || f.group?.label.value || '');
            const id = norm(name) || `unknown:${asset.key}`;
            if (!result.has(id)) result.set(id, { id, name, assets: [] });
            result.get(id).assets.push({ key: asset.key, path: asset.path, fingerprint: f.fingerprint, groupId: f.group?.id || null,
                season, number: n.episode, present: !!f.stat });
        }
        return [...result.values()].map(t => ({ ...t, keys: t.assets.map(a => a.key).sort(), fingerprint: digest(t.assets) })).sort((a, b) => a.id.localeCompare(b.id));
    }
    const counts = () => ({ total: journal.records.length, processed: journal.records.filter(r => r.outcome !== 'pending').length,
        exceptions: journal.records.filter(r => r.outcome !== 'pending' && (['unmatched', 'review', 'failed'].includes(r.outcome) || r.unknown > 0)).length });
    async function run(ctx) {
        const check = () => { ctx.signal.throwIfAborted(); if (!ctx.authorized()) throw new Error('Details paused'); };
        try {
            load(); check();
            if (!ctx.divisions.includes('video')) return { state: 'completed', total: 0, processed: 0, exceptions: 0 };
            // Keep previous selections as derived asset evidence when a later setup targets another subset.
            const archive = new Map(journal.library.map(r => [`${r.id}:${r.show.id}`, r]));
            for (const row of journal.records.filter(r => r.assets.length)) {
                const id = `${row.id}:${row.show.id}`, old = archive.get(id), assets = new Map((old?.assets || []).map(a => [a.key, a]));
                for (const a of row.assets) assets.set(a.key, a);
                archive.set(id, { id: row.id, show: row.show, art: { ...old?.art, ...row.art }, assets: [...assets.values()] });
            }
            journal.library = [...archive.values()];
            if (journal.runId !== ctx.runId) journal = { version: 1, runId: ctx.runId, records: [], library: journal.library };
            const list = targets(ctx);
            journal.records = list.map(t => journal.records.find(r => r.id === t.id && r.fingerprint === t.fingerprint) || { ...t, assets: [], outcome: 'pending', art: {} }); save();
            for (const target of list) {
                check();
                const row = journal.records.find(r => r.id === target.id);
                if (['changed', 'unmatched', 'review'].includes(row.outcome)) continue;
                ctx.checkpointTo(digest([ctx.runId, target.id, target.fingerprint]));
                ctx.progressTo({ ...counts(), phase: 'details', key: target.keys[0] });
                const found = target.name ? await tv.lookup(target.name, { signal: ctx.signal }) : { outcome: 'no-match' };
                check();
                if (found.outcome === 'unavailable') { row.outcome = 'failed'; save(); return { state: 'blocked', reason: 'unavailable', ...counts() }; }
                if (found.outcome !== 'found') { row.assets = []; row.outcome = found.outcome === 'ambiguous' ? 'review' : 'unmatched'; save(); ctx.progressTo(counts()); check(); continue; }
                row.show = found.show; row.assets = []; row.unknown = 0;
                let failed = false;
                const picture = async url => {
                    if (!url) return null;
                    if (row.art[url] && covers.verify(row.art[url])) return row.art[url];
                    const result = await covers.stage({ url }, { signal: ctx.signal }); check();
                    if (!result.blob) { failed = true; return null; }
                    row.art[url] = result.blob; save(); return result.blob;
                };
                for (const a of target.assets) {
                    const ep = a.present ? TvInfo.episode(row.show, a.season, a.number) : null;
                    if (!ep) { row.unknown++; continue; }
                    const season = row.show.seasons.find(s => s.number === a.season);
                    const manual = covers.manual(a.groupId || a.key) !== undefined;
                    const image = ep.image || season?.image || row.show.image;
                    const blob = manual ? null : await picture(image);
                    row.assets.push({ ...a, details: { show: row.show.name, season: a.season, episode: a.number, epTitle: ep.name,
                        summary: ep.summary || row.show.summary, airdate: ep.airdate, infoUrl: ep.url, attribution: ATTRIBUTION,
                        artworkFallback: ep.image ? 'episode' : season?.image ? 'season' : row.show.image ? 'show' : 'none' }, blob, source: { provider: 'tvmaze', showId: row.show.id, seasonId: season?.id || null, episodeId: ep.id } });
                }
                // Group art is persisted once per source image, and never becomes a manual cover choice.
                for (const id of new Set(target.assets.map(a => a.groupId).filter(Boolean))) {
                    if (covers.manual(id) !== undefined) continue;
                    const seasons = new Set(target.assets.filter(a => a.groupId === id).map(a => a.season));
                    const season = seasons.size === 1 ? row.show.seasons.find(s => s.number === [...seasons][0]) : null;
                    await picture(season?.image || row.show.image);
                    const group = organization.current().state.groups.find(g => g.id === id);
                    if (group?.parent?.value && covers.manual(group.parent.value) === undefined) await picture(row.show.image);
                }
                check();
                if (targets(ctx).find(t => t.id === target.id)?.fingerprint !== target.fingerprint) throw new Error('TV media conflict');
                row.outcome = failed ? 'failed' : row.assets.length ? 'changed' : 'unmatched'; save(); ctx.progressTo(counts()); check();
                if (failed) return { state: 'blocked', reason: 'unavailable', ...counts() };
            }
            raiseCatalogEvidence(organization, journal.records.filter(r => r.outcome === 'changed' && !r.unknown).flatMap(r => r.assets.map(a => a.groupId)));
            return { state: counts().exceptions ? 'completed-with-exceptions' : 'completed', ...counts() };
        } catch (e) {
            return { state: ctx.signal.aborted || !ctx.authorized() ? 'paused' : 'blocked', reason: ctx.signal.aborted || !ctx.authorized() ? 'paused'
                : /conflict/.test(e.message) ? 'conflict' : /journal|ENOENT|EACCES|EPERM|ENOSPC/.test(e.message) ? 'store' : 'unavailable',
                ...(journal ? counts() : { total: 0, processed: 0, exceptions: 0 }) };
        }
    }
    function validAssets() {
        load(); const state = organization.current().state, view = index(state);
        const latest = new Map();
        for (const row of [...journal.library, ...journal.records]) for (const a of row.assets) latest.set(a.key, { a, row });
        return [...latest.values()].filter(({ a }) => {
            const asset = view.assets.get(a.key);
            const f = asset && facts(state, asset, view);
            return f?.stat && f.fingerprint === a.fingerprint;
        });
    }
    function groupEvidence(group, valid) {
        const state = organization.current().state, ids = new Set([group.id, ...state.groups.filter(g => g.parent?.value === group.id).map(g => g.id)]);
        const keys = new Set(state.placements.filter(p => ids.has(p.groupId.value)).map(p => p.assetKey));
        const rows = valid.filter(({ a }) => keys.has(a.key));
        if (!keys.size || rows.length !== keys.size || new Set(rows.map(x => x.row.show.id)).size !== 1) return null;
        const row = rows[0].row, seasons = new Set(rows.map(x => x.a.season));
        const season = group.type === 'season' && seasons.size === 1 ? row.show.seasons.find(s => s.number === [...seasons][0]) : null;
        return { row, season };
    }
    function cover(group) {
        try {
            if (covers.manual(group.id) !== undefined) return null;
            const evidence = groupEvidence(group, validAssets());
            if (!evidence) return null;
            const { row, season } = evidence;
            const blob = row.art[season?.image || row.show.image];
            return blob && covers.verify(blob) ? covers.file(blob) : null;
        } catch { return null; }
    }
    function project(cards) {
        let rows, valid; try { rows = validAssets(); valid = new Map(rows.map(({ a }) => [a.key, a])); } catch { return cards; }
        for (const card of cards) {
            if (card.group) {
                const evidence = groupEvidence(card.group, rows);
                if (evidence) Object.assign(card, { show: evidence.row.show.name, summary: evidence.row.show.summary, infoUrl: evidence.row.show.url,
                    attribution: ATTRIBUTION, ...(evidence.season ? { season: evidence.season.number } : {}) });
                continue;
            }
            const a = valid.get(card.key);
            if (!a) continue;
            Object.assign(card, a.details);
            if (covers.manual(a.groupId || a.key) === undefined && a.blob && covers.verify(a.blob)) Object.assign(card, { localThumb: covers.file(a.blob), thumbIsArt: true });
        }
        return cards;
    }
    return { run, recover: run, project, cover,
        info: () => ({ sent: 'TV show names go to TVmaze for exact matching, seasons, episodes and validated artwork. No media upload or AI requests.', policy: 'tv-details-v1' }),
        outcomes(runId) {
            try { load(); } catch { return null; }
            if (journal.runId !== runId) return null;
            return { changed: journal.records.filter(r => r.outcome === 'changed').length, unmatched: journal.records.filter(r => r.outcome === 'unmatched').length,
                failed: journal.records.filter(r => r.outcome === 'failed').length, review: journal.records.filter(r => r.outcome === 'review').length, unchanged: 0,
                shows: new Set(journal.records.filter(r => r.assets.length).map(r => r.show.id)).size,
                seasons: new Set(journal.records.flatMap(r => r.assets.map(a => `${a.source.showId}:${a.season}`))).size,
                episodes: new Set(journal.records.flatMap(r => r.assets.map(a => a.source.episodeId))).size, assets: journal.records.reduce((n, r) => n + r.assets.length, 0), art: new Set(journal.records.flatMap(r => Object.values(r.art || {}))).size };
        } };
}

// Film evidence (TMDB) is derived data too: one record per film file, never a file move or rename.
const { ATTRIBUTION: FILM_ATTRIBUTION } = require('./filminfo');
const FILM_TTL = 180 * 24 * 3600 * 1000; // TMDB terms: nothing kept longer than 6 months

function createFilmDetailsAdapter({ file, organization, films, covers }) {
    const store = new OrganizationStore(file);
    let journal = null;
    const OUT = ['changed', 'unmatched', 'review', 'failed', 'nokey'];
    function load() {
        if (journal) return;
        let saved;
        try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); }
        catch (e) { if (e.code !== 'ENOENT') throw e.name === 'SyntaxError' ? new Error('Invalid film details journal') : e; saved = { version: 1, runId: '', records: [] }; }
        if (saved?.version !== 1 || typeof saved.runId !== 'string' || !Array.isArray(saved.records) || saved.records.length > 200000
            || saved.records.some(r => !r || !keyOK(r.id) || !/^[a-f0-9]{64}$/.test(r.fingerprint) || !OUT.includes(r.outcome) || !Number.isFinite(r.fetchedAt)
                || r.blob && !require('./enrichmentcovers').BLOB.test(r.blob) || r.outcome === 'changed' && (!r.film || !Number.isSafeInteger(r.film.id)))) throw new Error('Invalid film details journal');
        journal = saved;
    }
    const save = () => store.write(journal);
    const fresh = r => Date.now() - r.fetchedAt < FILM_TTL;
    const view = state => ({ placements: new Map(state.placements.map(p => [p.assetKey, p])), groups: new Map(state.groups.map(g => [g.id, g])), assets: new Map(state.assets.map(a => [a.key, a])) });
    function facts(asset, v) {
        const placement = v.placements.get(asset.key), group = v.groups.get(placement?.groupId.value), parent = v.groups.get(group?.parent?.value);
        let stat = null;
        try { const s = fs.statSync(asset.path); stat = [s.size, s.mtimeMs]; } catch { /* missing assets cannot use old evidence */ }
        return { fingerprint: digest([asset, placement, group, parent, stat]), group, stat };
    }
    function targets(ctx) {
        const state = organization.current().state, selected = new Set(ctx.inventory.map(i => i.key)), v = view(state);
        return state.assets.filter(a => a.division === 'video' && selected.has(a.key)).flatMap(asset => {
            const parsed = parseFilm(asset.path), f = parsed && facts(asset, v);
            return f?.stat ? [{ id: asset.key, ...parsed, fingerprint: f.fingerprint, groupId: f.group?.id || null }] : [];
        }).sort((a, b) => a.id.localeCompare(b.id));
    }
    const counts = list => {
        const rows = list.map(t => journal.records.find(r => r.id === t.id && r.fingerprint === t.fingerprint)).filter(Boolean);
        return { total: list.length, processed: rows.length, exceptions: rows.filter(r => !['changed', 'nokey'].includes(r.outcome)).length };
    };
    async function run(ctx) {
        const check = () => { ctx.signal.throwIfAborted(); if (!ctx.authorized()) throw new Error('Details paused'); };
        let list = [];
        try {
            load(); check();
            if (!ctx.divisions.includes('video')) return { state: 'completed', total: 0, processed: 0, exceptions: 0 };
            list = targets(ctx);
            journal.runId = ctx.runId;
            // Records of files outside this selection are kept; a changed, expired, failed or key-less file is asked again.
            const index = new Map(list.map(t => [t.id, t]));
            journal.records = journal.records.filter(r => !index.has(r.id) || r.fingerprint === index.get(r.id).fingerprint && fresh(r) && !['failed', 'nokey'].includes(r.outcome));
            for (const r of journal.records) if (index.has(r.id)) r.runId = ctx.runId;
            save();
            for (const target of list) {
                check();
                if (journal.records.some(r => r.id === target.id)) continue;
                ctx.checkpointTo(digest([ctx.runId, target.id, target.fingerprint]));
                ctx.progressTo({ ...counts(list), phase: 'details', key: target.id });
                const found = await films.lookup(target.title, target.year, { signal: ctx.signal });
                check();
                const row = { id: target.id, fingerprint: target.fingerprint, runId: ctx.runId, fetchedAt: Date.now(), outcome: 'unmatched' };
                const stop = reason => { row.outcome = 'failed'; journal.records.push(row); save(); return { state: 'blocked', reason, ...counts(list) }; };
                if (found.outcome === 'unavailable') return stop('unavailable');
                if (found.outcome === 'unauthorized') return stop('authorization');
                if (found.outcome === 'found') {
                    let blob = null;
                    if (found.film.poster && covers.manual(target.groupId || target.id) === undefined) {
                        const staged = await covers.stage({ url: found.film.poster }, { signal: ctx.signal }); check();
                        if (!staged.blob) return stop('unavailable');
                        blob = staged.blob;
                    }
                    Object.assign(row, { outcome: 'changed', film: found.film, groupId: target.groupId, ...(blob ? { blob } : {}) });
                } else row.outcome = found.outcome === 'review' ? 'review' : found.outcome === 'no-key' ? 'nokey' : 'unmatched';
                journal.records.push(row); save(); ctx.progressTo(counts(list)); check();
            }
            // Only a group whose every film matched is raised.
            const ok = new Set(journal.records.filter(r => r.outcome === 'changed').map(r => r.id));
            const bad = new Set(list.filter(t => !ok.has(t.id)).map(t => t.groupId));
            raiseCatalogEvidence(organization, list.filter(t => ok.has(t.id) && !bad.has(t.groupId)).map(t => t.groupId));
            return { state: counts(list).exceptions ? 'completed-with-exceptions' : 'completed', ...counts(list) };
        } catch (e) {
            const paused = ctx.signal.aborted || !ctx.authorized();
            return { state: paused ? 'paused' : 'blocked', reason: paused ? 'paused' : /journal|ENOENT|EACCES|EPERM|ENOSPC/.test(e.message) ? 'store' : 'unavailable',
                ...(journal ? counts(list) : { total: 0, processed: 0, exceptions: 0 }) };
        }
    }
    function project(cards) {
        let rows;
        try {
            load();
            const state = organization.current().state, v = view(state);
            rows = new Map(journal.records.filter(r => r.outcome === 'changed' && fresh(r)).filter(r => { const a = v.assets.get(r.id), f = a && facts(a, v); return f?.stat && f.fingerprint === r.fingerprint; }).map(r => [r.id, r]));
        } catch { return cards; }
        for (const card of cards) {
            const r = rows.get(card.key);
            if (!r) continue;
            Object.assign(card, { film: r.film.title, year: r.film.year, summary: r.film.summary, infoUrl: r.film.url, attribution: FILM_ATTRIBUTION });
            if (r.blob && covers.manual(r.groupId || r.id) === undefined && covers.verify(r.blob)) Object.assign(card, { localThumb: covers.file(r.blob), thumbIsArt: true });
        }
        return cards;
    }
    return { run, recover: run, project,
        info: () => ({ sent: 'Film titles and years go to TMDB (your key) for exact matching and posters. No media upload or AI requests.', policy: 'film-details-v1' }),
        outcomes(runId) {
            try { load(); } catch { return null; }
            if (journal.runId !== runId) return null;
            const n = o => journal.records.filter(r => r.runId === runId && r.outcome === o).length;
            return { changed: n('changed'), unmatched: n('unmatched'), failed: n('failed'), review: n('review'), unchanged: 0, nokey: n('nokey'), films: n('changed') };
        } };
}

// One details stage; each provider retains its own durable checkpoints.
function createDetailsAdapter({ music, video, film }) {
    const adapters = [music, video, ...(film ? [film] : [])], division = i => i === 0 ? 'music' : 'video';
    const info = selected => {
        const scoped = adapters.filter((_, i) => !selected || selected.divisions.includes(division(i)));
        return { sent: scoped.map(a => a.info().sent).join(' '), policy: scoped.map(a => a.info().policy).join('+') };
    };
    async function run(ctx) {
        let sum = { total: 0, processed: 0, exceptions: 0 }, exceptional = false;
        for (const adapter of adapters.filter((_, i) => ctx.divisions.includes(division(i)))) {
            const result = await adapter.run({ ...ctx, progressTo: p => ctx.progressTo({ ...p, ...Object.fromEntries(Object.keys(sum).map(k => [k, sum[k] + p[k]])) }) });
            for (const k of Object.keys(sum)) sum[k] += result[k];
            if (!['completed', 'completed-with-exceptions'].includes(result.state)) return { ...result, ...sum };
            exceptional ||= result.state === 'completed-with-exceptions';
        }
        return { state: exceptional ? 'completed-with-exceptions' : 'completed', ...sum };
    }
    return { run, recover: run, info, outcomes: id => {
        const out = {};
        for (const adapter of adapters) for (const [k, n] of Object.entries(adapter.outcomes(id) || {})) out[k] = (out[k] || 0) + n;
        return out;
    } };
}

module.exports = { createMusicDetailsAdapter, createTvDetailsAdapter, createFilmDetailsAdapter, createDetailsAdapter };
