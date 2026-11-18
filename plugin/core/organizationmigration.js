const crypto = require('crypto');
const { validateState, clone } = require('./organization');
const { showKey, seriesKey, GROUPS } = require('./foldergroups');

const choice = (value, origin) => ({ value, origin });
const lower = value => String(value).toLowerCase();
const DIVISION = { series: 'video', season: 'video', franchise: 'music', album: 'music', pack: 'sfx' };
const MAPS = ['shows', 'clips', 'kinds', 'episodeSeasons', 'seasons', 'albums', 'packs', 'franchise', 'single', 'nofranchise', 'mine', 'groupMeta', 'dividers', 'sections'];

// The input is a coherent legacy snapshot: inventory files, top-level groupFiles groups, overrides and covers.
function migrateLegacy(input) {
    if (!input || !Array.isArray(input.inventory) || !Array.isArray(input.groups)) throw new Error('Migration needs inventory and groups');
    const overrides = clone(input.groupOverrides || {});
    const covers = clone(input.coverOverrides || {});
    const state = { groups: [], sections: [], assets: [], placements: [], exclusions: [], pending: [] };
    const migration = { version: 1, original: { groupOverrides: overrides, coverOverrides: covers }, groupIds: {}, ambiguousGroupIds: [], unmatchedCovers: {} };
    const { fileKey, groupAsset } = require('./sources/folders');
    const byPath = new Map();
    const byKey = new Map();
    for (const raw of input.inventory) {
        const f = raw.asset || raw;
        const key = f.key || fileKey(f);
        if (byKey.has(key)) throw new Error(`Duplicate inventory asset: ${key}`);
        const assetPath = f.path || f.localFile;
        const p = assetPath && lower(assetPath);
        const legacy = {};
        if (p) for (const map of ['clips', 'kinds', 'episodeSeasons', 'albums', 'packs', 'franchise', 'single', 'nofranchise', 'dividers', 'sections']) if (Object.prototype.hasOwnProperty.call(overrides[map] || {}, p)) legacy[map] = clone(overrides[map][p]);
        const a = { key, source: f.source || 'folders', kind: f.kind, ...(assetPath ? { path: assetPath } : {}), division: f.division || f.category || (f.kind === 'video' ? 'video' : null), ...(Object.keys(legacy).length ? { legacy: choice(legacy, (overrides.mine || {})[p] ? 'manual' : 'legacy') } : {}) };
        state.assets.push(a);
        byKey.set(key, a);
        if (assetPath) byPath.set(p, a);
    }
    const placed = new Set();
    const groupCache = new Map();
    const sectionCache = new Map();
    const pathOrigin = p => (overrides.mine || {})[p] ? 'manual' : MAPS.some(map => map !== 'mine' && map !== 'groupMeta' && Object.prototype.hasOwnProperty.call(overrides[map] || {}, p)) ? 'legacy' : 'source';
    const section = (parent, label, rank, origin = 'source') => {
        const key = `${parent.id}\0${label}`;
        if (sectionCache.has(key)) return sectionCache.get(key);
        const s = { id: crypto.randomUUID(), groupId: parent.id, label: choice(label, origin), order: choice(rank, origin) };
        state.sections.push(s);
        sectionCache.set(key, s.id);
        return s.id;
    };
    const addGroup = (g, parent = null, rank = 0) => {
        if (groupCache.has(g)) return groupCache.get(g);
        const division = DIVISION[g.type];
        if (!division) throw new Error(`Unsupported legacy group: ${g.type}`);
        const children = g.type === 'franchise' ? g.albums || [] : g.type === 'series' ? g.seasons || [] : [];
        const paths = (g.files || []).map(f => lower(f.path));
        const meta = (overrides.groupMeta || {})[showKey(g.title)] || null;
        const showKeys = g.type === 'series' ? g.parts || [seriesKey(g)] : [];
        const origin = g.mine || meta?.mine || paths.some(p => pathOrigin(p) === 'manual') ? 'manual'
            : g.ai || g.hand || meta || paths.some(p => pathOrigin(p) === 'legacy') ? 'legacy' : 'source';
        const entry = {
            id: crypto.randomUUID(), division, role: children.length || g.type === 'franchise' || g.type === 'series' ? 'umbrella' : 'set',
            label: choice(g.title, origin), aliases: choice(Array.isArray(meta?.aliases) ? meta.aliases : [], origin),
            metadata: choice({ legacyType: g.type, artist: g.artist || '', number: g.number ?? null, group: g.group || '', tag: meta?.tag || '', typeHint: meta?.type || '', ...(g.evidence ? { evidence: clone(g.evidence) } : {}), legacyMeta: meta ? clone(meta) : null,
                shows: Object.fromEntries(showKeys.filter(k => Object.prototype.hasOwnProperty.call(overrides.shows || {}, k)).map(k => [k, overrides.shows[k]])),
                seasons: Object.fromEntries(showKeys.filter(k => Object.prototype.hasOwnProperty.call(overrides.seasons || {}, k)).map(k => [k, overrides.seasons[k]])) }, origin),
            parent: choice(parent?.id || null, origin), order: choice(rank, origin),
        };
        if (parent && (g.section || g.group)) {
            const names = parent._sectionNames || [];
            const label = g.section || g.group;
            entry.section = choice(section(parent, label, Math.max(0, names.indexOf(label)), origin), origin);
        }
        state.groups.push(entry);
        groupCache.set(g, entry);
        const old = groupAsset(g);
        for (const oldId of [g.legacyId, g.key, old.id, old.key].filter(Boolean)) {
            const key = `${division}:${oldId}`;
            if (migration.ambiguousGroupIds.includes(key)) continue;
            if (migration.groupIds[key] && migration.groupIds[key] !== entry.id) {
                delete migration.groupIds[key];
                migration.ambiguousGroupIds.push(key);
            } else migration.groupIds[key] = entry.id;
        }
        if (g.type === 'franchise') parentSectionNames(entry, g.sections || []);
        if (g.type === 'series') parentSectionNames(entry, GROUPS);
        children.forEach((child, i) => addGroup(child, entry, i));
        for (const [i, f] of (g.files || []).entries()) {
            const a = byPath.get(lower(f.path));
            if (!a || placed.has(a.key)) continue; // Parent files aggregate children; leaf placement wins below.
            const childOwns = children.some(child => (child.files || []).some(x => lower(x.path) === lower(f.path)));
            if (childOwns) continue;
            if (!a.division) a.division = division;
            if (a.division !== division) throw new Error(`Legacy group crosses divisions: ${a.key}`);
            const p = lower(f.path);
            state.placements.push({ assetKey: a.key, groupId: choice(entry.id, pathOrigin(p)), order: choice(i, 'source') });
            placed.add(a.key);
        }
        return entry;
    };
    function parentSectionNames(parent, names) {
        parent._sectionNames = names;
        names.forEach((name, i) => section(parent, name, i, 'legacy'));
    }
    input.groups.forEach((g, i) => addGroup(g, null, i));
    for (const a of state.assets) if (!placed.has(a.key)) state.placements.push({ assetKey: a.key, groupId: choice(null, a.path ? pathOrigin(lower(a.path)) : 'source') });
    for (const map of ['single', 'nofranchise']) for (const [p, value] of Object.entries(overrides[map] || {})) {
        const a = byPath.get(lower(p));
        if (a && value && (map !== 'single' || !state.placements.some(x => x.assetKey === a.key && x.groupId.value))) state.exclusions.push({ assetKey: a.key, kind: map === 'single' ? 'ungrouped' : 'noUmbrella', decision: choice(true, (overrides.mine || {})[p] ? 'manual' : 'legacy') });
    }
    const pathMaps = ['clips', 'kinds', 'episodeSeasons', 'albums', 'packs', 'franchise', 'single', 'nofranchise', 'dividers', 'sections'];
    for (const map of pathMaps) for (const [p, value] of Object.entries(overrides[map] || {})) {
        if (!byPath.has(lower(p))) state.pending.push({ map, key: p, value: clone(value), reason: 'asset absent from inventory' });
    }
    for (const map of ['shows', 'seasons']) for (const [key, value] of Object.entries(overrides[map] || {})) if (!state.groups.some(g => Object.prototype.hasOwnProperty.call(g.metadata.value[map], key))) state.pending.push({ map, key, value: clone(value), reason: 'group absent from inventory' });
    for (const [key, value] of Object.entries(overrides.groupMeta || {})) if (!state.groups.some(g => showKey(g.label.value) === key)) state.pending.push({ map: 'groupMeta', key, value: clone(value), reason: 'group absent from inventory' });
    for (const [key, value] of Object.entries(overrides.mine || {})) if (!byPath.has(lower(key)) && !state.groups.some(g => migration.groupIds[`video:${key}`] === g.id || migration.groupIds[`music:${key}`] === g.id || Object.prototype.hasOwnProperty.call(g.metadata.value.shows, key))) state.pending.push({ map: 'mine', key, value: clone(value), reason: 'asset or group absent from inventory' });
    for (const [oldId, cover] of Object.entries(covers)) if (!Object.keys(migration.groupIds).some(k => k.endsWith(`:${oldId}`))) migration.unmatchedCovers[oldId] = clone(cover);
    for (const group of state.groups) delete group._sectionNames;
    return { state: validateState(state), migration };
}

module.exports = { migrateLegacy };
