const fs = require('fs');
const path = require('path');
const { readJson, replaceFileSync } = require('./jsonfile');

const MAX_KEPT = 50;
const MAX_PER_COMMIT = 10;
const cut = value => String(value ?? '').slice(0, 80);
const labelOf = (state, id) => { const g = state.groups.find(x => x.id === id); return g ? cut(g.label.value) : null; };
const divisionOf = (state, groupId, assetKey) => state.groups.find(g => g.id === groupId)?.division
    || state.assets.find(a => a.key === assetKey)?.division || null;

// Before/after examples of one manual commit. Pure; `nameOf(assetKey)` returns { name, folder } already stripped.
function fixExamples(before, after, nameOf) {
    const moves = [], others = [];
    const was = new Map(before.placements.map(p => [p.assetKey, p.groupId.value]));
    for (const p of after.placements) {
        const from = was.get(p.assetKey) ?? null, to = p.groupId.value ?? null;
        if (from === to) continue;
        const division = divisionOf(after, to || from, p.assetKey);
        const file = nameOf(p.assetKey);
        moves.push(to ? { kind: 'move', division, file, from: from ? labelOf(before, from) : null, to: labelOf(after, to) }
            : { kind: 'remove', division, file, from: labelOf(before, from) });
    }
    for (const g of after.groups) {
        const old = before.groups.find(x => x.id === g.id);
        if (!old) continue;
        if (old.label.value !== g.label.value) {
            const sample = after.placements.filter(p => p.groupId.value === g.id).slice(0, 3).map(p => cut(nameOf(p.assetKey).name));
            others.push({ kind: 'rename', division: g.division, from: cut(old.label.value), to: cut(g.label.value), sample });
        }
        const [from, to] = [old.parent?.value ?? null, g.parent?.value ?? null];
        if (from !== to) others.push({ kind: 'parent', division: g.division, group: cut(g.label.value), from: from ? labelOf(before, from) : null, to: to ? labelOf(after, to) : null });
    }
    return [...moves, ...others].slice(0, MAX_PER_COMMIT);
}

// Recent manual examples in a side file (the organization document's schema is validated strictly).
class FixLog {
    constructor(file, since = () => 0) { this.file = file; this.since = since; }
    list() { const d = readJson(this.file, []); return Array.isArray(d) ? d : []; }
    save(list) {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(list));
        replaceFileSync(`${this.file}.tmp`, this.file);
    }
    record(examples, revision) {
        if (!examples.length) return;
        const at = new Date().toISOString();
        this.save([...examples.map(e => ({ revision, at, ...e })), ...this.list()].slice(0, MAX_KEPT));
    }
    recent(n = 20) {
        const since = this.since();
        return this.list().filter(e => !since || e.revision >= since).slice(0, n);
    }
    dropRevision(revision) { const all = this.list(), kept = all.filter(e => e.revision !== revision); if (kept.length !== all.length) this.save(kept); }
    count() { return this.recent(MAX_KEPT).length; }
}

module.exports = { fixExamples, FixLog };
