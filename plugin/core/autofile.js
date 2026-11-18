const path = require('path');

const folderOf = a => path.dirname(String(a?.path || a?.localFile || '')).toLowerCase();

// Rule step, no AI: a new file whose not-new folder siblings (at least 2) all sit in one set group moves there.
function siblingMoves(state, inventory, keys) {
    const fresh = new Set(keys);
    const assets = new Map((state.assets || []).map(a => [a.key, a]));
    const groupOf = new Map(state.placements.map(p => [p.assetKey, p.groupId]));
    const sets = new Set(state.groups.filter(g => g.role === 'set').map(g => g.id));
    const byFolder = new Map();
    for (const [key, a] of inventory) {
        if (fresh.has(key) || !groupOf.has(key)) continue;
        const f = folderOf(a);
        if (!byFolder.has(f)) byFolder.set(f, []);
        byFolder.get(f).push(groupOf.get(key).value);
    }
    const moves = [], rest = [];
    for (const key of keys) {
        const own = groupOf.get(key);
        const a = inventory.get(key);
        if (!own || !a || own.origin === 'manual' || own.origin === 'legacy' || state.exclusions?.some(e => e.assetKey === key)) continue;
        const ids = byFolder.get(folderOf(a)) || [];
        const target = ids[0];
        const division = assets.get(key)?.division || assets.get(key)?.kind;
        if (ids.length >= 2 && target && sets.has(target) && ids.every(id => id === target)
            && (!division || state.groups.find(g => g.id === target)?.division === division)) {
            if (own.value !== target) moves.push({ key, groupId: target });
        } else rest.push(key);
    }
    return { moves, rest };
}

const words = value => String(value || '').toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const { labelsFor } = require('./aivocab');
const descriptiveWords = new Set(['visual', 'sound'].flatMap(kind => labelsFor(kind).flatMap(label => words(label.name))));
const supported = (label, evidence) => {
    const tokens = new Set(words(evidence));
    return words(label).length > 0 && words(label).every(w => tokens.has(w));
};
const supportsLabel = (label, f) => {
    const factual = [f.name, f.album, f.artist, path.basename(f.folder || ''), f.description].join(' ');
    if (supported(label, factual)) return true;
    // Generated tags may justify only the built-in descriptive vocabulary, never an inferred identity.
    return !f.episode?.episode && !f.episode?.season && words(label).every(word => descriptiveWords.has(word)) && supported(label, [factual, ...(f.tags || [])].join(' '));
};

// Automatic proposals never edit unrelated decisions. New sets need two independently supported members.
// Nobody decided this group by hand: no manual/legacy field, not reviewed.
const handsOff = g => !!g && !Object.values(g).some(v => ['manual', 'legacy'].includes(v?.origin)) && !g.metadata?.value?.reviewed;
// Any album/season/pack (any confidence) may get a franchise parent unless a person decided it, its members
// or its current parent. Only the parent link changes.
function franchiseMember(state, id) {
    const g = state.groups.find(x => x.id === id);
    return !!g && g.role === 'set' && handsOff(g)
        && !state.placements.some(p => p.groupId.value === id && ['manual', 'legacy'].includes(p.groupId.origin))
        && (!g.parent?.value || handsOff(state.groups.find(x => x.id === g.parent.value)));
}
const franchiseParent = (state, id) => { const g = state.groups.find(x => x.id === id); return !!g && g.role === 'umbrella' && handsOff(g); };

// options.leftovers (Improve with AI) also lets a franchise parent take existing sets; names need not match (fan works).
function automaticProposals(proposals, input, options = {}) {
    const files = new Map(input.files.map(f => [f.id, f]));
    const existing = new Map(input.state.groups.map(g => [g.id, g]));
    return proposals.filter(p => {
        if (!p.changes.length) return false;
        const created = new Map(p.create.map(g => [g.id, g]));
        const labelOf = id => created.get(id)?.label ?? existing.get(id)?.label.value;
        const reparent = c => options.leftovers && c.kind === 'group' && c.field === 'parent' && franchiseMember(input.state, c.id)
            && (created.get(c.after)?.role === 'umbrella' || franchiseParent(input.state, c.after) && existing.get(c.after).division === existing.get(c.id).division);
        if (p.create.some(g => {
            const division = g.division || p.create.find(parent => parent.id === g.groupId || parent.token === g.groupId)?.division;
            const depth = options?.depth || (['image', 'texture', 'gif'].includes(division) ? 'light' : 'balanced');
            return depth === 'light' && (g.kind === 'section' || g.role === 'umbrella');
        })) return false;
        if (!p.changes.every(c => c.kind === 'placement' && ['groupId', 'section'].includes(c.field) && input.keys.has(c.id)
            || c.kind === 'group' && created.has(c.id) && c.field === 'parent' || reparent(c)
            || options.leftovers && c.kind === 'group' && c.field === 'section' && franchiseMember(input.state, c.id) && created.get(c.after)?.kind === 'section')) return false;
        // An existing franchise parent still needs two children afterwards.
        for (const target of new Set(p.changes.filter(c => c.kind === 'group' && c.field === 'parent' && existing.has(c.after)).map(c => c.after))) {
            const moved = new Set(p.changes.filter(c => c.kind === 'group' && c.field === 'parent').map(c => c.id));
            const kept = input.state.groups.filter(g => g.parent?.value === target && !moved.has(g.id)).length;
            if (kept + p.changes.filter(c => c.kind === 'group' && c.field === 'parent' && c.after === target).length < 2) return false;
        }
        for (const c of p.changes.filter(c => c.kind === 'placement')) {
            if (c.field === 'section') {
                const section = created.get(c.after), f = files.get(c.id);
                if (!section || section.kind !== 'section' || !f) return false;
                const disc = /^disc\s*(\d+)$/i.exec(section.label);
                if (disc && f.disc && String(f.disc) !== disc[1]) return false;
                if (!(disc && String(f.disc) === disc[1]) && !supportsLabel(section.label, f)) return false;
                continue;
            }
            const f = files.get(c.id), g = created.get(c.after) || existing.get(c.after);
            if (!f || !g || g.role !== 'set' || (f.division || f.kind) !== g.division
                || ['manual', 'legacy'].includes(f.groupOrigin) || f.excluded.length) return false;
            if (!created.has(g.id) && !supportsLabel(g.label.value, f)) return false;
        }
        for (const g of p.create) {
            if (g.kind === 'section') {
                // A section sits in a new album, or (Improve with AI) in a franchise that takes over a folder umbrella's albums.
                const owner = [...created.values()].find(parent => parent.kind === 'group' && (g.groupId === parent.id || g.groupId === parent.token));
                if (!(owner?.role === 'set' || options.leftovers && (owner?.role === 'umbrella' || franchiseParent(input.state, g.groupId)))) return false;
                continue;
            }
            if (g.role === 'umbrella') {
                const children = new Set([...p.create.filter(child => child.role === 'set' && (child.parent === g.id || child.parent === g.token)).map(child => child.id),
                    ...p.changes.filter(c => c.kind === 'group' && c.field === 'parent' && c.after === g.id && (created.get(c.id)?.role === 'set' || reparent(c))).map(c => c.id)]);
                if (children.size < 2 || !options.leftovers && ![...children].every(id => supported(g.label, labelOf(id)))) return false;
                continue;
            }
            const members = p.changes.filter(c => c.kind === 'placement' && c.field === 'groupId' && c.after === g.id).map(c => files.get(c.id));
            if (members.length < 2 || !members.every(f => p.evidence.includes(f.id))) return false;
            if (g.division === 'music') {
                const embedded = members.every(f => f.album && f.artist && supported(g.label, f.album)
                    && f.album.toLowerCase() === members[0].album.toLowerCase() && f.artist.toLowerCase() === members[0].artist.toLowerCase())
                    && (new Set(members.map(f => f.folder)).size === 1 || members.every(f => f.disc && /^disc\s*\d+$/i.test(path.basename(f.folder || ''))));
                const source = members.every(f => !f.album && f.folder && f.folder === members[0].folder
                    && path.basename(f.folder).toLowerCase() === g.label.toLowerCase());
                if (!embedded && !source) return false;
            } else if (!members.every(f => supportsLabel(g.label, f))) return false;
        }
        return true;
    });
}

function organizationDiscovery({ run, refresh, setup }) {
    const owned = () => setup?.ownsAutomation();
    return { discovered: keys => owned() ? setup.discover(keys) : run.enqueue(keys),
        download: async key => { await refresh(); return owned() ? setup.discover([key]) : run.enqueue([key]); },
        refresh: () => owned() ? setup.discover() : run.wake() };
}

// Only proposals that do nothing but place files into existing set groups are safe to accept unseen.
function confidentProposals(proposals, state) {
    const sets = new Set(state.groups.filter(g => g.role === 'set').map(g => g.id));
    return proposals.filter(p => !(p.create || []).length && p.changes.length
        && p.changes.every(c => c.kind === 'placement' && c.field === 'groupId' && sets.has(c.after)));
}

module.exports = { siblingMoves, confidentProposals, automaticProposals, organizationDiscovery, franchiseMember, franchiseParent };
