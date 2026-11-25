const { randomUUID } = require('node:crypto');
const { validateState, checkState, clone, personalAlbum } = require('./organization');
const { episodeNumber } = require('./foldergroups');

const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const fail = message => { throw new Error(`Invalid organization proposal: ${message}`); };
const assert = (condition, message) => { if (!condition) fail(message); };
const decision = value => ({ value, origin: 'ai' });
const label = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 120;
const franchiseKey = value => String(value).trim().toLowerCase().replace(/[’`]/g, "'").replace(/\s+/g, ' ');
const divisions = new Set(['video', 'music', 'sfx', 'image', 'texture', 'gif']);
const fields = { group: new Set(['label', 'aliases', 'parent', 'section', 'order']), section: new Set(['label', 'order']), asset: new Set(['division']), placement: new Set(['groupId', 'section', 'order']) };

function proposalInput(doc, inventory, scope = 'all', target = null) {
    assert(doc && doc.state && Number.isInteger(doc.revision), 'organization unavailable');
    const state = validateState(doc.state);
    const allowedDivisions = Array.isArray(scope) ? scope : scope === 'all' ? [...divisions] : scope === 'audio' ? ['music', 'sfx'] : [scope];
    assert(allowedDivisions.every(d => divisions.has(d)), 'scope');
    assert(!target || (!target.groupId !== !target.assetKeys), 'target');
    const root = target?.groupId && state.groups.find(g => g.id === target.groupId);
    if (target?.groupId) assert(root && allowedDivisions.includes(root.division), 'group scope');
    const groupIds = root ? new Set([root.id, ...state.groups.filter(g => g.parent?.value === root.id).map(g => g.id)]) : null;
    if (target?.assetKeys) assert(Array.isArray(target.assetKeys) && target.assetKeys.length > 0 && new Set(target.assetKeys).size === target.assetKeys.length, 'asset scope');
    const selected = target?.assetKeys ? new Set(target.assetKeys) : null;
    const placements = new Map(state.placements.map(p => [p.assetKey, p]));
    const assets = state.assets.filter(a => {
        if (selected && !selected.has(a.key)) return false;
        if (groupIds && !groupIds.has(placements.get(a.key)?.groupId.value)) return false;
        return a.kind === 'audio' ? scope === 'audio' || scope === 'all' || allowedDivisions.includes(a.division) : allowedDivisions.includes(a.division || a.kind);
    });
    if (selected) assert(assets.length === selected.size, 'unknown or out-of-scope asset');
    const keys = new Set(assets.map(a => a.key));
    const exclusionsByAsset = new Map();
    for (const e of state.exclusions) { const list = exclusionsByAsset.get(e.assetKey); if (list) list.push(e); else exclusionsByAsset.set(e.assetKey, [e]); }
    const files = assets.map(a => {
        const meta = inventory.get(a.key) || {};
        const p = placements.get(a.key);
        const facts = {};
        for (const field of ['duration', 'width', 'height']) {
            if (typeof meta[field] === 'number' && Number.isFinite(meta[field]) && (field === 'duration' ? meta[field] >= 0 : meta[field] > 0)) facts[field] = meta[field];
        }
        for (const [field, max] of [['genre', 120], ['description', 500]]) {
            if (typeof meta[field] === 'string' && meta[field].trim()) facts[field] = meta[field].trim().slice(0, max);
        }
        if ((typeof meta.year === 'string' || typeof meta.year === 'number') && /^[0-9]{4}$/.test(String(meta.year))) facts.year = String(meta.year);
        return { ...facts, id: a.key, kind: a.kind, division: a.division || null, name: meta.title || '', path: a.path || '', folder: a.path ? require('node:path').dirname(a.path) : '', album: meta.album || '', artist: meta.author || '', track: meta.track || '', disc: meta.disc || '', episode: a.kind === 'video' ? episodeNumber(meta.title || a.path || '') : null, groupId: p?.groupId.value || null, groupOrigin: p?.groupId.origin || null, sectionId: p?.section?.value || null, sectionOrigin: p?.section?.origin || null, excluded: (exclusionsByAsset.get(a.key) || []).map(e => ({ kind: e.kind, origin: e.decision.origin })) };
    });
    const groups = state.groups.filter(g => allowedDivisions.includes(g.division)).map(g => ({ id: g.id, division: g.division, role: g.role, label: g.label.value, aliases: g.aliases?.value || [], parentId: g.parent?.value || null, sectionId: g.section?.value || null, origins: Object.fromEntries(Object.entries(g).filter(([,v]) => v?.origin).map(([k,v]) => [k,v.origin])) }));
    const sections = state.sections.filter(s => groups.some(g => g.id === s.groupId)).map(s => ({ id: s.id, groupId: s.groupId, label: s.label.value }));
    return { revision: doc.revision, scope, allowedDivisions, keys, writableGroups: groupIds, selectedItems: !!selected, targetGroupId: root?.id || null, files, groups, sections, state };
}

// Leftovers mode: only what folder evidence could not decide. Loose files and members of medium/low set groups
// nobody decided by hand; every group of the scope stays visible by name only (setNames), for franchise proposals.
function leftoverInput(input) {
    const groups = new Map(input.state.groups.map(g => [g.id, g]));
    const handMade = x => Object.values(x || {}).some(v => protectedOrigin(v?.origin));
    const weak = g => g && g.role === 'set' && ['medium', 'low'].includes(g.metadata?.value?.evidence?.level) && !g.metadata.value.reviewed && !handMade(g);
    const files = input.files.filter(f => !f.excluded.length && !protectedOrigin(f.groupOrigin) && !protectedOrigin(f.sectionOrigin)
        && (!f.groupId || weak(groups.get(f.groupId))));
    const count = new Map();
    for (const p of input.state.placements) if (p.groupId.value) count.set(p.groupId.value, (count.get(p.groupId.value) || 0) + 1);
    for (const g of input.state.groups) if (g.parent?.value) count.set(g.parent.value, (count.get(g.parent.value) || 0) + 1);
    // Short hints for fan works with unrelated names: the set's shared folder (last two levels, no user name) and its usual artist.
    const members = new Map();
    for (const f of input.files) if (f.groupId) { if (!members.has(f.groupId)) members.set(f.groupId, []); members.get(f.groupId).push(f); }
    const hints = id => {
        const list = members.get(id) || [], out = {};
        const folders = new Set(list.map(f => f.folder));
        if (list.length && folders.size === 1 && list[0].folder) {
            const folder = require('./organize').stripProfile(list[0].folder).split(/[\\/]/).filter(Boolean).slice(-2).join('/');
            if (folder && folder !== '~') out.folder = folder.slice(0, 60);
        }
        const artists = new Map();
        for (const f of list) if (f.artist) artists.set(f.artist, (artists.get(f.artist) || 0) + 1);
        const artist = [...artists].sort((x, y) => y[1] - x[1])[0]?.[0];
        if (artist) out.artist = String(artist).slice(0, 60);
        return out;
    };
    const setNames = input.state.groups.filter(g => input.allowedDivisions.includes(g.division))
        .map(g => ({ id: g.id, label: g.label.value, role: g.role, division: g.division, count: count.get(g.id) || 0, parent: g.parent?.value || null, ...hints(g.id) }));
    return { ...input, files, keys: new Set(files.map(f => f.id)), setNames, leftovers: true };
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
        return { id, name: label(row.name) ? row.name.trim() : create[0]?.label || 'Group changes', create, changes, evidence, affected: [...affected], why: String(row.why || '').slice(0, 300), status: 'changed', fromFix: row.fromFix === true };
    });
    apply(state, input, proposals, proposals.map(p => ({ id: p.id, name: p.name })), false);
    for (const proposal of proposals) apply(state, input, proposals, [{ id: proposal.id }], false);
    return proposals;
}

// opts.fullCheck (tests and the whole-list safety pass) validates the entire library instead of only what the selected proposals touch.
function apply(state, input, proposals, picks, mutate = true, final = false, opts = {}) {
    assert(Array.isArray(picks), 'selection');
    const byId = new Map(proposals.map(p => [p.id, p]));
    const seen = new Set();
    const selected = picks.map(p => {
        assert(p && byId.has(p.id) && !seen.has(p.id), 'unknown or duplicate selection');
        seen.add(p.id);
        return byId.get(p.id);
    });
    // apply() only replaces whole fields on assets and placements, so a one-level row copy is enough; the small collections are cloned fully.
    // opts.share (unit previews): rows are copied on first write, groups and sections one level deep, the rest is shared with state.
    // apply() must never write into a nested object (e.g. group.parent.value), or shared state leaks.
    const share = opts.share === true;
    const next = share
        ? { ...state, assets: [...state.assets], placements: [...state.placements], groups: state.groups.map(g => ({ ...g })), sections: state.sections.map(s => ({ ...s })) }
        : { ...clone({ ...state, assets: [], placements: [] }), assets: state.assets.map(a => ({ ...a })), placements: state.placements.map(p => ({ ...p })) };
    const owned = new Set();
    // Indexed by first match (same as find); group/section indexes are dropped when this loop creates new ones.
    const index = {};
    const lookup = (kind, id) => {
        const rows = next[`${kind}s`], byPosition = share && (kind === 'asset' || kind === 'placement');
        if (!index[kind]) {
            index[kind] = new Map();
            rows.forEach((x, i) => { const k = kind === 'asset' ? x.key : kind === 'placement' ? x.assetKey : x.id; if (!index[kind].has(k)) index[kind].set(k, byPosition ? i : x); });
        }
        const hit = index[kind].get(id);
        if (!byPosition || hit === undefined) return hit;
        if (!owned.has(rows[hit])) { rows[hit] = { ...rows[hit] }; owned.add(rows[hit]); }
        return rows[hit];
    };
    const changed = new Set();
    // opts.base: a fully checked state this one shares rows with (see checkState scope.base).
    const scope = { groups: new Set(), sections: new Set(), assets: new Set(), base: opts.base };
    const touch = (kind, ...ids) => { for (const v of ids) if (v) scope[kind].add(v); };
    for (const p of selected) {
        for (const c of p.create) touch(c.kind === 'group' ? 'groups' : 'sections', c.id);
        for (const c of p.changes) {
            if (c.kind === 'asset') touch('assets', c.id);
            else if (c.kind === 'placement') {
                touch('assets', c.id);
                if (c.field === 'groupId') touch('groups', c.before, c.after);
                if (c.field === 'section') touch('sections', c.before, c.after);
            } else if (c.kind === 'group') {
                touch('groups', c.id);
                if (c.field === 'parent') touch('groups', c.before, c.after);
                if (c.field === 'section') touch('sections', c.before, c.after);
            } else touch('sections', c.id);
        }
    }
    const verify = () => checkState(next, opts.fullCheck ? undefined : scope);
    const rejections = [...state.groups, ...(state.albumHistory || [])].flatMap(g => g.albumRejections?.value || []);
    for (const p of selected) {
        const evidenceKeys = [...new Set(p.evidence.filter(k => input.keys.has(k)))];
        const evidenceHash = rejections.length && require('./enrichment').memberHash(evidenceKeys);
        const scopedRejections = rejections.filter(r => r.memberHash === evidenceHash);
        for (const item of p.create) {
            delete index[item.kind];
            if (item.kind === 'group') next.groups.push({ id: item.id, division: item.division, role: item.role, label: decision(item.label), ...(item.parent ? { parent: decision(p.create.find(x => x.token === item.parent)?.id || item.parent) } : {}) });
            else next.sections.push({ id: item.id, groupId: p.create.find(x => x.token === item.groupId)?.id || item.groupId, label: decision(item.label) });
        }
        for (const c of p.changes) {
            assert(!scopedRejections.some(r => r.kind === 'placement' && c.kind === 'placement' && c.field === 'groupId'
                && r.target.assetKey === c.id && r.target.groupId === c.after
                || r.kind === 'label' && c.kind === 'group' && c.field === 'label' && r.target.label === c.after
                && evidenceKeys.includes(r.target.assetKey) && state.placements.some(p => p.assetKey === r.target.assetKey && p.groupId.value === c.id)), 'saved scoped rejection');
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
    // Moving a placement or reparenting a group strands any section that stays behind (sections are
    // owned by the old group). The manual editor clears it on move, so the AI path does too — but a
    // protected (manual/legacy) section is never dropped silently: that edit is rejected.
    for (const c of selected.flatMap(p => p.changes)) {
        if (c.kind === 'placement' && c.field === 'groupId') {
            const placement = lookup('placement', c.id);
            const orphaned = placement?.section?.value && next.sections.find(s => s.id === placement.section.value)?.groupId !== next.groups.find(g => g.id === placement.groupId.value)?.id;
            if (orphaned) {
                assert(!['manual', 'legacy'].includes(placement.section.origin), 'protected section');
                delete placement.section;
            }
        } else if (c.kind === 'group' && c.field === 'parent') {
            const group = lookup('group', c.id);
            const orphaned = group?.section?.value && next.sections.find(s => s.id === group.section.value)?.groupId !== next.groups.find(g => g.id === group.parent?.value)?.id;
            if (orphaned) {
                assert(!['manual', 'legacy'].includes(group.section.origin), 'protected section');
                delete group.section;
            }
        }
    }
    verify();
    const createdGroups = new Set(selected.flatMap(p => p.create.filter(c => c.kind === 'group').map(c => c.id)));
    if (final) {
        const used = new Set(next.placements.map(p => p.groupId.value));
        for (const g of next.groups) if (g.parent?.value) used.add(g.parent.value);
        for (const g of next.groups) {
            if (!createdGroups.has(g.id)) continue;
            assert(used.has(g.id), 'unused draft group');
            if (g.role === 'set') {
                assert(new Set(next.placements.filter(p => p.groupId.value === g.id).map(p => p.assetKey)).size >= 2,
                    g.division === 'music' ? 'single-track album' : 'single-file group');
            }
        }
        // Only groups emptied by this transaction are eligible; accepted details and protected fields survive.
        const emptied = new Set(selected.flatMap(p => p.changes.filter(c => c.kind === 'placement' && c.field === 'groupId' && c.before).map(c => c.before)));
        // A folder umbrella whose albums all moved under an AI franchise is empty too; they live on as a section there.
        const emptiedParents = new Set(selected.flatMap(p => p.changes.filter(c => c.kind === 'group' && c.field === 'parent' && c.before).map(c => c.before)));
        const removableGroups = new Set(next.groups.filter(g => (emptied.has(g.id) && g.label.origin === 'ai' || emptiedParents.has(g.id) && g.role === 'umbrella' && ['ai', 'source'].includes(g.label.origin)) && !used.has(g.id)
            && input.allowedDivisions.includes(g.division) && (!input.writableGroups || input.writableGroups.has(g.id))
            && !g.enrichment && !Object.values(g).some(v => ['manual', 'legacy'].includes(v?.origin))
            && !next.sections.some(s => s.groupId === g.id && Object.values(s).some(v => ['manual', 'legacy'].includes(v?.origin)))).map(g => g.id));
        next.groups = next.groups.filter(g => !removableGroups.has(g.id));
        next.sections = next.sections.filter(s => !removableGroups.has(s.groupId));
        for (const v of removableGroups) scope.groups.add(v);
        verify();
    }
    // Only collapse draft parents: existing IDs and manual decisions remain authoritative.
    const parents = new Map();
    for (const g of [...next.groups].sort((a, b) => Number(createdGroups.has(a.id)) - Number(createdGroups.has(b.id)))) {
        if (g.role !== 'umbrella') continue;
        const key = `${g.division}:${franchiseKey(g.label.value)}`;
        const target = parents.get(key);
        if (!target) { parents.set(key, g); continue; }
        if (!createdGroups.has(g.id)) continue;
        touch('groups', g.id, target.id);
        for (const child of next.groups) if (child.parent?.value === g.id) { child.parent = { ...child.parent, value: target.id }; touch('groups', child.id); }
        for (const section of next.sections) if (section.groupId === g.id) { section.groupId = target.id; touch('sections', section.id); }
        next.groups = next.groups.filter(v => v.id !== g.id);
    }
    verify();
    for (const g of next.groups.filter(g => g.role === 'umbrella' && (selected.some(p => p.create.some(c => c.id === g.id)) || g.label.origin === 'ai' && selected.some(p => p.changes.some(c => c.field === 'parent' && c.before === g.id))))) {
        const children = next.groups.filter(c => c.parent?.value === g.id && next.placements.some(p => p.groupId.value === c.id));
        assert(children.length >= 2, 'single-child umbrella');
    }
    if (mutate) Object.assign(state, next);
    return { changed: changed.size, unchanged: picks.length - selected.length, state: next };
}

const protectedOrigin = origin => origin === 'manual' || origin === 'legacy';
const removable = (field, mode, includeProtected) => field && (includeProtected || (mode === 'rebuild' ? field.origin === 'ai' : !protectedOrigin(field.origin)));

function clearScope(state, input, { mode, includeProtected = false, keys = input.keys, groupIds = null } = {}) {
    assert(mode === 'remove' || mode === 'rebuild', 'candidate mode');
    const next = clone(state);
    const writable = groupIds || (input.selectedItems ? new Set() : input.writableGroups || new Set(next.groups.filter(g => input.allowedDivisions.includes(g.division)).map(g => g.id)));
    const removedKeys = new Set();
    for (const p of next.placements) {
        if (!keys.has(p.assetKey)) continue;
        if (personalAlbum(state.groups.find(g => g.id === p.groupId.value) || {})) continue;
        if (removable(p.groupId, mode, includeProtected) && (includeProtected || !protectedOrigin(p.section?.origin))) {
            if (p.groupId.value !== null) removedKeys.add(p.assetKey);
            p.groupId = { value: null, origin: mode === 'remove' ? 'manual' : 'ai' };
            if (removable(p.section, mode, includeProtected)) delete p.section;
        }
        if (removable(p.order, mode, includeProtected)) delete p.order;
    }
    if (mode === 'remove') {
        for (const key of removedKeys) {
            const existing = next.exclusions.find(e => e.assetKey === key && e.kind === 'ungrouped');
            if (existing) existing.decision = { value: true, origin: 'manual' };
            else next.exclusions.push({ assetKey: key, kind: 'ungrouped', decision: { value: true, origin: 'manual' } });
        }
    }
    next.exclusions = next.exclusions.filter(e => !keys.has(e.assetKey) || e.kind === 'ungrouped' && !(mode === 'rebuild' && includeProtected) || !removable(e.decision, mode, includeProtected));
    for (const g of next.groups) {
        if (!writable.has(g.id)) continue;
        if (personalAlbum(g)) continue;
        // Accepted album details (host-written provenance) outlive grouping resets: keep the artist with its owner.
        for (const field of ['aliases', 'metadata', 'order']) if (removable(g[field], mode, includeProtected) && !(field === 'metadata' && g.enrichment)) delete g[field];
        if (removable(g.section, mode, includeProtected)) delete g.section;
        if (g.parent?.value && removable(g.parent, mode, includeProtected) && !g.section?.value) g.parent = { value: null, origin: mode === 'remove' ? 'manual' : 'ai' };
    }
    for (const s of next.sections) if (writable.has(s.groupId) && removable(s.order, mode, includeProtected)) delete s.order;
    let changed;
    do {
        changed = false;
        const used = new Set([...next.placements.map(p => p.groupId.value), ...next.groups.map(g => g.parent?.value)]);
        const deleted = new Set(next.groups.filter(g => writable.has(g.id) && (mode !== 'rebuild' || g.id !== input.targetGroupId) && !used.has(g.id) && !g.enrichment && !personalAlbum(g) && removable(g.label, mode, includeProtected)
            && (includeProtected || !Object.values(state.groups.find(x => x.id === g.id) || g).some(v => v?.origin && protectedOrigin(v.origin)))).map(g => g.id));
        if (deleted.size) {
            next.groups = next.groups.filter(g => !deleted.has(g.id));
            next.sections = next.sections.filter(s => !deleted.has(s.groupId));
            changed = true;
        }
    } while (changed);
    next.sections = next.sections.filter(s => next.groups.some(g => g.id === s.groupId)
        && (next.groups.some(g => g.section?.value === s.id) || !writable.has(s.groupId) || !removable(s.label, mode, includeProtected)
            || !includeProtected && Object.values(s).some(v => v?.origin && protectedOrigin(v.origin))));
    validateState(next);
    return next;
}

function stateDiff(before, after) {
    const changes = [];
    const compare = (kind, id, a, b) => {
        if (a === b) return;
        const fields = a ? Object.keys(a) : [];
        if (b) for (const field of Object.keys(b)) if (!a || !Object.hasOwn(a, field)) fields.push(field);
        for (const field of fields) {
            if (a?.[field] === b?.[field] || JSON.stringify(a?.[field]) === JSON.stringify(b?.[field])) continue;
            const entry = value => ({ kind, id, field, value: value && typeof value === 'object' && !Array.isArray(value) && 'value' in value ? value.value ?? null : value ?? null, origin: value?.origin || null });
            changes.push({ before: entry(a?.[field]), after: entry(b?.[field]) });
        }
    };
    for (const [kind, key] of [['group', 'id'], ['section', 'id'], ['placement', 'assetKey'], ['exclusion', 'assetKey']]) {
        const rowKey = x => x[key] + (kind === 'exclusion' ? `:${x.kind}` : '');
        const xs = before[`${kind}s`], ys = after[`${kind}s`];
        // Same rows in the same order (the common preview case): walk by index, no Maps. Keys are unique, so the order matches the Map path.
        if (xs.length === ys.length && xs.every((x, i) => rowKey(x) === rowKey(ys[i]))) {
            xs.forEach((x, i) => compare(kind, rowKey(x), x, ys[i]));
            continue;
        }
        const prior = new Map(xs.map(x => [rowKey(x), x]));
        const next = new Map(ys.map(x => [rowKey(x), x]));
        for (const id of new Set([...prior.keys(), ...next.keys()])) compare(kind, id, prior.get(id), next.get(id));
    }
    return changes;
}

// Compare committed grouping context, including inherited names and sections, without exposing paths.
/** @param {import('./organization').OrganizationState} before
 * @param {import('./organization').OrganizationState} after
 * @returns {{affectedAssetKeys: string[], affectedGroupIds: string[]}} */
function affectedGrouping(before, after) {
    const assets = new Set(), groups = new Set();
    const index = state => ({ assets: new Map(state.assets.map(a => [a.key, a])), groups: new Map(state.groups.map(g => [g.id, g])),
        sections: new Map(state.sections.map(s => [s.id, s])), placements: new Map(state.placements.map(p => [p.assetKey, p])) });
    const old = index(before), next = index(after);
    const chain = (view, id) => {
        const rows = [], seen = new Set();
        while (id && !seen.has(id)) {
            seen.add(id);
            const g = view.groups.get(id);
            if (!g) break;
            rows.push(g); id = g.parent?.value;
        }
        return rows;
    };
    const mark = (view, id) => chain(view, id).forEach(g => groups.add(g.id));
    const context = (view, key) => {
        const p = view.placements.get(key);
        return JSON.stringify([view.assets.get(key)?.division, p, view.sections.get(p?.section?.value), chain(view, p?.groupId.value).map(g =>
            [g.id, g.label, g.aliases, g.parent, g.section, g.order, view.sections.get(g.section?.value)])]);
    };
    for (const key of new Set([...old.placements.keys(), ...next.placements.keys()])) {
        if (context(old, key) === context(next, key)) continue;
        assets.add(key); mark(old, old.placements.get(key)?.groupId.value); mark(next, next.placements.get(key)?.groupId.value);
    }
    for (const { before: a, after: b } of stateDiff(before, after)) {
        if (a.kind === 'group') { mark(old, a.id); mark(next, a.id); }
        if (a.kind === 'section') {
            mark(old, old.sections.get(a.id)?.groupId); mark(next, next.sections.get(b.id)?.groupId);
        }
    }
    return { affectedAssetKeys: [...assets], affectedGroupIds: [...groups].filter(id => next.groups.has(id)) };
}

function displayDiff(diff, input, before, after, fileNames = new Map(input.files.map(f => [f.id, f.name || f.path || f.id]))) {
    // Same precedence as one merged Map (sections, then groups, then files); a section label can be '', so test with has().
    const namesOf = state => {
        const groups = new Map(state.groups.map(g => [g.id, g.label.value])), sections = new Map(state.sections.map(s => [s.id, s.label.value]));
        return { get: id => sections.has(id) ? sections.get(id) : groups.has(id) ? groups.get(id) : fileNames.get(id) };
    };
    const beforeNames = namesOf(before), afterNames = namesOf(after);
    const decorate = (row, names) => {
        const subject = names.get(row.id.split(':')[0]) || row.id;
        const value = row.value === null ? 'None' : typeof row.value === 'string' ? names.get(row.value) || row.value
            : Array.isArray(row.value) ? row.value.join(', ') : typeof row.value === 'object' ? JSON.stringify(row.value) : String(row.value);
        return { ...row, subject, displayValue: value, display: `${subject} · ${row.field}: ${value}` };
    };
    const rows = { before: diff.map(x => decorate(x.before, beforeNames)), after: diff.map(x => decorate(x.after, afterNames)) };
    return { ...rows, ...readableChanges(rows) };
}

// Plain-language lines for the review dialog: no ids, no "None", no origins or JSON.
function readableChanges({ before, after }) {
    const quote = name => '“' + name + '”', fileList = names => names.slice(0, 3).join(', ') + (names.length > 3 ? ' and ' + (names.length - 3) + ' more' : '');
    const plural = n => n + (n === 1 ? ' file' : ' files');
    const beforeLines = [], afterLines = [], moves = new Map();
    const clean = text => String(text).replace(/None/g, 'nothing');
    before.forEach((b, i) => {
        const a = after[i];
        if (b.kind === 'group' && b.field === 'label') {
            if (b.value === null) afterLines.push('New group ' + quote(a.displayValue));
            else if (a.value === null) beforeLines.push('Removes group ' + quote(b.displayValue));
            else { beforeLines.push(quote(b.displayValue)); afterLines.push('Renames ' + quote(b.displayValue) + ' to ' + quote(a.displayValue)); }
        } else if (b.kind === 'placement' && b.field === 'groupId') {
            const key = a.value ?? '';
            if (!moves.has(key)) moves.set(key, { to: a.value === null ? 'Not in a group' : quote(a.displayValue), from: new Map() });
            const from = b.value === null ? 'Not in a group' : quote(b.displayValue);
            if (!moves.get(key).from.has(from)) moves.get(key).from.set(from, []);
            moves.get(key).from.get(from).push(b.subject);
        } else if (b.kind === 'group' && b.value === null && ['id', 'division', 'role'].includes(b.field)) {
            // part of a new group: its label line says it all
        } else {
            beforeLines.push(clean(b.subject + ' · ' + b.field + ': ' + b.displayValue));
            afterLines.push(clean(a.subject + ' · ' + a.field + ': ' + a.displayValue));
        }
    });
    for (const { to, from } of moves.values()) {
        const total = [...from.values()].reduce((n, names) => n + names.length, 0);
        afterLines.push((to === 'Not in a group' ? 'Takes ' + plural(total) + ' out of their groups' : 'Moves ' + plural(total) + ' into ' + to) + ' (from: ' + [...from.keys()].join(', ') + ')');
        for (const [name, names] of from) beforeLines.push(name + ': ' + fileList(names));
    }
    return { beforeLines, afterLines };
}

function candidate(input, proposals, picks, { mode = 'organize', includeProtected = false } = {}) {
    assert(['organize', 'rebuild', 'remove'].includes(mode), 'candidate mode');
    assert(Array.isArray(proposals) && Array.isArray(picks), 'candidate selection');
    const original = input.state;
    if (mode === 'remove') {
        assert(proposals.length === 0 && picks.length <= 1 && (!picks.length || picks[0].id === 'remove-scope'), 'removal selection');
        const removed = clearScope(original, input, { mode, includeProtected });
        const diff = stateDiff(original, removed);
        const fileNames = new Map(input.files.map(f => [f.id, f.name || f.path || f.id]));
        const display = displayDiff(diff, input, original, removed, fileNames);
        const retained = removed.placements.filter(p => input.keys.has(p.assetKey) && p.groupId.value).map(p => p.assetKey);
        const placed = new Set(removed.placements.filter(p => p.groupId.value).map(p => p.assetKey));
        const ungrouped = original.placements.filter(p => input.keys.has(p.assetKey) && p.groupId.value && !placed.has(p.assetKey)).length;
        const counts = { items: input.keys.size, ungrouped, groups: original.groups.length - removed.groups.length,
            sections: original.sections.length - removed.sections.length, retained: retained.length };
        const names = keys => keys.map(key => fileNames.get(key) || key);
        const unit = { id: 'remove-scope', name: 'Reset organization', status: diff.length ? 'changed' : 'unchanged', counts,
            ...display, affected: [...input.keys], evidence: [...input.keys],
            tree: [{ label: 'Scoped files', items: names([...input.keys]) }, { label: 'Retained protected placements', items: names(retained) }],
            retained, why: `${counts.items} items in scope; ${ungrouped} become ungrouped; ${counts.groups} groups and ${counts.sections} sections removed; ${retained.length} protected placements retained.` };
        return { state: picks.length ? removed : clone(original), units: [unit], outcomes: { changed: diff.length ? 1 : 0, unchanged: diff.length ? 0 : 1, uncertain: 0, skipped: 0, failed: 0 } };
    }
    const selected = new Set(picks.map(p => p.id));
    assert(selected.size === picks.length && picks.every(p => proposals.some(x => x.id === p.id)), 'unknown or duplicate selection');
    if (mode === 'rebuild') assert(input.proposalState, 'rebuild baseline');
    const fileNames = new Map(input.files.map(f => [f.id, f.name || f.path || f.id]));
    // share: unit previews copy rows on write (see apply opts.share); the final build keeps eager row copies because callers write into the returned state.
    const build = (selections, share = false, base = undefined) => {
        const chosen = proposals.filter(p => selections.has(p.id));
        let next;
        if (mode === 'organize') {
            // Only whole fields are reassigned here and apply() copies rows again.
            next = !chosen.length ? clone(original)
                : { ...original, placements: share ? [...original.placements] : original.placements.map(p => ({ ...p })), exclusions: [...original.exclusions] };
        } else {
            const keys = new Set(chosen.flatMap(p => p.evidence.filter(id => input.keys.has(id))));
            const groupIds = new Set(chosen.flatMap(p => p.changes.filter(c => c.kind === 'group').map(c => c.id)));
            for (const p of original.placements) if (keys.has(p.assetKey) && p.groupId.value) groupIds.add(p.groupId.value);
            // Rebuilding selected files must preserve shared context for every untouched member.
            const retainedGroups = new Set(original.placements.filter(p => !keys.has(p.assetKey)).map(p => p.groupId.value));
            let expanded;
            do { expanded = false; for (const g of original.groups) if (retainedGroups.has(g.id) && g.parent?.value && !retainedGroups.has(g.parent.value)) { retainedGroups.add(g.parent.value); expanded = true; } } while (expanded);
            for (const id of retainedGroups) groupIds.delete(id);
            next = clearScope(original, input, { mode, keys, groupIds });
        }
        if (mode === 'organize' && input.reviewUngrouped?.size) {
            const released = new Set(chosen.flatMap(p => p.changes.filter(c => c.kind === 'placement' && c.field === 'groupId'
                && c.before === null && c.after !== null && input.reviewUngrouped.has(c.id)).map(c => c.id)));
            next.placements.forEach((p, i) => { if (released.has(p.assetKey)) next.placements[i] = { ...p, groupId: decision(null) }; });
            next.exclusions = next.exclusions.filter(e => e.kind !== 'ungrouped' || !released.has(e.assetKey));
        }
        if (chosen.length) apply(next, input, proposals, chosen.map(p => ({ id: p.id })), true, true, { share, base });
        return next;
    };
    // Unit previews share rows with the original, so one full check of it lets each preview check only rows it changed.
    const base = mode === 'organize' && proposals.length ? (checkState(original), original) : undefined;
    const units = proposals.map(p => {
        const local = build(new Set([p.id]), mode === 'organize', base);
        const diff = stateDiff(original, local);
        return { ...p, ...displayDiff(diff, input, original, local, fileNames), affected: [...new Set([...p.affected, ...diff.map(x => x.after.id)])], status: diff.length ? 'changed' : 'unchanged' };
    });
    const state = build(selected);
    validateState(state);
    return { state, units, outcomes: { changed: units.filter(x => x.status === 'changed').length,
        unchanged: units.filter(x => x.status === 'unchanged').length, uncertain: 0, skipped: 0, failed: 0 } };
}

module.exports = { proposalInput, leftoverInput, compile, apply, clearScope, candidate, franchiseKey, affectedGrouping };
