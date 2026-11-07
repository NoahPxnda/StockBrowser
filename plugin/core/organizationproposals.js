const { randomUUID } = require('node:crypto');
const { validateState, clone } = require('./organization');
const { episodeNumber } = require('./foldergroups');

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const fail = message => { throw new Error(`Invalid organization proposal: ${message}`); };
const assert = (condition, message) => { if (!condition) fail(message); };
const decision = value => ({ value, origin: 'ai' });
const label = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 120;
const divisions = new Set(['video', 'music', 'sfx', 'image', 'texture', 'gif']);
const fields = { group: new Set(['label', 'aliases', 'parent', 'section', 'order']), section: new Set(['label', 'order']), asset: new Set(['division']), placement: new Set(['groupId', 'section', 'order']) };

function proposalInput(doc, inventory, scope = 'all', target = null) {
    assert(doc && doc.state && Number.isInteger(doc.revision), 'organization unavailable');
    const state = validateState(doc.state);
    const allowedDivisions = scope === 'all' ? ['video', 'music', 'sfx'] : scope === 'audio' ? ['music', 'sfx'] : [scope];
    assert(allowedDivisions.every(d => divisions.has(d)), 'scope');
    const groupIds = target?.groupId ? new Set([target.groupId, ...state.groups.filter(g => g.parent?.value === target.groupId).map(g => g.id)]) : null;
    if (groupIds) assert(state.groups.some(g => g.id === target.groupId), 'group scope');
    const selected = target?.assetKeys ? new Set(target.assetKeys) : null;
    const placements = new Map(state.placements.map(p => [p.assetKey, p]));
    const assets = state.assets.filter(a => {
        if (selected && !selected.has(a.key)) return false;
        if (groupIds && !groupIds.has(placements.get(a.key)?.groupId.value)) return false;
        return a.kind === 'audio' ? scope === 'audio' || scope === 'all' || allowedDivisions.includes(a.division) : allowedDivisions.includes(a.division || a.kind);
    });
    if (selected) assert(assets.length === selected.size, 'unknown or out-of-scope asset');
    const keys = new Set(assets.map(a => a.key));
    const files = assets.map(a => {
        const meta = inventory.get(a.key) || {};
        const p = placements.get(a.key);
        return { id: a.key, kind: a.kind, division: a.division || null, name: meta.title || '', path: a.path || '', folder: a.path ? require('node:path').dirname(a.path) : '', album: meta.album || '', artist: meta.author || '', track: meta.track || '', disc: meta.disc || '', episode: a.kind === 'video' ? episodeNumber(meta.title || a.path || '') : null, groupId: p?.groupId.value || null, groupOrigin: p?.groupId.origin || null, sectionId: p?.section?.value || null, sectionOrigin: p?.section?.origin || null, excluded: state.exclusions.filter(e => e.assetKey === a.key).map(e => ({ kind: e.kind, origin: e.decision.origin })) };
    });
    const groups = state.groups.filter(g => allowedDivisions.includes(g.division)).map(g => ({ id: g.id, division: g.division, role: g.role, label: g.label.value, aliases: g.aliases?.value || [], parentId: g.parent?.value || null, sectionId: g.section?.value || null, origins: Object.fromEntries(Object.entries(g).filter(([,v]) => v?.origin).map(([k,v]) => [k,v.origin])) }));
    const sections = state.sections.filter(s => groups.some(g => g.id === s.groupId)).map(s => ({ id: s.id, groupId: s.groupId, label: s.label.value }));
    return { revision: doc.revision, scope, allowedDivisions, keys, writableGroups: groupIds, files, groups, sections, state };
}

// The model names only bounded, known tokens. New IDs are allocated by the host.
function compile(input, raw, state) {
    assert(raw && Array.isArray(raw.proposals) && raw.proposals.length <= 300, 'proposal list');
    const known = new Set([...input.groups.map(g => g.id), ...input.sections.map(s => s.id), ...input.keys]);
    const ids = new Set();
    const proposals = raw.proposals.map((row, index) => {
        assert(row && Array.isArray(row.create) && Array.isArray(row.changes) && Array.isArray(row.evidence) && row.evidence.length > 0, 'unit shape');
        assert(row.create.length <= 20 && row.changes.length <= 200, 'unit size');
        const id = randomUUID();
        const local = new Map();
        const create = row.create.map(g => {
            assert(g && typeof g.token === 'string' && /^new[0-9]{1,3}$/.test(g.token) && !local.has(g.token), 'new ID token');
            assert(['group', 'section'].includes(g.kind) && label(g.label), 'created item');
            if (g.kind === 'group') assert(input.allowedDivisions.includes(g.division) && ['set', 'umbrella'].includes(g.role), 'created group');
            const entry = { ...g, id: randomUUID() };
            local.set(g.token, entry);
            return entry;
        });
        const resolve = value => local.get(value)?.id || value;
        const affected = new Set();
        const changes = row.changes.map(c => {
            assert(c && fields[c.kind]?.has(c.field) && typeof c.id === 'string' && own(c, 'before') && own(c, 'after'), 'changed field');
            assert(known.has(c.id) || local.has(c.id), 'foreign ID');
            const target = local.get(c.id);
            assert(!target || target.kind === c.kind, 'new target kind');
            const item = { kind: c.kind, id: resolve(c.id), field: c.field, before: resolve(c.before), after: resolve(c.after) };
            assert(!ids.has(`${index}:${item.kind}:${item.id}:${item.field}`), 'duplicate field');
            ids.add(`${index}:${item.kind}:${item.id}:${item.field}`);
            affected.add(item.id);
            return item;
        });
        const evidence = row.evidence.map(resolve);
        assert(evidence.every(x => known.has(x) || create.some(g => g.id === x)), 'foreign evidence');
        assert(changes.length || create.length, 'empty unit');
        assert(evidence.some(x => input.keys.has(x) || affected.has(x)), 'unrelated evidence');
        return { id, name: label(row.name) ? row.name.trim() : create[0]?.label || 'Group changes', create, changes, evidence, affected: [...affected], why: String(row.why || '').slice(0, 300), status: 'changed' };
    });
    apply(state, input, proposals, proposals.map(p => ({ id: p.id, name: p.name })), false);
    return proposals;
}

function apply(state, input, proposals, picks, mutate = true) {
    assert(Array.isArray(picks), 'selection');
    const byId = new Map(proposals.map(p => [p.id, p]));
    const seen = new Set();
    const selected = picks.map(p => {
        assert(p && byId.has(p.id) && !seen.has(p.id), 'unknown or duplicate selection');
        seen.add(p.id);
        return byId.get(p.id);
    });
    const next = clone(state);
    const lookup = (kind, id) => next[`${kind}s`].find(x => (kind === 'asset' ? x.key : kind === 'placement' ? x.assetKey : x.id) === id);
    const changed = new Set();
    for (const p of selected) {
        for (const item of p.create) {
            if (item.kind === 'group') next.groups.push({ id: item.id, division: item.division, role: item.role, label: decision(item.label), ...(item.parent ? { parent: decision(p.create.find(x => x.token === item.parent)?.id || item.parent) } : {}) });
            else next.sections.push({ id: item.id, groupId: p.create.find(x => x.token === item.groupId)?.id || item.groupId, label: decision(item.label) });
        }
        for (const c of p.changes) {
            const item = lookup(c.kind, c.id);
            assert(item, 'missing target');
            assert((c.kind !== 'asset' && c.kind !== 'placement') || input.keys.has(c.id), 'scope escape');
            if (c.kind === 'group' || c.kind === 'section') {
                assert(input.allowedDivisions.includes(c.kind === 'group' ? item.division : next.groups.find(g => g.id === item.groupId)?.division), 'division escape');
                assert(!input.writableGroups || input.writableGroups.has(c.kind === 'group' ? c.id : item.groupId), 'group scope escape');
            }
            const current = item[c.field] && typeof item[c.field] === 'object' && own(item[c.field], 'value') ? item[c.field].value : item[c.field] ?? null;
            assert(JSON.stringify(current) === JSON.stringify(c.before), 'stale or contradictory field');
            assert(!['manual', 'legacy'].includes(item[c.field]?.origin), 'protected decision');
            if (c.kind === 'asset') {
                assert(item.kind === 'audio' && item.division == null && (c.after === null || ['music', 'sfx'].includes(c.after)), 'audio division');
                item.division = c.after;
            } else {
                if (c.kind === 'placement') assert(!next.exclusions.some(e => e.assetKey === c.id), 'excluded asset');
                assert(c.field !== 'label' || label(c.after), 'label');
                assert(c.field !== 'aliases' || Array.isArray(c.after) && c.after.length <= 20 && c.after.every(label), 'aliases');
                assert(c.field !== 'order' || c.after === null || Number.isFinite(c.after) && c.after >= 0, 'order');
                item[c.field] = decision(c.after);
            }
            changed.add(`${c.kind}:${c.id}:${c.field}`);
        }
    }
    validateState(next);
    for (const g of next.groups.filter(g => g.role === 'umbrella' && (selected.some(p => p.create.some(c => c.id === g.id)) || g.label.origin === 'ai' && selected.some(p => p.changes.some(c => c.field === 'parent' && c.before === g.id))))) {
        const children = next.groups.filter(c => c.parent?.value === g.id && next.placements.some(p => p.groupId.value === c.id));
        assert(children.length >= 2, 'single-child umbrella');
    }
    if (mutate) Object.assign(state, next);
    return { changed: changed.size, unchanged: picks.length - selected.length };
}

module.exports = { proposalInput, compile, apply };
