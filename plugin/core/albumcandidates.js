const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { validateState } = require('./organization');
const { memberHash } = require('./enrichment');
const { throwIfCancelled } = require('./cancel');

const LIMITS = { COLLECTIONS: 4, MEMBERS: 200, TRACKS: 400, READERS: 4, REQUESTS: 32, TOLERANCE: 3 };
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const norm = value => String(value || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const text = value => typeof value === 'string' ? value.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, 200) : '';
const queryText = value => { const s = text(value); return /[\\/]|:\/\//.test(s) ? '' : s; };
const positive = value => Number.isFinite(value) && value > 0;
const number = value => { const m = /^(\d{1,3})(?:\/\d{1,3})?$/.exec(String(value || '').trim()); return m && Number(m[1]) > 0 ? Number(m[1]) : null; };
const sameStat = (a, b) => a && b && a.size === b.size && a.mtimeMs === b.mtimeMs;

function localTrack(asset, meta, inspection) {
    const base = path.basename(asset.path);
    const prefix = /^(\d{1,3}(?:\.\d{1,3}){0,2})[. _-]+/.exec(base);
    const parent = /^(?:\d+[. ]+)?disc\s*(\d{1,3})$/i.exec(path.basename(path.dirname(asset.path)));
    const tagTrack = number(meta.track), tagDisc = number(meta.disc);
    return { key: asset.key, title: text(meta.title) || base.replace(/\.[^.]+$/, '').replace(/^(\d{1,3}(?:\.\d{1,3}){0,2})[. _-]+/, ''),
        track: meta.track ? tagTrack : prefix ? number(prefix[1].split('.').at(-1)) : null,
        disc: meta.disc ? tagDisc : parent ? number(parent[1]) : null,
        duration: inspection?.state === 'measured' && positive(inspection.duration) ? inspection.duration : null };
}

// A local or catalog duplicate cannot steal the other's support by winning a greedy match.
function matches(locals, remote, test) {
    const choices = locals.map(local => remote.map((track, i) => test(local, track) ? i : -1).filter(i => i >= 0));
    const claims = new Map();
    for (const list of choices) for (const i of list) claims.set(i, (claims.get(i) || 0) + 1);
    return choices.flatMap((list, n) => list.length === 1 && claims.get(list[0]) === 1
        ? [{ assetKey: locals[n].key, index: list[0], disc: remote[list[0]].disc ?? null, track: remote[list[0]].track ?? null,
            recordingId: UUID.test(remote[list[0]].recordingId) ? remote[list[0]].recordingId : null }] : []);
}

function candidate(locals, release) {
    const remote = release.tracks;
    const duration = (local, track) => positive(local.duration) && positive(track.duration) && Math.abs(local.duration - track.duration) <= LIMITS.TOLERANCE;
    const positionKey = track => `${track.disc}|${track.track}`;
    const counts = rows => { const map = new Map(); for (const row of rows) { const key = positionKey(row); map.set(key, (map.get(key) || 0) + 1); } return map; };
    const localPositions = counts(locals), remotePositions = counts(remote);
    let exactTitleMatches = matches(locals, remote, (local, track) => duration(local, track) && !!norm(local.title) && norm(local.title) === norm(track.title));
    let positionDurationMatches = matches(locals, remote, (local, track) => duration(local, track)
        && local.disc !== null && local.track !== null && local.disc === track.disc && local.track === track.track
        && localPositions.get(positionKey(local)) === 1 && remotePositions.get(positionKey(track)) === 1);
    const titles = new Map(exactTitleMatches.map(m => [m.assetKey, m]));
    const positions = new Map(positionDurationMatches.map(m => [m.assetKey, m]));
    const conflicts = new Set(locals.filter(local => titles.has(local.key) && positions.has(local.key)
        && titles.get(local.key).index !== positions.get(local.key).index).map(local => local.key));
    const claims = new Map();
    for (const match of [...exactTitleMatches, ...positionDurationMatches]) {
        if (!claims.has(match.index)) claims.set(match.index, new Set());
        claims.get(match.index).add(match.assetKey);
    }
    for (const keys of claims.values()) if (keys.size > 1) for (const key of keys) conflicts.add(key);
    exactTitleMatches = exactTitleMatches.filter(match => !conflicts.has(match.assetKey));
    positionDurationMatches = positionDurationMatches.filter(match => !conflicts.has(match.assetKey));
    const supported = new Map([...exactTitleMatches, ...positionDurationMatches].filter(m => !conflicts.has(m.assetKey)).map(m => [m.assetKey, m]));
    const missingEvidenceKeys = locals.filter(local => !positive(local.duration) || local.disc === null || local.track === null || (local.disc !== null && local.track !== null
        && remote.some(t => t.disc === local.disc && t.track === local.track && !positive(t.duration)))
        || remote.some(t => norm(local.title) && norm(local.title) === norm(t.title) && !positive(t.duration))).map(local => local.key);
    const people = entries => Array.isArray(entries) ? entries.filter(p => p && UUID.test(p.id) && text(p.name)).slice(0, 40).map(p => ({ id: p.id, name: text(p.name) })) : [];
    return { token: randomUUID(), state: 'candidate', source: 'musicbrainz', releaseId: release.releaseId,
        releaseGroupId: UUID.test(release.releaseGroupId) ? release.releaseGroupId : null,
        title: text(release.title), date: text(release.date), country: text(release.country), status: text(release.status),
        albumArtists: people(release.albumArtists), exactTitleMatches, positionDurationMatches,
        unmatchedKeys: locals.filter(local => !supported.has(local.key)).map(local => local.key), missingEvidenceKeys,
        conflictingKeys: [...conflicts], credits: [...supported.values()].filter(m => m.recordingId).map(m => {
            const track = remote[m.index];
            return { assetKey: m.assetKey, recordingId: m.recordingId, artists: people(track.artists), composers: people(track.composers),
                workIds: Array.isArray(track.workIds) ? [...new Set(track.workIds.filter(id => UUID.test(id)))].slice(0, 40) : [] };
        }), artwork: (Array.isArray(release.artwork) ? release.artwork : []).slice(0, 20).filter(a => /^\d{1,20}$/.test(String(a?.imageId))).map(a => ({
            releaseId: release.releaseId, imageId: String(a.imageId), front: a.front === true, approved: a.approved === true,
            types: Array.isArray(a.types) ? a.types.filter(t => typeof t === 'string').slice(0, 10).map(text) : [],
            comment: text(a.comment).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]), suitability: 'unreviewed' })),
        artworkState: release.artworkState === 'completed' ? 'completed' : 'incomplete' };
}

/** Prepare transient Music evidence from a host-owned scoped organization snapshot. Never commits or stages art. */
async function prepareAlbumCandidates(input, { inspectAudio, readMetadata, lookup, stat = fs.statSync, check = () => {}, signal, hint } = {}) {
    const outcomes = { prepared: 0, skipped: 0, unavailable: 0, drifted: 0, incomplete: 0 };
    if (!inspectAudio || !readMetadata || !lookup) return { collections: [], outcomes: { ...outcomes, unavailable: 1 } };
    const verify = () => { throwIfCancelled(signal); check(); };
    verify();
    if (!(input?.keys instanceof Set)) throw new Error('A scoped organization snapshot is required.');
    const state = validateState(input.state), revision = input.revision;
    const assets = new Map(state.assets.map(a => [a.key, a]));
    const budget = { remaining: LIMITS.REQUESTS, cache: new Map() };
    const collections = [];
    let tracksRead = 0;
    for (const group of state.groups.filter(g => g.division === 'music' && g.role === 'set').sort((a, b) => a.id.localeCompare(b.id))) {
        const memberKeys = state.placements.filter(p => p.groupId.value === group.id).map(p => p.assetKey).sort();
        if (!memberKeys.some(key => input.keys.has(key))) continue;
        if (memberKeys.some(key => !input.keys.has(key)) || memberKeys.length > LIMITS.MEMBERS
            || tracksRead + memberKeys.length > LIMITS.TRACKS || collections.length >= LIMITS.COLLECTIONS) { outcomes.skipped++; continue; }
        if (memberKeys.some(key => assets.get(key)?.kind !== 'audio' || !assets.get(key)?.path)) { outcomes.unavailable++; continue; }
        tracksRead += memberKeys.length;
        const captured = Object.create(null), metas = new Map(), locals = new Map(), queue = [...memberKeys];
        const worker = async () => {
            for (let key = queue.shift(); key; key = queue.shift()) {
                verify();
                const asset = assets.get(key);
                try {
                    const before = stat(asset.path);
                    const meta = await readMetadata(asset.path, { signal }) || {};
                    verify();
                    const inspection = await inspectAudio(asset.path, { signal });
                    verify();
                    const after = stat(asset.path);
                    if (!sameStat(before, after)) { outcomes.drifted++; continue; }
                    captured[key] = { size: before.size, mtimeMs: before.mtimeMs };
                    metas.set(key, meta);
                    locals.set(key, localTrack(asset, meta, inspection));
                    if (locals.get(key).duration === null) outcomes.unavailable++;
                } catch (error) { verify(); outcomes.unavailable++; }
            }
        };
        await Promise.all(Array.from({ length: Math.min(LIMITS.READERS, memberKeys.length) }, worker));
        verify();
        const collection = { groupId: group.id, memberKeys, memberHash: memberHash(memberKeys), stats: captured,
            searchState: 'not-requested', candidates: [], unmeasuredKeys: memberKeys.filter(key => !locals.get(key)?.duration), queryEvidence: [] };
        collections.push(collection);
        if (locals.size !== memberKeys.length) { collection.searchState = 'incomplete'; outcomes.incomplete++; continue; }
        const all = [...metas.values()].map(meta => queryText(meta.album));
        const unanimous = all.length && all.every(value => value && norm(value) === norm(all[0]));
        const album = unanimous ? all[0] : queryText(group.label.value);
        if (!album) { outcomes.unavailable++; continue; }
        const q = value => `"${value.replace(/["\\]/g, ' ')}"`;
        const parent = state.groups.find(g => g.id === group.parent?.value);
        const franchise = queryText(parent?.label.value);
        const hq = value => `"${queryText(value).replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim()}"`;
        const hinted = queryText(hint?.album) ? `release:${hq(hint.album)}${queryText(hint.artist) ? ` AND artist:${hq(hint.artist)}` : ''}` : null;
        const queries = [...(hinted ? [hinted] : []), `release:${q(album)}`, ...(franchise ? [`release:${q(album)} AND release:${q(franchise)}`] : [])].slice(0, 2);
        collection.queryEvidence = queries.map(query => ({ query, source: unanimous ? 'embedded-album' : 'group-label' }));
        let evidence;
        try { evidence = await lookup({ queries }, { budget, signal }); }
        catch (error) { verify(); evidence = null; }
        verify();
        const stillMembers = input.state.placements.filter(p => p.groupId.value === group.id).map(p => p.assetKey).sort();
        const unchanged = input.revision === revision && memberHash(stillMembers) === collection.memberHash && memberKeys.every(key => {
            try { return input.keys.has(key) && sameStat(captured[key], stat(assets.get(key).path)); } catch { return false; }
        });
        if (!unchanged) { collection.searchState = 'incomplete'; outcomes.drifted++; outcomes.incomplete++; continue; }
        collection.searchState = evidence?.searchState === 'completed' && Array.isArray(evidence.releases) ? 'completed' : 'incomplete';
        const releases = Array.isArray(evidence?.releases) ? evidence.releases : [];
        collection.candidates = releases.slice(0, 3).filter(r => r && UUID.test(r.releaseId) && Array.isArray(r.tracks) && r.tracks.length <= 500)
            .map(release => candidate(memberKeys.map(key => locals.get(key)), release));
        if (collection.searchState === 'incomplete') outcomes.incomplete++;
        outcomes.prepared++;
    }
    verify();
    return { collections, outcomes };
}

module.exports = { prepareAlbumCandidates, LIMITS };
