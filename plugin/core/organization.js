const DIVISIONS = new Set(['video', 'music', 'sfx', 'image', 'texture', 'gif']);
const ORIGINS = new Set(['manual', 'ai', 'source', 'legacy']);
const PROTECTED = new Set(['manual', 'legacy']);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const record = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const check = (ok, message) => { if (!ok) throw new Error(`Invalid organization: ${message}`); };
const clone = value => structuredClone(value);

/** @typedef {'manual'|'ai'|'source'|'legacy'} Origin */
/** @typedef {{value: *, origin: Origin}} Decision */
/** @typedef {{id: string, division: string, role: 'umbrella'|'set', label: Decision, aliases?: Decision, metadata?: Decision, parent?: Decision, section?: Decision, order?: Decision}} OrganizationGroup */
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
const assetDivision = a => a.division ?? (a.kind === 'video' ? 'video' : null);
const compatible = (a, division) => {
    if (assetDivision(a) !== division) return false;
    return division === 'video' ? a.kind === 'video'
        : division === 'music' || division === 'sfx' ? a.kind === 'audio'
            : ['image', 'texture', 'gif'].includes(division) ? a.kind === 'image' || a.kind === 'gif' : false;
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

function validateState(state) {
    check(record(state), 'state');
    for (const key of ['groups', 'sections', 'assets', 'placements', 'exclusions', 'pending']) check(Array.isArray(state[key]), key);
    const groups = new Map();
    for (const g of state.groups) {
        check(record(g) && id(g.id) && !groups.has(g.id), 'duplicate group ID');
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
        groups.set(g.id, g);
    }
    const sections = new Map();
    for (const s of state.sections) {
        check(record(s) && id(s.id) && !sections.has(s.id) && !groups.has(s.id) && groups.has(s.groupId), 'section reference or ID');
        decision(s.label, string, 'section label');
        if (s.order) decision(s.order, optionalOrder, 'section order');
        sections.set(s.id, s);
    }
    for (const g of groups.values()) {
        const parentId = g.parent?.value;
        const parent = parentId && groups.get(parentId);
        check(!parentId || (parent && parent.role === 'umbrella' && g.role === 'set' && parent.division === g.division), 'group parent');
        const sectionId = g.section?.value;
        check(!sectionId || (parent && sections.get(sectionId)?.groupId === parent.id), 'group section');
    }
    const assets = new Map();
    for (const a of state.assets) {
        check(record(a) && id(a.key) && id(a.source) && id(a.kind) && !assets.has(a.key), 'asset key');
        check(a.path === undefined || string(a.path), 'asset path');
        check(a.division === undefined || a.division === null || DIVISIONS.has(a.division), 'asset division');
        if (a.legacy) decision(a.legacy, record, 'asset legacy metadata');
        assets.set(a.key, a);
    }
    const placed = new Set();
    for (const p of state.placements) {
        check(record(p) && assets.has(p.assetKey) && !placed.has(p.assetKey), 'asset placement');
        placed.add(p.assetKey);
        decision(p.groupId, nullableId, 'placement group');
        if (p.section) decision(p.section, nullableId, 'placement section');
        if (p.order) decision(p.order, optionalOrder, 'placement order');
        const group = p.groupId.value && groups.get(p.groupId.value);
        check(!p.groupId.value || (group && compatible(assets.get(p.assetKey), group.division)), 'placement division or group');
        check(!p.section?.value || (group && sections.get(p.section.value)?.groupId === group.id), 'placement section owner');
    }
    const excluded = new Set();
    for (const e of state.exclusions) {
        check(record(e) && assets.has(e.assetKey) && ['ungrouped', 'noUmbrella'].includes(e.kind), 'exclusion');
        decision(e.decision, x => x === true, 'exclusion decision');
        check(!excluded.has(`${e.assetKey}|${e.kind}`), 'duplicate exclusion');
        excluded.add(`${e.assetKey}|${e.kind}`);
    }
    for (const p of state.pending) check(record(p) && id(p.map) && id(p.key) && own(p, 'value') && id(p.reason), 'pending legacy record');
    return clone(state);
}

function enforceOrigin(before, after, origin, reviewUngrouped = new Set()) {
    check(ORIGINS.has(origin) && origin !== 'legacy', 'mutation origin');
    if (origin === 'manual') return;
    if (origin === 'ai') check(JSON.stringify(before.pending) === JSON.stringify(after.pending), 'protected pending legacy records');
    const ungrouped = state => new Set(state.exclusions.filter(e => e.kind === 'ungrouped').map(e => e.assetKey));
    const beforeUngrouped = ungrouped(before), afterUngrouped = ungrouped(after);
    const placed = new Set(after.placements.filter(p => p.groupId.origin === 'ai' && p.groupId.value !== null).map(p => p.assetKey));
    // Explicit review releases only a manual ungrouped choice replaced by an accepted AI placement.
    const released = new Set(before.placements.filter(p => origin === 'ai' && reviewUngrouped.has(p.assetKey)
        && p.groupId.origin === 'manual' && p.groupId.value === null
        && beforeUngrouped.has(p.assetKey) && placed.has(p.assetKey) && !afterUngrouped.has(p.assetKey)).map(p => p.assetKey));
    const by = (xs, key) => new Map(xs.map(x => [key(x), x]));
    for (const [name, key] of [['groups', x => x.id], ['sections', x => x.id], ['assets', x => x.key], ['placements', x => x.assetKey], ['exclusions', x => `${x.assetKey}|${x.kind}`]]) {
        const previous = by(before[name], key);
        const next = by(after[name], key);
        for (const old of before[name]) {
            const fresh = next.get(key(old));
            for (const [field, value] of Object.entries(old)) {
                if (!record(value) || !ORIGINS.has(value.origin) || !PROTECTED.has(value.origin)) continue;
                if (released.has(old.assetKey) && (name === 'placements' && field === 'groupId'
                    || name === 'exclusions' && old.kind === 'ungrouped')) continue;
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

module.exports = { DIVISIONS, validateState, enforceOrigin, clone };
