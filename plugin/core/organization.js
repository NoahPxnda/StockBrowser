const DIVISIONS = new Set(['video', 'music', 'sfx', 'image', 'texture', 'illustration', 'gif']);
// Divisions a folder type or download flag decides (a GIF is a video file, a texture an image).
const TYPED_DIVISIONS = new Set(['texture', 'illustration', 'gif']);
const kindDivision = a => a.gif ? 'gif' : a.texture ? 'texture' : a.illustration ? 'illustration' : a.kind === 'video' ? 'video' : null;
const NAME_LIMIT = 80, TAG_LIMIT = 6;
const tidy = s => String(s || '').replace(/["*`#]/g, '').replace(/\s+/g, ' ').trim();
const clean = s => tidy(s).slice(0, NAME_LIMIT);
// A name over the limit is refused, never cut.
const nameFits = s => { if (tidy(s).length > NAME_LIMIT) throw new Error('Names can be up to ' + NAME_LIMIT + ' characters.'); return s; };
const ORIGINS = new Set(['manual', 'ai', 'source', 'legacy']);
const PROTECTED = new Set(['manual', 'legacy']);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const check = (ok, message) => { if (!ok) throw new Error(`Invalid organization: ${message}`); };
// State is plain JSON (it is persisted as JSON); the JSON round trip is several times faster than structuredClone.
const clone = value => JSON.parse(JSON.stringify(value));
// Whether two values would be written as the same JSON text, without building it (key order counts).
function sameJson(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const left = Object.keys(a), right = Object.keys(b);
    let j = 0;
    for (const key of left) {
        if (a[key] === undefined) continue;
        while (j < right.length && b[right[j]] === undefined) j++;
        if (right[j++] !== key || !sameJson(a[key], b[key])) return false;
    }
    while (j < right.length && b[right[j]] === undefined) j++;
    return j === right.length;
}

/** @typedef {'manual'|'ai'|'source'|'legacy'} Origin */
/** @typedef {{value: *, origin: Origin}} Decision */
/** @typedef {{id: string, division: string, role: 'umbrella'|'set', label: Decision, aliases?: Decision, metadata?: Decision, parent?: Decision, section?: Decision, order?: Decision, color?: Decision, hidden?: Decision, collage?: Decision}} OrganizationGroup */
/** @typedef {{id: string, groupId: string, label: Decision, order?: Decision}} OrganizationSection */
/** @typedef {{key: string, source: string, kind: string, path?: string, division?: string|null}} OrganizationAsset */
/** @typedef {{assetKey: string, groupId: Decision, section?: Decision, order?: Decision}} OrganizationPlacement */
/** @typedef {{groups: OrganizationGroup[], sections: OrganizationSection[], assets: OrganizationAsset[], placements: OrganizationPlacement[], exclusions: object[], pending: object[]}} OrganizationState */

function decision(x, valid, where) {
    check(record(x) && own(x, 'value') && ORIGINS.has(x.origin) && valid(x.value), where);
}
const optionalOrder = x => x === null || (Number.isFinite(x) && x >= 0);
const string = x => typeof x === 'string';
const id = x => string(x) && x.length > 0;
const nullableId = x => x === null || id(x);
const assetDivision = a => a.division ?? (a.kind === 'audio' ? null : a.kind);
const compatible = (a, division) => {
    if (assetDivision(a) !== division) return false;
    return division === 'video' ? a.kind === 'video'
        : division === 'gif' && a.kind === 'video' ? true // GIF folders hold video clips (folders.js TYPE_KIND)
        : division === 'music' || division === 'sfx' ? a.kind === 'audio'
            : ['image', 'texture', 'illustration', 'gif'].includes(division) ? a.kind === 'image' || a.kind === 'gif' : false;
};

const exactKeys = (x, keys) => record(x) && Object.keys(x).length === keys.length && keys.every(k => own(x, k));
const validEvidence = e => exactKeys(e, ['value', 'source', 'supporting', 'keys']) && string(e.value) && e.value.trim() !== '' && e.value.length <= 500
    && e.source === 'embedded-consensus' && Number.isInteger(e.supporting) && e.supporting >= 1 && e.supporting <= 200
    && Array.isArray(e.keys) && e.keys.length >= 1 && e.keys.length <= 3 && new Set(e.keys).size === e.keys.length && e.keys.every(id);
// Host-written provenance for accepted album details and the optional accepted cover (a content-hash blob name, never a path).
const SOURCE_IDS = { musicbrainz: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, itunes: /^\d{1,15}$/, deezer: /^\d{1,15}$/ };
const shortText = x => string(x) && x.length <= 200;
const validCover = c => exactKeys(c, ['blob', 'source', 'sourceId', 'album', 'artist', 'candidateId']) && string(c.blob) && /^[0-9a-f]{64}\.(jpg|png|webp)$/.test(c.blob)
    && string(c.source) && own(SOURCE_IDS, c.source) && string(c.sourceId) && SOURCE_IDS[c.source].test(c.sourceId)
    && shortText(c.album) && shortText(c.artist) && c.candidateId === `${c.source}:${c.sourceId}`;
const validEnrichment = v => record(v) && Object.keys(v).every(k => ['version', 'memberHash', 'fields', 'cover'].includes(k)) && ['version', 'memberHash', 'fields'].every(k => own(v, k))
    && v.version === 1 && string(v.memberHash) && /^[0-9a-f]{64}$/.test(v.memberHash)
    && record(v.fields) && (Object.keys(v.fields).length > 0 || own(v, 'cover'))
    && Object.entries(v.fields).every(([k, e]) => ['title', 'artist'].includes(k) && validEvidence(e))
    && (!own(v, 'cover') || validCover(v.cover));

/** @typedef {{version: 1, source: 'musicbrainz', releaseGroupId: string, title: string, memberKeys: string[], memberHash: string}} AlbumIdentity */
/** @typedef {AlbumIdentity & {releaseId: string}} AlbumEdition */
/** @typedef {{version: 1, source: 'musicbrainz', releaseGroupId: string, releaseId: string, imageId: string, blob: string, memberKeys: string[], memberHash: string, suitability: 'album-art'}} AlbumArtwork */
/** @typedef {{version: 1, source: 'musicbrainz', recordingId: string, artists: {id:string,name:string}[], composers: {id:string,name:string}[], workIds: string[]}} RecordingCredits */
/** @typedef {{version: 1, kind: string, target: object, memberKeys: string[], memberHash: string}} AlbumRejection */
const memberHash = keys => require('crypto').createHash('sha256').update([...keys].sort().join('\n')).digest('hex');
const ALBUM_FIELDS = ['albumIdentity', 'albumEdition', 'albumArtwork', 'albumRejections'];
const uuid = x => string(x) && SOURCE_IDS.musicbrainz.test(x);
const imageId = x => string(x) && /^\d{1,20}$/.test(x);
const title = x => shortText(x) && !!x.trim();
const blob = x => string(x) && /^[0-9a-f]{64}\.(jpg|png|webp)$/.test(x);
const people = x => Array.isArray(x) && x.length <= 40 && new Set(x.map(p => p?.id)).size === x.length
    && x.every(p => exactKeys(p, ['id', 'name']) && uuid(p.id) && title(p.name));
const validCredits = v => exactKeys(v, ['version', 'source', 'recordingId', 'artists', 'composers', 'workIds']) && v.version === 1 && v.source === 'musicbrainz'
    && uuid(v.recordingId) && people(v.artists) && people(v.composers) && Array.isArray(v.workIds) && v.workIds.length <= 40
    && new Set(v.workIds).size === v.workIds.length && v.workIds.every(uuid);
const personalAlbum = g => ALBUM_FIELDS.some(f => own(g, f));

function validateAlbumDecisions(state, assets, groups, only) {
    const historicalGroups = new Map((state.albumHistory || []).map(g => [g.id, g]));
    const scope = v => Array.isArray(v.memberKeys) && v.memberKeys.length > 0 && v.memberKeys.length <= 200
        && v.memberKeys.every(k => assets.has(k) && compatible(assets.get(k), 'music'))
        && new Set(v.memberKeys).size === v.memberKeys.length
        && JSON.stringify(v.memberKeys) === JSON.stringify([...v.memberKeys].sort())
        && v.memberHash === memberHash(v.memberKeys);
    const manual = (d, valid, where) => check(exactKeys(d, ['origin', 'value']) && d.origin === 'manual' && valid(d.value), where);
    const identityKeys = ['version', 'source', 'releaseGroupId', 'title', 'memberKeys', 'memberHash'];
    const identity = (v, edition = false) => exactKeys(v, [...identityKeys, ...(edition ? ['releaseId'] : [])]) && v.version === 1
        && v.source === 'musicbrainz' && uuid(v.releaseGroupId) && title(v.title) && scope(v) && (!edition || uuid(v.releaseId));
    for (const g of [...groups.values(), ...(state.albumHistory || [])]) {
        if (!personalAlbum(g) || only && groups.get(g.id) === g && !only.groups.has(g.id)) continue;
        check(g.division === 'music' && g.role === 'set', 'album decision owner');
        if (own(g, 'albumIdentity')) manual(g.albumIdentity, v => identity(v), 'album identity');
        if (own(g, 'albumEdition')) manual(g.albumEdition, v => identity(v, true), 'album edition');
        if (own(g, 'albumArtwork')) manual(g.albumArtwork, v => exactKeys(v, ['version', 'source', 'releaseGroupId', 'releaseId', 'imageId', 'blob', 'memberKeys', 'memberHash', 'suitability'])
            && v.version === 1 && v.source === 'musicbrainz' && uuid(v.releaseGroupId) && uuid(v.releaseId) && imageId(v.imageId)
            && blob(v.blob) && scope(v) && v.suitability === 'album-art', 'album artwork');
        for (const field of ['albumEdition', 'albumArtwork']) if (g[field]) {
            const a = g[field].value, i = g.albumIdentity?.value;
            check(i && i.releaseGroupId === a.releaseGroupId && i.memberHash === a.memberHash, 'album identity compatibility');
        }
        if (g.albumEdition && g.albumArtwork) check(g.albumEdition.value.releaseId === g.albumArtwork.value.releaseId, 'artwork edition compatibility');
        if (own(g, 'albumRejections')) manual(g.albumRejections, list => Array.isArray(list) && list.length <= 200
            && new Set(list.map(v => JSON.stringify(v))).size === list.length && list.every(v => {
                if (!exactKeys(v, ['version', 'kind', 'target', 'memberKeys', 'memberHash']) || v.version !== 1 || !scope(v)) return false;
                const t = v.target;
                switch (v.kind) {
                    case 'release-group': case 'album-art': return exactKeys(t, ['releaseGroupId']) && uuid(t.releaseGroupId);
                    case 'edition': return exactKeys(t, ['releaseId']) && uuid(t.releaseId);
                    case 'artwork-image': return exactKeys(t, ['releaseId', 'imageId']) && uuid(t.releaseId) && imageId(t.imageId);
                    case 'recording': return exactKeys(t, ['assetKey', 'recordingId']) && v.memberKeys.includes(t.assetKey) && uuid(t.recordingId);
                    case 'placement': { const target = groups.get(t.groupId) || historicalGroups.get(t.groupId); return exactKeys(t, ['assetKey', 'groupId']) && v.memberKeys.includes(t.assetKey) && target?.division === 'music' && target?.role === 'set'; }
                    case 'label': return exactKeys(t, ['assetKey', 'label']) && v.memberKeys.includes(t.assetKey) && title(t.label);
                    default: return false;
                }
            }), 'album rejections');
    }
    for (const a of assets.values()) if (own(a, 'recordingCredits') && (!only || only.assets.has(a.key))) {
        check(compatible(a, 'music'), 'recording credits owner');
        manual(a.recordingCredits, validCredits, 'recording credits');
    }
}

// Test hook: counts unscoped (whole-library) walks.
const stats = { fullChecks: 0 };

// scope = { groups, sections, assets } (Sets of touched IDs) limits the per-entity checks to those entities and what points at them;
// global uniqueness (group/section/asset IDs, one placement per asset, exclusions) is still checked on every call. No scope = full walk.
// Key-to-index map of a validated base's assets, built once per base (the base must not be mutated after it was checked).
const baseIndexes = new WeakMap();
function baseAssets(state, base) {
    let index = baseIndexes.get(base.assets);
    if (!index) baseIndexes.set(base.assets, index = new Map(base.assets.map((a, i) => [a.key, i])));
    return { has: key => index.has(key), get: key => state.assets[index.get(key)], values: () => state.assets.values() };
}

// Walks rows against a fully validated base of the same length. A row that is the very same object as the base row at
// its index needs no global check (its key is already unique there); `shared` still sees it for scoped checks.
// A differing row must keep the base row's key, which keeps the whole key set (and uniqueness) equal to the base's.
// Returns false, before throwing anything a full walk would not, when that proof fails, so the caller walks fully.
function sameKeys(rows, baseRows, key, differing, shared) {
    if (rows.length !== baseRows.length) return false;
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i], was = baseRows[i];
        if (row === was) { shared?.(row); continue; }
        if (!record(row) || row[key] !== was[key]) return false;
        differing(row);
    }
    return true;
}

// scope.base (unit previews): a state validated by a full checkState and not mutated since; rows shared with it by
// reference skip the global walk, with exactly the same rejections as without it.
function checkState(state, scope) {
    if (!scope) stats.fullChecks++;
    const base = scope?.base;
    const inScope = (set, key) => !scope || set.has(key);
    check(record(state), 'state');
    if (state.albumHistory) check(Array.isArray(state.albumHistory) && state.albumHistory.length <= 200 && state.albumHistory.every(g => record(g) && id(g.id) && g.division === 'music' && g.role === 'set'), 'album history');
    for (const key of ['groups', 'sections', 'assets', 'placements', 'exclusions', 'pending']) check(Array.isArray(state[key]), key);
    const groups = new Map();
    for (const g of state.groups) {
        check(record(g) && id(g.id) && !groups.has(g.id), 'duplicate group ID');
        groups.set(g.id, g);
        if (!inScope(scope?.groups, g.id) && !(scope.groups.has(g.parent?.value))) continue;
        check(DIVISIONS.has(g.division) && ['umbrella', 'set'].includes(g.role), 'group division or role');
        decision(g.label, x => string(x) && !!x.trim(), 'group label');
        if (g.aliases) decision(g.aliases, x => Array.isArray(x) && x.every(string), 'aliases');
        if (g.metadata) decision(g.metadata, record, 'metadata');
        if (g.enrichment) {
            check(g.enrichment.origin === 'ai' && g.division === 'music' && g.role === 'set', 'enrichment owner');
            decision(g.enrichment, validEnrichment, 'enrichment');
        }
        if (g.parent) decision(g.parent, nullableId, 'group parent');
        if (g.section) decision(g.section, nullableId, 'group section');
        if (g.order) decision(g.order, optionalOrder, 'group order');
        if (g.color) decision(g.color, x => Number.isInteger(x) && x >= 0 && x <= 6, 'group colour');
        if (g.hidden) decision(g.hidden, x => x === true, 'group hidden');
        if (g.collage) decision(g.collage, x => Array.isArray(x) && x.length >= 1 && x.length <= 4 && new Set(x).size === x.length && x.every(id), 'group collage');
    }
    const sections = new Map();
    for (const s of state.sections) {
        check(record(s) && id(s.id) && !sections.has(s.id) && !groups.has(s.id) && groups.has(s.groupId), 'section reference or ID');
        sections.set(s.id, s);
        if (!inScope(scope?.sections, s.id) && !scope.groups.has(s.groupId)) continue;
        decision(s.label, string, 'section label');
        if (s.order) decision(s.order, optionalOrder, 'section order');
    }
    for (const g of groups.values()) {
        if (scope && !scope.groups.has(g.id) && !scope.groups.has(g.parent?.value)) continue;
        const parentId = g.parent?.value;
        const parent = parentId && groups.get(parentId);
        check(!parentId || (parent && parent.role === 'umbrella' && g.role === 'set' && parent.division === g.division), 'group parent');
        if (g.collage) check(g.role === 'umbrella' && g.collage.value.every(c => groups.get(c)?.parent?.value === g.id), 'group collage children');
        const sectionId = g.section?.value;
        check(!sectionId || (parent && sections.get(sectionId)?.groupId === parent.id), 'group section');
    }
    const assetRow = a => {
        if (!inScope(scope?.assets, a.key)) return;
        check(a.path === undefined || string(a.path), 'asset path');
        check(a.division === undefined || a.division === null || DIVISIONS.has(a.division), 'asset division');
        if (a.legacy) decision(a.legacy, record, 'asset legacy metadata');
        if (a.display) { check(a.display.origin === 'manual', 'display origin'); decision(a.display, v => record(v) && Object.keys(v).length === 1 && title(v.title), 'display metadata'); }
    };
    const assetHead = a => record(a) && id(a.key) && id(a.source) && id(a.kind);
    let assets = base && sameKeys(state.assets, base.assets, 'key', a => { check(assetHead(a), 'asset key'); assetRow(a); }) && baseAssets(state, base);
    if (!assets) {
        assets = new Map();
        for (const a of state.assets) {
            check(assetHead(a) && !assets.has(a.key), 'asset key');
            assets.set(a.key, a);
            assetRow(a);
        }
    }
    const placementRow = p => {
        if (scope && !scope.assets.has(p.assetKey) && !scope.groups.has(p.groupId?.value) && !scope.sections.has(p.section?.value)) return;
        decision(p.groupId, nullableId, 'placement group');
        if (p.section) decision(p.section, nullableId, 'placement section');
        if (p.order) decision(p.order, optionalOrder, 'placement order');
        const group = p.groupId.value && groups.get(p.groupId.value);
        check(!p.groupId.value || (group && compatible(assets.get(p.assetKey), group.division)), 'placement division or group');
        check(!p.section?.value || (group && sections.get(p.section.value)?.groupId === group.id), 'placement section owner');
    };
    // Shared rows stay unchecked by the global walk, but in-scope ones (e.g. members of a changed group) still get their scoped checks.
    if (!(base && sameKeys(state.placements, base.placements, 'assetKey', p => { check(assets.has(p.assetKey), 'asset placement'); placementRow(p); }, placementRow))) {
        const placed = new Set();
        for (const p of state.placements) {
            check(record(p) && assets.has(p.assetKey) && !placed.has(p.assetKey), 'asset placement');
            placed.add(p.assetKey);
            placementRow(p);
        }
    }
    const excluded = new Set();
    if (!(base && state.exclusions.length === base.exclusions.length && state.exclusions.every((e, i) => e === base.exclusions[i]))) for (const e of state.exclusions) {
        check(record(e) && assets.has(e.assetKey) && ['ungrouped', 'noUmbrella'].includes(e.kind), 'exclusion');
        if (inScope(scope?.assets, e.assetKey)) decision(e.decision, x => x === true, 'exclusion decision');
        check(!excluded.has(`${e.assetKey}|${e.kind}`), 'duplicate exclusion');
        excluded.add(`${e.assetKey}|${e.kind}`);
    }
    if (!scope) for (const p of state.pending) check(record(p) && id(p.map) && id(p.key) && own(p, 'value') && id(p.reason), 'pending legacy record');
    validateAlbumDecisions(state, assets, groups, scope);
}

function validateState(state) {
    checkState(state);
    return clone(state);
}

function enforceOrigin(before, after, origin) {
    check(ORIGINS.has(origin) && origin !== 'legacy', 'mutation origin');
    if (origin === 'manual') return;
    check(JSON.stringify(before.albumHistory) === JSON.stringify(after.albumHistory), 'protected album history');
    if (origin === 'ai') check(JSON.stringify(before.pending) === JSON.stringify(after.pending), 'protected pending legacy records');
    const by = (xs, key) => new Map(xs.map(x => [key(x), x]));
    for (const [name, key] of [['groups', x => x.id], ['sections', x => x.id], ['assets', x => x.key], ['placements', x => x.assetKey], ['exclusions', x => `${x.assetKey}|${x.kind}`]]) {
        const previous = by(before[name], key);
        const next = by(after[name], key);
        for (const old of before[name]) {
            const fresh = next.get(key(old));
            for (const [field, value] of Object.entries(old)) {
                if (!record(value) || !ORIGINS.has(value.origin) || !PROTECTED.has(value.origin)) continue;
                check(fresh && JSON.stringify(fresh[field]) === JSON.stringify(value), `protected ${name}.${field}`);
            }
        }
        for (const fresh of after[name]) {
            const old = previous.get(key(fresh));
            for (const [field, value] of Object.entries(fresh)) {
                if (!record(value) || !ORIGINS.has(value.origin)) continue;
                if (!old || JSON.stringify(old[field]) !== JSON.stringify(value)) check(value.origin === origin, `incorrect ${name}.${field} origin`);
            }
        }
    }
}

// A revision mismatch: the panel reads the code, not the words, to know it must refresh.
const staleError = message => Object.assign(new Error(message), { code: 'STALE' });

module.exports = { staleError, NAME_LIMIT, TAG_LIMIT, nameFits, DIVISIONS, TYPED_DIVISIONS, kindDivision, clean, checkState, stats, validateState, enforceOrigin, clone, sameJson, ALBUM_FIELDS, personalAlbum };
