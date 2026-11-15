const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { clone, validateState, enforceOrigin, ALBUM_FIELDS } = require('./organization');
const { compile, candidate } = require('./organizationproposals');
const { memberHash } = require('./enrichment');

const INFO = {
    sent: 'Online album matching is off by default. When enabled for this review, bounded album/franchise query text goes to MusicBrainz; linked Cover Art Archive evidence and pictures are fetched. Local paths and audio bytes are never uploaded. The separate embedded-details AI flow sends consensus album text and opaque tokens to your connected AI.',
    allowance: 'Catalog evidence: at most 4 collections, 400 files and 32 metadata requests. Up to 10 pictures are staged in the app cache. Identity, edition, credits, names and artwork are separate choices. Close saves nothing; every saved action replaces the previous undo.',
};
const fail = message => { throw new Error(message); };
const assert = (ok, message) => { if (!ok) fail(message); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const manual = value => ({ origin: 'manual', value });
const LABELS = { albumIdentity: 'Album identity', albumEdition: 'Edition', albumArtwork: 'Album artwork', albumRejections: 'Saved rejections', recordingCredits: 'Recording credits' };
const REJECTIONS = { 'release-group': 'Album identity', edition: 'Edition', recording: 'Recording', placement: 'Placement', label: 'Display name', 'artwork-image': 'Artwork image', 'album-art': 'All album art' };
const protectedValue = value => ['manual', 'legacy'].includes(value?.origin);
const supportedKeys = c => [...new Set([...c.exactTitleMatches, ...c.positionDurationMatches].map(m => m.assetKey))].filter(k => !c.conflictingKeys.includes(k)).sort();
const exact = (value, allowed, required = allowed) => value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(k => allowed.includes(k)) && required.every(k => Object.hasOwn(value, k));
const scopeOf = keys => ({ memberKeys: [...keys].sort(), memberHash: memberHash(keys) });
const rejectionRecord = (kind, target, keys) => ({ version: 1, kind, target, ...scopeOf(keys) });
const rejected = (g, kind, target, keys) => (g.albumRejections?.value || []).some(r => r.kind === kind && same(r.target, target) && r.memberHash === memberHash(keys));

// Offline resets need only the scoped catalog, never a fresh service request or a readable audio file.
function localCollections(input, onlyPersonal = true) {
    return input.state.groups.filter(g => g.division === 'music' && g.role === 'set').flatMap(g => {
        const keys = input.state.placements.filter(p => p.groupId.value === g.id).map(p => p.assetKey).sort();
        const personal = ALBUM_FIELDS.some(f => g[f]) || input.state.assets.some(a => keys.includes(a.key) && a.recordingCredits);
        if (input.writableGroups && !input.writableGroups.has(g.id) || !keys.length && (input.selectedItems || !personal)
            || keys.some(k => !input.keys.has(k)) || keys.length > 200 || onlyPersonal && !personal) return [];
        return [{ groupId: g.id, ...scopeOf(keys), stats: {}, searchState: 'not-requested', candidates: [], unmeasuredKeys: [] }];
    }).slice(0, 4);
}

// All tokens resolve here, never to renderer-provided provenance or membership.
async function prepare(input, evidence, { covers, check = () => {}, signal } = {}) {
    const units = [], assets = new Map(input.state.assets.map(a => [a.key, a]));
    const savedRejections = [...input.state.groups, ...(input.state.albumHistory || [])].flatMap(g => (g.albumRejections?.value || []).map(record => ({ groupId: g.id, record })));
    const rejectionScope = { albumRejections: { value: savedRejections.map(r => r.record) } };
    let pictures = 0;
    for (const collection of evidence.collections) {
        check();
        const group = input.state.groups.find(g => g.id === collection.groupId);
        const unit = { ...collection, id: randomUUID(), group, rejectionScope, rejections: new Map(), resets: new Map(), candidates: [] };
        const offerRejection = (kind, target, keys, label) => {
            if (!keys.length || collection.searchState !== 'completed' || rejected(rejectionScope, kind, target, keys)) return;
            const record = rejectionRecord(kind, target, keys);
            if ([...unit.rejections.values()].some(r => same(r.record, record))) return;
            const token = randomUUID();
            unit.rejections.set(token, { record, label });
        };
        for (const field of ALBUM_FIELDS.filter(f => f !== 'albumRejections')) if (group[field]) unit.resets.set(randomUUID(), { groupId: group.id, field });
        const scopes = new Set([collection.memberHash, ...collection.candidates.map(c => memberHash(supportedKeys(c)))]);
        unit.savedRejections = savedRejections.filter(r => r.groupId === group.id || scopes.has(r.record.memberHash));
        for (const r of unit.savedRejections) unit.resets.set(randomUUID(), { groupId: r.groupId, field: 'albumRejections', rejection: r.record });
        for (const key of collection.memberKeys) if (assets.get(key).recordingCredits) unit.resets.set(randomUUID(), { assetKey: key, field: 'recordingCredits' });
        for (const c of collection.candidates) {
            const keys = supportedKeys(c);
            const identityRejected = c.releaseGroupId && rejected(rejectionScope, 'release-group', { releaseGroupId: c.releaseGroupId }, keys);
            const editionRejected = rejected(rejectionScope, 'edition', { releaseId: c.releaseId }, keys);
            const options = [];
            for (const art of c.artwork) {
                const denied = rejected(rejectionScope, 'artwork-image', { releaseId: c.releaseId, imageId: art.imageId }, keys)
                    || c.releaseGroupId && rejected(rejectionScope, 'album-art', { releaseGroupId: c.releaseGroupId }, keys);
                const option = { ...art, token: randomUUID(), rejected: !!denied, blob: null, thumb: null,
                    url: `https://coverartarchive.org/release/${c.releaseId}/${art.imageId}-500.jpg` };
                if (covers && !denied && pictures < 10 && keys.length && c.releaseGroupId && covers.manual(group.id) === undefined) {
                    pictures++;
                    const staged = await covers.stage(option, { signal }); check();
                    if (staged.blob && covers.verify(staged.blob)) { option.blob = staged.blob; option.thumb = covers.preview(staged.blob); }
                    else option.reason = staged.reason || 'Picture unavailable. Retry the review.';
                }
                options.push(option);
                offerRejection('artwork-image', { releaseId: c.releaseId, imageId: art.imageId }, keys, `Reject this image · ${c.releaseId} / ${art.imageId}`);
            }
            if (keys.length) {
                if (c.releaseGroupId) {
                    offerRejection('release-group', { releaseGroupId: c.releaseGroupId }, keys, `Reject album identity · ${c.title}`);
                    offerRejection('album-art', { releaseGroupId: c.releaseGroupId }, keys, `Reject all album art · ${c.title}`);
                }
                offerRejection('edition', { releaseId: c.releaseId }, keys, `Reject edition · ${c.title} ${c.date} ${c.country}`);
                for (const credit of c.credits) offerRejection('recording', { assetKey: credit.assetKey, recordingId: credit.recordingId }, keys, `Reject recording · ${path.basename(assets.get(credit.assetKey).path)}`);
                for (const key of keys) {
                    offerRejection('label', { assetKey: key, label: c.title }, keys, `Reject label for ${path.basename(assets.get(key).path)} · ${c.title}`);
                    offerRejection('placement', { assetKey: key, groupId: group.id }, keys, `Reject placement in ${group.label.value} · ${path.basename(assets.get(key).path)}`);
                }
            }
            unit.candidates.push({ ...c, keys, options, identityRejected: !!identityRejected, editionRejected });
        }
        const eligible = unit.candidates.filter(c => c.keys.length && c.releaseGroupId);
        if (eligible.length === unit.candidates.length && eligible.length > 1 && eligible.every(c => c.releaseGroupId === eligible[0].releaseGroupId && same(c.keys, eligible[0].keys))) {
            unit.consensusToken = randomUUID();
        }
        units.push(unit);
    }
    return { input, units, outcomes: evidence.outcomes };
}

function display(prepared) {
    const groupName = id => [...prepared.input.state.groups, ...(prepared.input.state.albumHistory || [])].find(g => g.id === id)?.label.value || id;
    const names = keys => keys.map(key => ({ key, name: path.basename(prepared.input.state.assets.find(a => a.key === key)?.path || key) }))
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return prepared.units.map(u => ({ id: u.id, type: 'album-review', name: u.group.label.value, checked: false, searchState: u.searchState,
        files: names(u.memberKeys), unmeasured: names(u.unmeasuredKeys), consensusToken: u.consensusToken || null,
        decisions: ALBUM_FIELDS.filter(f => u.group[f]).map(field => ({ field, label: LABELS[field], previousMembership: u.group[field].value.memberHash ? u.group[field].value.memberHash !== u.memberHash : false,
            scopes: field === 'albumRejections' ? u.group[field].value.map(r => ({ kind: REJECTIONS[r.kind], files: names(r.memberKeys) })) : [{ files: names(u.group[field].value.memberKeys) }] })),
        resets: [...u.resets].map(([token, r]) => ({ token, field: r.field, kind: r.rejection?.kind || null, label: LABELS[r.field] + (r.assetKey ? ' · ' + names([r.assetKey])[0].name : '')
            + (r.rejection ? ' · ' + REJECTIONS[r.rejection.kind] + ' · ' + Object.entries(r.rejection.target).map(([key, value]) => key === 'assetKey' ? names([value])[0].name : key === 'groupId' ? groupName(value) : value).join(' / ') + ' · ' + r.rejection.memberKeys.length + ' files'
                + (r.groupId !== u.groupId ? ' · saved in ' + groupName(r.groupId) : '') : '') })),
        rejections: [...u.rejections].map(([token, r]) => ({ token, label: r.label })),
        candidates: u.candidates.map(c => ({ token: c.token, source: c.source, releaseGroupId: c.releaseGroupId, releaseId: c.releaseId,
            title: c.title, date: c.date, country: c.country, status: c.status, supported: names(c.keys), unsupported: names(c.unmatchedKeys),
            missingEvidence: names(c.missingEvidenceKeys), artworkState: c.artworkState, identityRejected: c.identityRejected, editionRejected: c.editionRejected,
            support: { exactTitle: c.exactTitleMatches.length, positionDuration: c.positionDurationMatches.length, conflicting: c.conflictingKeys.length },
            credits: c.credits.map(cr => ({ file: names([cr.assetKey])[0], artists: cr.artists, composers: cr.composers })),
            artwork: c.options.map(o => ({ token: o.token, imageId: o.imageId, releaseId: o.releaseId, types: o.types, comment: o.comment,
                front: o.front, approved: o.approved, suitability: 'unreviewed', rejected: o.rejected, thumb: o.thumb, reason: o.reason })) })) }));
}

function verify(prepared, stat, picks, { state = null, covers = null } = {}) {
    for (const u of prepared.units.filter(u => picks.some(p => p.id === u.id && p.action !== 'reset-decisions'))) for (const key of u.memberKeys) {
        const file = prepared.input.state.assets.find(a => a.key === key)?.path;
        let now; try { now = stat(file); } catch { /* reported below */ }
        const before = u.stats[key];
        assert(before && now && now.size === before.size && now.mtimeMs === before.mtimeMs, 'Album files changed. Run the review again.');
    }
    if (state) for (const pick of picks.filter(p => p.action === 'accept' && p.fields.includes('artwork'))) {
        const unit = prepared.units.find(u => u.id === pick.id), c = unit.candidates.find(c => c.token === pick.candidateToken);
        const groupId = state.placements.find(p => p.assetKey === c.keys[0]).groupId.value;
        const art = state.groups.find(g => g.id === groupId).albumArtwork.value;
        assert(covers.manual(unit.groupId) === undefined && covers.manual(groupId) === undefined, 'The manual cover changed. Retry the review.');
        assert(covers.verify(art.blob), 'The cover picture changed. Retry the review.');
    }
}

// Compile one structural AI candidate, verify its protections, then add independently selected manual decisions.
async function accept(prepared, picks, { covers, check = () => {}, signal } = {}) {
    const input = prepared.input, before = input.state;
    let state = clone(before);
    const touched = new Set(), details = [], structural = [];
    assert(Array.isArray(picks) && picks.length && new Set(picks.map(p => p?.id)).size === picks.length, 'Unknown or duplicate album selection.');
    const operations = new Set(picks.map(p => p.action));
    assert(operations.size === 1 && ['accept', 'reject', 'reset-decisions'].includes(picks[0].action), 'Save acceptance, rejection or reset as separate actions.');
    for (const p of picks) {
        const u = prepared.units.find(x => x.id === p.id);
        assert(u, 'Unknown album unit. Run the review again.');
        const g = state.groups.find(x => x.id === u.groupId);
        if (p.action === 'reject') {
            assert(exact(p, ['id', 'action', 'rejectionToken']), 'Invalid rejection selection.');
            const r = u.rejections.get(p.rejectionToken)?.record;
            assert(r && u.searchState === 'completed', 'Unknown or incomplete rejection evidence.');
            const list = g.albumRejections?.value || [];
            assert(list.length < 200, 'Personal rejection limit reached. Reset selected rejections before saving more.');
            g.albumRejections = manual([...list, clone(r)]);
            continue;
        }
        if (p.action === 'reset-decisions') {
            assert(exact(p, ['id', 'action', 'resetTokens', 'confirmReset']) && p.confirmReset === true
                && Array.isArray(p.resetTokens) && p.resetTokens.length && new Set(p.resetTokens).size === p.resetTokens.length, 'Confirm the exact personal-decision reset.');
            for (const token of p.resetTokens) {
                const r = u.resets.get(token); assert(r, 'Unknown reset scope.');
                if (r.rejection) {
                    const owner = [...state.groups, ...(state.albumHistory || [])].find(g => g.id === r.groupId);
                    owner.albumRejections.value = owner.albumRejections.value.filter(value => !same(value, r.rejection));
                    if (!owner.albumRejections.value.length) delete owner.albumRejections;
                } else delete (r.assetKey ? state.assets.find(a => a.key === r.assetKey) : g)[r.field];
            }
            assert(g.albumIdentity || !g.albumEdition && !g.albumArtwork, 'Reset identity together with its edition and artwork decisions.');
            continue;
        }
        assert(exact(p, ['id', 'action', 'candidateToken', 'split', 'fields', 'artworkToken', 'confirmAlbumArt'], ['id', 'action', 'candidateToken', 'split', 'fields'])
            && typeof p.split === 'boolean' && Array.isArray(p.fields) && p.fields.length && new Set(p.fields).size === p.fields.length
            && p.fields.every(f => ['identity', 'edition', 'display-name', 'credits', 'artwork'].includes(f)), 'Invalid album field selection.');
        const consensus = p.candidateToken === u.consensusToken && !!u.consensusToken;
        const c = consensus ? u.candidates[0] : u.candidates.find(x => x.token === p.candidateToken);
        assert(c && c.keys.length && (!p.fields.some(f => ['identity', 'edition', 'artwork'].includes(f)) || c.releaseGroupId), 'Select supported album identity evidence.');
        assert(!consensus || !p.fields.some(f => ['edition', 'credits', 'artwork'].includes(f)), 'Choose an edition candidate for edition-specific evidence.');
        const partial = c.keys.length !== u.memberKeys.length;
        assert(p.split === partial, partial ? 'Explicitly split the entire supported subset; unmatched files must remain.' : 'A full match does not need a split.');
        assert(!partial || c.keys.length >= 2, 'A split album needs at least two supported files.');
        assert(!c.keys.some(k => touched.has(k)), 'Overlapping album selections.');
        c.keys.forEach(k => touched.add(k));
        let groupId = g.id;
        if (partial) {
            for (const key of c.keys) {
                const placement = before.placements.find(x => x.assetKey === key);
                assert(placement && !['groupId', 'section', 'order'].some(f => protectedValue(placement[f]))
                    && !before.exclusions.some(e => e.assetKey === key) && !protectedValue(before.assets.find(a => a.key === key)?.legacy),
                'The supported subset contains a protected placement, section, order or exclusion. Nothing was saved.');
            }
            const raw = { proposals: [{ name: c.title.slice(0, 120), create: [{ kind: 'group', token: 'new1', division: 'music', role: 'set', label: c.title.slice(0, 120), ...(g.parent?.value ? { parent: g.parent.value } : {}) }],
                changes: c.keys.flatMap(key => {
                    const placement = before.placements.find(x => x.assetKey === key);
                    return [{ kind: 'placement', id: key, field: 'groupId', before: g.id, after: 'new1' },
                        ...(placement.order ? [{ kind: 'placement', id: key, field: 'order', before: placement.order.value, after: null }] : [])];
                }), evidence: c.keys }] };
            const props = compile(input, raw, before);
            groupId = props[0].create[0].id;
            structural.push(...props);
        }
        details.push({ p, u, c, groupId, partial });
    }
    if (structural.length) state = candidate(input, structural, structural.map(p => ({ id: p.id }))).state;
    if (picks[0].action === 'accept') enforceOrigin(before, state, 'ai');
    for (const { p, u, c, groupId, partial } of details) {
        const g = state.groups.find(x => x.id === groupId), has = field => p.fields.includes(field);
        const scope = scopeOf(c.keys);
        const identity = { version: 1, source: 'musicbrainz', releaseGroupId: c.releaseGroupId, title: c.title, ...scope };
        const put = (object, field, value) => {
            assert(!object[field] || same(object[field].value, value) || !protectedValue(object[field]), `Personal ${field} decision is protected. Reset it explicitly first.`);
            object[field] = manual(value);
        };
        if (has('identity')) {
            assert(!c.identityRejected, 'Album identity was rejected for this membership.');
            put(g, 'albumIdentity', identity);
        }
        const compatibleIdentity = g.albumIdentity?.value;
        assert(!has('edition') && !has('artwork') || compatibleIdentity && compatibleIdentity.releaseGroupId === c.releaseGroupId && compatibleIdentity.memberHash === scope.memberHash,
            'Select identity first or together with these details.');
        if (has('edition')) { assert(!c.editionRejected, 'Edition was rejected for this membership.'); put(g, 'albumEdition', { ...identity, releaseId: c.releaseId }); }
        if (has('display-name')) {
            assert(!c.keys.some(key => rejected(u.rejectionScope, 'label', { assetKey: key, label: c.title }, c.keys)), 'This label was rejected.');
            put(g, 'label', c.title);
        }
        if (has('credits')) {
            assert(c.credits.length, 'No recording credits are supported.');
            for (const cr of c.credits) {
                assert(!rejected(u.rejectionScope, 'recording', { assetKey: cr.assetKey, recordingId: cr.recordingId }, c.keys), 'Recording was rejected.');
                const { assetKey, ...value } = cr;
                put(state.assets.find(a => a.key === assetKey), 'recordingCredits', { version: 1, source: 'musicbrainz', ...value });
            }
        }
        if (has('artwork')) {
            const art = c.options.find(o => o.token === p.artworkToken);
            assert(art && !art.rejected && art.blob && art.thumb && p.confirmAlbumArt === true, 'Display the picture and explicitly confirm album-art suitability.');
            assert(covers && covers.manual(u.groupId) === undefined && covers.manual(groupId) === undefined, 'A deliberate manual, inherited or cleared cover takes precedence.');
            assert(covers.verify(art.blob), 'The cover picture changed. Retry the review.');
            const staged = await covers.stage(art, { signal }); check();
            assert(staged.blob === art.blob && covers.verify(art.blob), 'Cover staging failed or picture changed. Retry, or unselect artwork.');
            put(g, 'albumArtwork', { version: 1, source: 'musicbrainz', releaseGroupId: c.releaseGroupId, releaseId: c.releaseId,
                imageId: art.imageId, blob: art.blob, ...scope, suitability: 'album-art' });
            assert(covers.manual(u.groupId) === undefined && covers.manual(groupId) === undefined, 'The manual cover changed. Retry the review.');
        } else assert(p.artworkToken === undefined && p.confirmAlbumArt === undefined, 'Artwork confirmation requires an artwork selection.');
        if (partial) {
            for (const placement of state.placements.filter(x => c.keys.includes(x.assetKey))) {
                placement.groupId = manual(groupId); delete placement.section; delete placement.order;
            }
            for (const field of ['label', 'parent']) if (g[field]) g[field].origin = 'manual';
        }
    }
    check();
    validateState(state);
    return state;
}

module.exports = { prepare, display, accept, verify, localCollections, INFO };
