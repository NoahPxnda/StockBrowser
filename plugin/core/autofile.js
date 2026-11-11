const path = require('path');

const folderOf = a => path.dirname(String(a?.path || a?.localFile || '')).toLowerCase();

// Rule step, no AI: a new file whose not-new folder siblings (at least 2) all sit in one set group moves there.
function siblingMoves(state, inventory, keys) {
    const fresh = new Set(keys);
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
        if (!own || !a || own.origin === 'manual' || own.origin === 'legacy') continue;
        const ids = byFolder.get(folderOf(a)) || [];
        const target = ids[0];
        if (ids.length >= 2 && target && sets.has(target) && ids.every(id => id === target)) {
            if (own.value !== target) moves.push({ key, groupId: target });
        } else rest.push(key);
    }
    return { moves, rest };
}

// Only proposals that do nothing but place files into existing set groups are safe to accept unseen.
function confidentProposals(proposals, state) {
    const sets = new Set(state.groups.filter(g => g.role === 'set').map(g => g.id));
    return proposals.filter(p => !(p.create || []).length && p.changes.length
        && p.changes.every(c => c.kind === 'placement' && c.field === 'groupId' && sets.has(c.after)));
}

module.exports = { siblingMoves, confidentProposals };
