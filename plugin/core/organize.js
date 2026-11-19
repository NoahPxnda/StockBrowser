// "Organize with AI" proposes changes to stable Library groups. Acceptance writes only organization state.

const { throwIfCancelled } = require('./cancel');
const { showKey } = require('./foldergroups');
const { franchiseKey } = require('./organizationproposals');

// File and folder PATHS go to the AI, and they can hold the user's name: C:\Users\Name\x -> ~\x
const stripProfile = s => String(s || '').replace(/^(?:[A-Za-z]:)?[\\/](?:Users|home)[\\/][^\\/]+/i, '~');
const WHAT_IS_SENT = 'File and folder names, cached media metadata, and group labels go to your AI without your user name. Media content is not uploaded. Nothing is moved or renamed.';

// Files are sent in bounded batches; proposals are compiled against canonical state.
const PARALLEL = 4;
const SLOW = 240000;

function chunk(list, n = 80) {
    const out = [];
    for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
    return out;
}

// Music: an album never straddles a batch cut (unless it alone is bigger than a batch).
const albumKey = f => f.album ? JSON.stringify([franchiseKey(f.album), franchiseKey(f.artist || '')]) : `dir|${String(f.folder || '').toLowerCase()}`;
function albumBatches(files, n = 80) {
    const byKey = new Map();
    for (const f of files) { const k = albumKey(f); if (!byKey.has(k)) byKey.set(k, []); byKey.get(k).push(f); }
    const out = [];
    let cur = [];
    for (const [, list] of [...byKey].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) {
        if (cur.length && cur.length + list.length > n) { out.push(cur); cur = []; }
        if (list.length > n) { for (const part of chunk(list, n)) out.push(part); } else cur.push(...list);
    }
    if (cur.length) out.push(cur);
    return out;
}

// Labels of Video series and Music franchises, so Music albums can be put under a matching umbrella.
function knownFranchises(input) {
    const seen = new Map();
    for (const g of input.state?.groups || []) {
        const name = g.label?.value;
        if (g.role === 'umbrella' && (g.division === 'video' || g.division === 'music') && name && name.length <= 80 && !seen.has(showKey(name))) seen.set(showKey(name), name);
    }
    return [...seen.values()].slice(0, 60);
}
const franchiseLine = input => {
    const names = knownFranchises(input);
    return names.length ? `Known franchises and series in this library: ${JSON.stringify(names)}. When at least two related albums belong to one of them, put them under a Music umbrella with exactly that label.` : '';
};

// Every track of an album ends in the group that already holds most of it (unless placed by hand).
function completeAlbums(input, proposals) {
    const { apply } = require('./organizationproposals');
    const baseline = input.proposalState || input.state;
    const combined = structuredClone(baseline);
    apply(combined, input, proposals, proposals.map(p => ({ id: p.id })), true);
    const placed = new Map(combined.placements.map(p => [p.assetKey, p]));
    const before = new Map(baseline.placements.map(p => [p.assetKey, p.groupId.value]));
    const excluded = new Set(combined.exclusions.map(e => e.assetKey));
    const sets = new Map(combined.groups.filter(g => g.division === 'music' && g.role === 'set').map(g => [g.id, g]));
    const albums = new Map();
    for (const f of input.files) {
        if (!f.album || (f.division || 'music') !== 'music') continue;
        const k = albumKey(f);
        if (!albums.has(k)) albums.set(k, []);
        albums.get(k).push(f.id);
    }
    const protectedOrigin = o => o === 'manual' || o === 'legacy';
    const files = new Map(input.files.map(f => [f.id, f]));
    const proven = (state, groupId, key) => {
        const members = state.placements.filter(p => p.groupId.value === groupId);
        return members.length && members.every(p => {
            const f = files.get(p.assetKey);
            return f?.album && f.artist && albumKey(f) === key;
        });
    };
    let out = proposals.map(p => ({ ...p, changes: [...p.changes], evidence: [...p.evidence], affected: [...p.affected] }));
    for (const [key, keys] of albums) {
        if (keys.length < 2) continue;
        const count = new Map();
        for (const k of keys) { const g = placed.get(k)?.groupId.value; if (g && sets.has(g)) count.set(g, (count.get(g) || 0) + 1); }
        const persisted = baseline.groups.filter(g => sets.has(g.id) && proven(baseline, g.id, key)
            && (baseline.placements.filter(p => p.groupId.value === g.id).length >= 2 || franchiseKey(g.label.value) === franchiseKey(files.get(keys[0]).album)));
        // Multiple persisted identities are ambiguous: never merge stored albums automatically.
        if (persisted.length > 1) continue;
        const best = persisted.length === 1 ? persisted[0].id
            : [...count].sort((a, b) => b[1] - a[1])[0]?.[0];
        if (!best) continue;
        if (count.size > 1 && !proven(combined, best, key)) continue;
        const left = keys.filter(k => {
            const p = placed.get(k);
            return p && p.groupId.value !== best && !protectedOrigin(p.groupId.origin) && !protectedOrigin(p.section?.origin) && !excluded.has(k);
        });
        if (!left.length) continue;
        const ownerBefore = out.find(p => p.create.some(c => c.id === best));
        if ((ownerBefore?.changes.length || 0) + left.length > 200) continue;
        const gone = new Set(left);
        // A leftover moved elsewhere by another proposal is taken out of it and moved here instead.
        out = out.map(p => ({ ...p, changes: p.changes.filter(c => !(c.kind === 'placement' && c.field === 'groupId' && gone.has(c.id))) })).filter(p => p.changes.length || p.create.length);
        const changes = left.map(id => ({ kind: 'placement', id, field: 'groupId', before: before.get(id) ?? null, after: best }));
        const owner = out.find(p => p.create.some(c => c.id === best));
        if (owner) { owner.changes.push(...changes); owner.evidence.push(...left); owner.affected.push(...left); }
        else out.push({ id: randomUUID(), name: `Complete album: ${sets.get(best).label.value}`.slice(0, 120), create: [], changes, evidence: left, affected: left, why: 'Same album tag as the other tracks', status: 'changed' });
    }
    return out;
}

function parseObject(text) {
    const m = String(text || '').match(/\{[\s\S]*\}/);
    if (!m) return {};
    try { const o = JSON.parse(m[0]); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}

// Pass-1 answers can be cut off at the token cap or fenced in prose. Return the proposals that are
// complete (whole objects inside the "proposals" array), or null if none can be read.
function parseProposals(text) {
    const whole = parseObject(text).proposals;
    if (Array.isArray(whole)) return whole;
    const src = String(text || '');
    const at = src.search(/"proposals"\s*:\s*\[/);
    if (at < 0) return null;
    const rows = [];
    let depth = 0, start = -1, inString = false, escaped = false;
    for (let i = src.indexOf('[', at) + 1; i < src.length; i++) {
        const ch = src[i];
        if (inString) { if (escaped) escaped = false; else if (ch === '\\') escaped = true; else if (ch === '"') inString = false; continue; }
        if (ch === '"') inString = true;
        else if (ch === '{') { if (depth++ === 0) start = i; }
        else if (ch === '}' && --depth === 0) {
            const row = src.slice(start, i + 1);
            // Models sometimes drop a stray bare string between fields ("id":"A1","groupId","field":…): remove it and retry once.
            try { rows.push(JSON.parse(row)); } catch { try { rows.push(JSON.parse(row.replace(/,\s*"[^"\\]*"\s*(?=,\s*"[^"\\]*"\s*:)/g, ''))); } catch { /* skip the broken row */ } }
        }
        else if (ch === ']' && depth === 0) break;
    }
    return rows.length ? rows : null;
}

// Describes the canonical proposal request shown before a run.
function organizeInfo() {
    return { sent: WHAT_IS_SENT, rules: { map: 'Use file names, folders, embedded metadata and current group decisions as evidence. Preserve real albums and manual choices. Leave uncertain items unchanged. Suggest only changes within the selected media division.' } };
}
function withNotes(text, notes = '') {
    const extra = String(notes || '').trim().slice(0, 2000);
    return extra ? `${text}

The user's own instructions (they win over the rules above): ${extra}` : text;
}

function limited(inner, notes, signal) {
    let active = 0;
    const waiting = [];
    return { ask: async (t, img, n, o) => {
        if (active >= PARALLEL) await new Promise(res => waiting.push(res));
        active += 1;
        try {
            throwIfCancelled(signal);
            const result = await inner.ask(withNotes(t, notes), img, n, { ...o, timeout: SLOW, signal });
            throwIfCancelled(signal);
            return result;
        } finally { active -= 1; const w = waiting.shift(); if (w) w(); }
    } };
}

// ---- Pass 2: bounded global review across batches ----
// Pass 1 compiles each 80-item batch independently, so two batches can propose the same album/season
// under different names, or related sets without a shared umbrella. Pass 2 sends a small, bounded
// summary of the combined pass-1 result back to the AI once, and turns its narrow merge/umbrella/
// rename answers into replacement draft proposals. It never re-sends file lists or paths, never
// upgrades models, and always stays below a fixed fraction of pass 1's estimated usage.

const { randomUUID } = require('node:crypto');
const PASS1_TOKENS = 8000; // 80 files per batch plus new groups easily outgrow 3000
const REVIEW = {
    MAX_SUMMARIES: 128,
    MAX_PROMPT_BYTES: 16 * 1024,
    MAX_CALLS: 8,
    OUTPUT_TOKENS: 1500,
    SUMMARY_BYTES: 1024,
    BUDGET_FRACTION: 0.25,
    KEYS_PER_GROUP: 3,
    WINDOWS_PER_GROUP: 2,
};
const STOP_WORDS = new Set(['the', 'a', 'an', 'of', 'and', 'or', 'in', 'on', 'to', 'for', 'with', 'from', 'by', 'is', 'at', 'no', 'not', 'as', 'it', 'this', 'that', 'vol', 'disc', 'cd', 'part', 'pt', 'ost', 'feat', 'original', 'soundtrack']);
const validLabel = value => typeof value === 'string' && value.trim().length > 0 && value.length <= 120;

// OpenAI's newer models multiply max_tokens into max_completion_tokens, so the output reservation is larger there.
const outputReservation = (client, tokens) => client?.conn?.id === 'openai' ? tokens * 4 : tokens;

function normalizedTerms(value) {
    return [...new Set(String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/)
        .filter(w => w.length > 1 && !STOP_WORDS.has(w)))];
}

// Up to three deterministic index keys from a summary's label, aliases and hints. Common words are dropped;
// the remaining terms are bounded so a very long label cannot blow up the index.
function summaryKeys(summary) {
    const terms = [];
    for (const source of [summary.label, ...(summary.aliases || []), ...(summary.hints || [])]) for (const t of normalizedTerms(source)) terms.push(t);
    return [...new Set(terms)].slice(0, REVIEW.KEYS_PER_GROUP).map(t => `${summary.division}:${t}`);
}

function memberHints(memberKeys, fileInfo) {
    const hints = [];
    const has = prefix => hints.some(h => h.startsWith(prefix));
    for (const key of memberKeys) {
        const f = fileInfo.get(key);
        if (!f) continue;
        if (f.album && !has('album:')) hints.push(`album: ${String(f.album).slice(0, 80)}`);
        if (f.artist && !has('artist:')) hints.push(`artist: ${String(f.artist).slice(0, 80)}`);
        if (hints.length >= 3) break;
    }
    if (hints.length < 3) {
        const name = memberKeys.map(k => fileInfo.get(k)?.name || k).find(Boolean);
        if (name) hints.push(`title: ${String(name).slice(0, 80)}`);
    }
    return hints.slice(0, 3);
}

function serializeSummaries(summaries) {
    return summaries.map(s => {
        const base = { token: s.token, role: s.role, label: s.label, aliases: s.aliases, parent: s.parent, members: s.members, hints: [...s.hints], batches: s.batches, protected: s.protected };
        let out = JSON.stringify(base);
        while (Buffer.byteLength(out, 'utf8') > REVIEW.SUMMARY_BYTES && base.hints.length) {
            base.hints.pop();
            out = JSON.stringify(base);
        }
        return out;
    });
}

// Summaries of the groups visible after pass 1: new (unpersisted) groups plus scoped existing groups that
// can serve as relationship context. Each is keyed by an opaque run-local token and bounded to a 1 KiB serialization.
function buildSummaries(input, proposals, combined) {
    const baseline = input.proposalState || input.state;
    const newGroupIds = new Set();
    const affectedByBatch = new Map();
    const addBatch = (id, batch) => { if (!affectedByBatch.has(id)) affectedByBatch.set(id, new Set()); affectedByBatch.get(id).add(batch); };
    for (const p of proposals) {
        const batch = p.batch ?? 0;
        for (const c of p.create || []) if (c.kind === 'group') { newGroupIds.add(c.id); addBatch(c.id, batch); }
        for (const c of p.changes || []) {
            if (c.kind === 'group') addBatch(c.id, batch);
            if (c.kind === 'placement' && c.field === 'groupId' && c.after) addBatch(c.after, batch);
        }
    }
    const fileInfo = new Map(input.files.map(f => [f.id, f]));
    const members = new Map();
    for (const p of combined.placements) if (p.groupId?.value) {
        if (!members.has(p.groupId.value)) members.set(p.groupId.value, []);
        members.get(p.groupId.value).push(p.assetKey);
    }
    const inScope = g => input.allowedDivisions.includes(g.division);
    // Assign tokens to every in-scope group first, so parent tokens resolve regardless of order.
    const tokenById = new Map();
    let n = 0;
    for (const g of combined.groups) if (inScope(g)) tokenById.set(g.id, `R${++n}`);
    const summaries = [];
    for (const g of combined.groups) {
        if (!inScope(g)) continue;
        const memberKeys = members.get(g.id) || [];
        const protectedGroup = ['label', 'aliases', 'parent', 'section', 'order', 'metadata'].some(f => g[f] && ['manual', 'legacy'].includes(g[f].origin));
        const parentId = g.parent?.value || null;
        summaries.push({
            token: tokenById.get(g.id), id: g.id, division: g.division, role: g.role,
            label: g.label?.value || '', aliases: g.aliases?.value || [], parent: parentId ? tokenById.get(parentId) || null : null,
            members: memberKeys.length, memberKeys, hints: memberHints(memberKeys, fileInfo),
            batches: [...(affectedByBatch.get(g.id) || [])].sort((a, b) => a - b),
            created: newGroupIds.has(g.id), protected: protectedGroup, evidence: memberKeys[0] || null,
        });
    }
    return summaries;
}

function buildReviewPrompt(division, summaries, franchises = '') {
    const lines = serializeSummaries(summaries);
    return `You are reviewing groups that an earlier pass proposed across separate batches of a media library.
Below are summaries of groups in the ${division} division. Each group has an opaque token (R1, R2, ...), a role, a label, aliases, a parent token, a member count, representative hints, the batches it appeared in, and whether it is protected.
Suggest only these corrections, and answer with JSON {"relations":[...]}:
- "merge": two or more groups that are really the same album, season, pack, or franchise parent, split across batches. Merge only matching roles. Franchise aliases (such as FNAF and Five Nights at Freddy's) may share one parent; their distinct albums must stay separate. Use "sets" for the tokens and an optional "label".
- "umbrella": two or more DISTINCT but related groups that should share a parent franchise or series. Use "sets" for the tokens, an optional "label" for a new umbrella, or "under" naming an existing group token.
- "rename": a group whose label should match its siblings. Use "group" for the token and the new "label".
Rules: use only the listed tokens; never invent IDs; never merge distinct albums, discs, versions, seasons or packs; never touch protected groups; return {"relations":[]} when unsure.${franchises ? `
${franchises}` : ''}
Summaries:
${lines.join('\n')}`;
}

// Turn the AI's token-based relations into normalized, real-ID relations, rejecting anything unsafe.
function validateRelations(raw, summaries) {
    const byToken = new Map(summaries.map(s => [s.token, s]));
    const byId = new Map(summaries.map(s => [s.id, s]));
    const valid = [];
    const skipped = [];
    for (const r of (Array.isArray(raw) ? raw : [])) {
        const check = () => {
            if (!r || typeof r !== 'object') return 'malformed relation';
            if (r.type === 'merge') {
                const ids = (Array.isArray(r.sets) ? r.sets : []).map(t => byToken.get(t)?.id).filter(Boolean);
                if (ids.length !== (r.sets || []).length) return 'unknown token';
                if (ids.length < 2) return 'merge needs at least two sets';
                const groups = ids.map(id => byId.get(id));
                if (groups.every(g => g.role === 'umbrella')) {
                    if (new Set(ids).size !== ids.length) return 'duplicate token';
                    if (groups.some(g => g.division !== groups[0].division)) return 'incompatible division';
                    if (groups.filter(g => !g.created).length > 1) return 'cannot merge persisted parents';
                    if (r.label !== undefined && !validLabel(r.label)) return 'invalid label';
                    return null;
                }
                if (groups.some(g => !g?.created)) return 'merge only unpersisted groups';
                if (groups.some(g => g.protected)) return 'protected group';
                if (groups.some(g => g.division !== groups[0].division || g.role !== 'set')) return 'incompatible division or role';
                if (r.label !== undefined && !validLabel(r.label)) return 'invalid label';
                return null;
            }
            if (r.type === 'umbrella') {
                const ids = (Array.isArray(r.sets) ? r.sets : []).map(t => byToken.get(t)?.id).filter(Boolean);
                if (ids.length !== (r.sets || []).length) return 'unknown token';
                if (ids.length < 2) return 'umbrella needs at least two sets';
                const groups = ids.map(id => byId.get(id));
                if (groups.some(g => !g?.created)) return 'umbrella only unpersisted groups';
                if (groups.some(g => g.protected)) return 'protected group';
                if (groups.some(g => g.division !== groups[0].division || g.role !== 'set')) return 'incompatible division or role';
                if (r.under !== undefined) {
                    const u = byToken.get(r.under);
                    if (!u) return 'unknown umbrella token';
                    // Placing new sets under an existing umbrella is read-only for the umbrella itself:
                    // only the new sets' parent changes, so a protected umbrella is still a valid destination.
                    if (u.division !== groups[0].division || u.role !== 'umbrella') return 'umbrella role or division';
                } else if (validLabel(r.label)) { /* new umbrella */ }
                else return 'umbrella needs a label or existing umbrella';
                return null;
            }
            if (r.type === 'rename') {
                const id = byToken.get(r.group)?.id;
                if (!id) return 'unknown token';
                if (byId.get(id)?.protected) return 'protected group';
                if (!validLabel(r.label)) return 'invalid label';
                return null;
            }
            return 'unknown relation type';
        };
        const reason = check();
        if (reason) skipped.push({ relation: r, reason });
        else valid.push({
            type: r.type,
            ids: r.type === 'rename' ? null : (Array.isArray(r.sets) ? r.sets : []).map(t => byToken.get(t)?.id),
            id: r.type === 'rename' ? byToken.get(r.group)?.id : null,
            label: typeof r.label === 'string' ? r.label.trim() : null,
            under: r.type === 'umbrella' && r.under !== undefined ? byToken.get(r.under)?.id : null,
        });
    }
    return { valid, skipped };
}

// Compose validated relations into replacement draft proposals. Works on compiled proposals (real ids),
// then re-validates every replacement unit alone and all together through apply(). Returns the same list
// when a relation cannot be applied safely (too large, contradiction, protection).
async function composeRelations(proposals, relations, summaries, input, signal) {
    const { apply } = require('./organizationproposals');
    const tokenOf = new Map();
    const idOfToken = new Map();
    for (const p of proposals) for (const c of p.create || []) { tokenOf.set(c.id, c.token); idOfToken.set(c.token, c.id); }
    const labelOf = id => summaries.find(s => s.id === id)?.label || '';
    const validate = async replacement => {
        const baseline = input.proposalState || input.state; // apply(..., false) never mutates its input
        apply(baseline, input, replacement, replacement.map(p => ({ id: p.id })), false);
        for (const p of replacement) { await yieldLoop(signal); apply(baseline, input, replacement, [{ id: p.id }], false); }
    };
    let working = proposals;
    const skipped = [];
    for (const relation of relations) {
        const trial = (() => {
            if (relation.type === 'rename') {
                const target = relation.id;
                const creator = working.find(p => (p.create || []).some(c => c.id === target));
                if (creator) {
                    return working.map(p => p === creator
                        ? { ...p, create: p.create.map(c => c.id === target ? { ...c, label: relation.label } : c), name: relation.label }
                        : p);
                }
                const summary = summaries.find(s => s.id === target);
                if (!summary?.evidence) return null;
                return [...working, { id: randomUUID(), name: relation.label, create: [], changes: [{ kind: 'group', id: target, field: 'label', before: summary.label, after: relation.label }], evidence: [summary.evidence], affected: [target], why: 'Renamed for consistency across batches', status: 'changed' }];
            }
            if (relation.type === 'merge') {
                const parents = summaries.filter(s => relation.ids.includes(s.id));
                if (parents.every(s => s.role === 'umbrella')) {
                    const target = parents.find(s => !s.created) || parents[0];
                    const name = target.created ? relation.label || target.label : target.label;
                    const labels = new Set(parents.map(s => franchiseKey(s.label)));
                    // apply() coalesces matching draft parents for any subset of accepted proposals.
                    return working.map(p => ({ ...p, create: p.create.map(c => c.kind === 'group'
                        && c.role === 'umbrella' && c.division === target.division && labels.has(franchiseKey(c.label))
                        ? { ...c, label: name } : c) }));
                }
                const [target, ...merged] = relation.ids;
                const mergedSet = new Set(merged);
                const allIds = new Set(relation.ids);
                const references = p => (p.create || []).some(c => allIds.has(c.id) || (c.parent && allIds.has(idOfToken.get(c.parent))) || (c.groupId && allIds.has(idOfToken.get(c.groupId))))
                    || (p.changes || []).some(c => allIds.has(c.id) || allIds.has(c.before) || allIds.has(c.after));
                const component = working.filter(references);
                if (!component.length) return null;
                const rest = working.filter(p => !references(p));
                const create = [];
                for (const p of component) for (const c of p.create || []) {
                    if (mergedSet.has(c.id)) continue;
                    const entry = { ...c };
                    if (entry.parent && mergedSet.has(idOfToken.get(entry.parent))) entry.parent = tokenOf.get(target);
                    if (entry.groupId && mergedSet.has(idOfToken.get(entry.groupId))) entry.groupId = tokenOf.get(target);
                    create.push(entry);
                }
                const changes = [];
                for (const p of component) for (const c of p.changes || []) {
                    if (c.kind === 'group' && mergedSet.has(c.id)) continue;
                    const entry = { ...c };
                    for (const field of ['id', 'before', 'after']) if (mergedSet.has(entry[field])) entry[field] = target;
                    changes.push(entry);
                }
                const name = relation.label || labelOf(target) || 'Merged group';
                const combined = { id: randomUUID(), name, create, changes, evidence: [...new Set(component.flatMap(p => p.evidence || []))], affected: [...new Set([...create.map(c => c.id), ...changes.map(c => c.id)])], why: 'Merged duplicate groups across batches', status: 'changed' };
                if (create.length > 20 || changes.length > 200) return null;
                return [...rest, combined];
            }
            if (relation.type === 'umbrella') {
                const ids = relation.ids;
                const component = working.filter(p => (p.create || []).some(c => ids.includes(c.id)));
                if (!component.length) return null;
                const rest = working.filter(p => !component.includes(p));
                const create = component.flatMap(p => (p.create || [])).map(c => ({ ...c }));
                let parentRef;
                if (relation.under) parentRef = relation.under;
                else {
                    const token = `R${randomUUID().slice(0, 8)}`;
                    parentRef = token;
                    create.push({ id: randomUUID(), token, kind: 'group', division: relation.ids.length ? (summaries.find(s => s.id === relation.ids[0])?.division) : 'music', role: 'umbrella', label: relation.label });
                }
                for (const entry of create) if (ids.includes(entry.id)) entry.parent = parentRef;
                const changes = component.flatMap(p => (p.changes || [])).map(c => ({ ...c }));
                const name = relation.label || labelOf(ids[0]) || 'Shared series';
                const combined = { id: randomUUID(), name, create, changes, evidence: [...new Set(component.flatMap(p => p.evidence || []))], affected: [...new Set([...create.map(c => c.id), ...changes.map(c => c.id)])], why: 'Grouped related sets under a shared parent', status: 'changed' };
                if (create.length > 20 || changes.length > 200) return null;
                return [...rest, combined];
            }
            return null;
        })();
        if (!trial) { skipped.push({ relation, reason: 'could not compose safely' }); continue; }
        try { await validate(trial); } catch (error) { skipped.push({ relation, reason: error.message }); continue; }
        working = trial;
    }
    return { proposals: working, skipped };
}

// Short log code from a human reason: letters, digits and hyphens only.
const slug = reason => String(reason).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 60);

// The pass-2 driver: eligibility, windowing, budget, requests, validation and composition.
async function globalReview(client, input, proposals, { batchesPerDivision = {}, notes = '', signal = null, shouldStop = () => false, onProgress = () => {}, bounded = null, pass1Estimate = 0, trace = () => {} } = {}) {
    const { apply } = require('./organizationproposals');
    const coverage = { divisions: 0, reviewed: 0, windows: 0, calls: 0, relations: 0, skippedRelations: 0, unreviewed: 0, estimated: { input: 0, output: 0 }, usage: { input: 0, output: 0 }, incomplete: false };
    const newGroupIds = new Set();
    for (const p of proposals) for (const c of p.create || []) if (c.kind === 'group') newGroupIds.add(c.id);
    if (!newGroupIds.size || shouldStop()) return { proposals, coverage };

    let combined;
    try {
        combined = structuredClone(input.proposalState || input.state);
        apply(combined, input, proposals, proposals.map(p => ({ id: p.id })), true);
    } catch (error) { throw error; } // a broken combined pass-1 candidate keeps its existing failure behavior

    const summaries = buildSummaries(input, proposals, combined);
    const byDivision = new Map();
    for (const s of summaries) { if (!byDivision.has(s.division)) byDivision.set(s.division, []); byDivision.get(s.division).push(s); }

    // Usage: capture the client's own report without replacing any existing callback.
    const originalOnUsage = client && client.onUsage;
    if (client) client.onUsage = u => { coverage.usage.input += u.input || 0; coverage.usage.output += u.output || 0; if (originalOnUsage) originalOnUsage(u); };

    const reviewFranchises = division => division === 'music' ? franchiseLine(input) : '';
    const budget = { remaining: Math.floor(pass1Estimate * REVIEW.BUDGET_FRACTION) };
    let replacement = proposals;

    for (const [division, sums] of byDivision) {
        if (shouldStop()) { coverage.incomplete = true; break; }
        const newInDivision = sums.filter(s => s.created);
        if ((batchesPerDivision[division] || 0) < 2 && division !== 'music') continue;   // need >=2 pass-1 batches (Music always: franchises)
        if (newInDivision.length < 2) continue;                   // need >=2 new candidate groups
        coverage.divisions += 1;

        let windows;
        const small = sums.length <= REVIEW.MAX_SUMMARIES && Buffer.byteLength(buildReviewPrompt(division, sums, reviewFranchises(division)), 'utf8') <= REVIEW.MAX_PROMPT_BYTES;
        if (small) {
            windows = [{ groups: sums }];
        } else {
            const keyTo = new Map();
            for (const s of sums) for (const key of summaryKeys(s)) {
                if (!keyTo.has(key)) keyTo.set(key, new Set());
                keyTo.get(key).add(s);
            }
            const seen = new Set();
            const byGroupCount = new Map();
            windows = [];
            for (const [key, groupSet] of [...keyTo].sort((a, b) => a[0].localeCompare(b[0]))) {
                const groups = [...groupSet];
                if (groups.length < 2) continue;
                const signature = groups.map(g => g.token).sort().join('|');
                if (seen.has(signature)) continue;
                seen.add(signature);
                if (groups.some(g => (byGroupCount.get(g.token) || 0) >= REVIEW.WINDOWS_PER_GROUP)) continue;
                windows.push({ key, groups });
                for (const g of groups) byGroupCount.set(g.token, (byGroupCount.get(g.token) || 0) + 1);
            }
            // Trim any window whose prompt would exceed the per-request byte bound.
            windows = windows.map(w => ({ ...w, groups: w.groups.slice() }));
        }

        for (let wi = 0; wi < windows.length && coverage.calls < REVIEW.MAX_CALLS; wi++) {
            if (shouldStop()) { coverage.incomplete = true; break; }
            throwIfCancelled(signal);
            const win = windows[wi];
            const prompt = buildReviewPrompt(division, win.groups, reviewFranchises(division));
            const inputBytes = Buffer.byteLength(prompt, 'utf8');
            const outputAllowance = outputReservation(client, REVIEW.OUTPUT_TOKENS);
            if (inputBytes > REVIEW.MAX_PROMPT_BYTES || inputBytes + outputAllowance > budget.remaining) {
                coverage.unreviewed += win.groups.length;
                continue;
            }
            coverage.windows += 1;
            coverage.calls += 1;
            budget.remaining -= inputBytes + outputAllowance;
            coverage.estimated.input += inputBytes;
            coverage.estimated.output += outputAllowance;
            onProgress({ label: `Global review: ${division} (window ${wi + 1} of ${windows.length})`, step: wi, steps: windows.length, phase: 2,
                phaseName: 'cross-batch-review', division });
            let raw;
            const t0 = Date.now();
            try { raw = await bounded.ask(prompt, null, REVIEW.OUTPUT_TOKENS, { effort: 'none' }); }
            catch (error) { coverage.incomplete = true; break; }
            throwIfCancelled(signal);
            const parsed = parseObject(raw);
            const { valid, skipped } = validateRelations(parsed.relations, sums);
            coverage.skippedRelations += skipped.length;
            for (const k of skipped) trace('organize.invalid', { why: slug(k.reason) });
            const composed = await composeRelations(replacement, valid, sums, input, signal);
            coverage.skippedRelations += composed.skipped.length;
            for (const k of composed.skipped) trace('organize.combine', { why: slug(k.reason) });
            coverage.relations += valid.length - composed.skipped.length;
            trace('organize.window', { step: wi + 1, ms: Date.now() - t0, estIn: inputBytes, relations: valid.length, skippedRelations: skipped.length + composed.skipped.length });
            replacement = composed.proposals;
        }
        if (!shouldStop()) coverage.reviewed += sums.length - coverage.unreviewed;
    }

    if (client) client.onUsage = originalOnUsage;
    trace('organize.pass2', { windows: coverage.windows, calls: coverage.calls, relations: coverage.relations, skippedRelations: coverage.skippedRelations });
    return { proposals: replacement, coverage };
}

// Lets the event loop run (panel UI, IPC) between the full-state validations; also the cancellation point of those loops.
const yieldLoop = async signal => { throwIfCancelled(signal); await new Promise(resolve => setImmediate(resolve)); throwIfCancelled(signal); };

// Each proposal was checked alone (or with its own batch). Two from different batches can still clash
// once combined (same group given two parents, a parent that is not an umbrella...). Keep the ones that
// apply together, in order, instead of letting the whole preview fail.
async function compatibleProposals(input, proposals, final = false, signal = null) {
    const { apply } = require('./organizationproposals');
    const baseline = input.proposalState || input.state;
    const together = (list, fullCheck = false) => { apply(baseline, input, list, list.map(p => ({ id: p.id })), false, final, { fullCheck }); };
    try {
        for (const p of proposals) { await yieldLoop(signal); together([p]); }
        together(proposals, true); // one global walk per run as a safety net
        return proposals;
    } catch (error) { if (!/^Invalid organization/.test(error.message)) throw error; }
    const kept = [];
    for (const p of proposals) {
        await yieldLoop(signal);
        try { together([p]); together([...kept, p]); kept.push(p); } catch (error) { if (!/^Invalid organization/.test(error.message)) throw error; }
    }
    return Object.assign(kept, { coverage: proposals.coverage, dropped: proposals.length - kept.length });
}

// Prune creations stranded by completion before enforcing the final, independently acceptable units.
async function finalProposals(input, proposals, signal = null) {
    const { apply } = require('./organizationproposals');
    const baseline = input.proposalState || input.state;
    const normalized = [];
    for (const p of proposals) {
        await yieldLoop(signal);
        let state;
        try { ({ state } = apply(baseline, input, [p], [{ id: p.id }], false)); }
        catch (error) {
            if (!/^Invalid organization/.test(error.message)) throw error;
            normalized.push(null); continue;
        }
        const used = new Set(state.placements.map(v => v.groupId.value));
        let changed;
        do {
            changed = false;
            for (const g of state.groups) if (used.has(g.id) && g.parent?.value && !used.has(g.parent.value)) {
                used.add(g.parent.value); changed = true;
            }
        } while (changed);
        const usedSections = new Set([...state.placements.map(v => v.section?.value), ...state.groups.map(g => g.section?.value)]);
        const create = p.create.filter(c => c.kind === 'group' ? used.has(c.id)
            : usedSections.has(c.id) && used.has(p.create.find(g => g.token === c.groupId)?.id || c.groupId));
        normalized.push({ ...p, create });
    }
    const nonempty = normalized.filter(p => p && (p.create.length || p.changes.length));
    const out = await compatibleProposals(input, nonempty, true, signal);
    out.dropped = (out.dropped || 0) + normalized.length - nonempty.length;
    return out;
}

const EXAMPLES_MAX = 2048;
function examplesNote(examples, division) {
    const mine = (examples || []).filter(e => e.division === division || (division === 'audio' && ['music', 'sfx'].includes(e.division)));
    const head = 'The user fixed these by hand (before → after). Apply the same kind of correction to other files in this batch that are clearly similar, and mark those proposals "fromFix": true. Do not repeat or undo these fixes:';
    let text = head;
    for (const { revision, at, ...rest } of mine.slice(0, 20)) {
        const line = '\n' + JSON.stringify(rest);
        if (Buffer.byteLength(text + line, 'utf8') > EXAMPLES_MAX) break;
        text += line;
    }
    return text === head ? '' : text;
}

async function proposeOrganization(client, input, { signal = null, shouldStop = () => false, notes = '', depth = null, onProgress = () => {}, examples = [], trace = () => {}, experiment = null } = {}) {
    const { compile } = require('./organizationproposals');
    const bounded = limited(client, notes, signal);
    const proposals = [];
    proposals.skipped = 0;
    const why = { protected: 0, invalid: 0, unreadable: 0, dropped: 0 };
    let pass1Estimate = 0;
    let unreadable = 0, answered = 0, consecutive = 0, failedFiles = 0;
    const processedKeys = new Set();
    const { batchSize = 80, maxBatches = 0, globalReview: reviewEnabled = true } = experiment || {};
    const batchesPerDivision = {};
    const divisions = [...new Set(input.files.map(f => f.division || (f.kind === 'audio' ? 'audio' : f.kind)))];
    const batchesOf = (d, list) => d === 'music' || d === 'audio' ? albumBatches(list, batchSize) : chunk(list, batchSize);
    const divisionOf = f => f.division || (f.kind === 'audio' ? 'audio' : f.kind);
    const batches = new Map(divisions.map(d => [d, batchesOf(d, input.files.filter(f => divisionOf(f) === d))]));
    const totalBatches = [...batches.values()].reduce((n, list) => n + list.length, 0);
    let doneBatches = 0;
    divisionsLoop: for (const division of divisions) {
        const groups = input.groups.filter(g => division === 'audio' ? ['music', 'sfx'].includes(g.division) : g.division === division);
        const sections = input.sections.filter(s => groups.some(g => g.id === s.groupId));
        let batchIndex = 0;
        for (const batch of batches.get(division)) {
            if (shouldStop() || consecutive >= 2 || (maxBatches && doneBatches >= maxBatches)) break divisionsLoop;
            batchIndex += 1;
            throwIfCancelled(signal);
            onProgress({ label: `Groups: ${division} (batch ${doneBatches + 1} of ${totalBatches})`, step: doneBatches, steps: totalBatches, phase: 1,
                phaseName: 'grouping', division, divisionBatch: batchIndex, divisionBatches: batches.get(division).length,
                batch: doneBatches + 1, totalBatches, processedFiles: processedKeys.size, totalFiles: input.files.length });
            doneBatches += 1;
            const tokens = new Map();
            const named = (id, prefix) => { if (!tokens.has(id)) tokens.set(id, `${prefix}${tokens.size + 1}`); return tokens.get(id); };
            const listed = {
                files: batch.map(f => ({ ...f, id: named(f.id, 'A'), path: stripProfile(f.path), folder: stripProfile(f.folder), groupId: f.groupId ? named(f.groupId, 'G') : null })),
                groups: groups.map(g => ({ ...g, id: named(g.id, 'G'), parentId: g.parentId ? named(g.parentId, 'G') : null, sectionId: g.sectionId ? named(g.sectionId, 'S') : null })),
                sections: sections.map(s => ({ ...s, id: named(s.id, 'S'), groupId: named(s.groupId, 'G') })),
            };
            const reverse = new Map([...tokens].map(([id, token]) => [token, id]));
            const prompt = `Suggest organization changes from this evidence. Respond as JSON {"proposals":[{"name":"...","why":"...","evidence":["A1"],"create":[{"token":"new0","kind":"group","division":"music","role":"set","label":"..."}],"changes":[{"kind":"placement","id":"A1","field":"groupId","before":null,"after":"new0"}]}]}. Allowed changes: group label/aliases/parent/section/order, section label/order, audio asset division (music/sfx/null), placement groupId/section/order. Use only listed A/G/S tokens and new0..new999. New groups need role set or umbrella. A new umbrella needs two meaningful child groups in this division. Grouping depth: ${depth || (['image', 'texture', 'gif'].includes(division) ? 'light' : 'balanced')}. Light means broad sets without umbrella groups or sections; balanced means related collections; detailed permits smaller meaningful collections. Every new set needs two related files. Media policy: Music by artist/franchise and album/source collection; Sound by use/action with descriptive tags; Video by subject/franchise and role; Images by subject/use; Textures by material/surface; GIFs by subject/reaction/use. Descriptive tags cannot establish album, franchise, person or edition identity. Keep unknown identities unknown. Keep all six media divisions separate and at most two opened folder levels; use sections and tags for further distinctions. Do not force single-file collections. Keep real album identities and Character/Disc/Version subdivisions. Related fan works may share a parent across folders. Music and Video groups stay separate. Manual and legacy decisions in origins and exclusions are protected. Do not invent file or group IDs. Return an empty proposals array for uncertainty. Keep each proposal an atomic unit, with all dependent creations and changes together. No tags or file operations. Scope: ${division}.${division === 'music' || division === 'audio' ? ` ${franchiseLine(input)}` : ''} ${notes}${examplesNote(examples, division) ? `\n${examplesNote(examples, division)}` : ''}\n${JSON.stringify(listed)}`;
            pass1Estimate += Buffer.byteLength(prompt, 'utf8') + outputReservation(client, PASS1_TOKENS);
            const t0 = Date.now();
            let facts = {};
            const answer = await bounded.ask(prompt, null, PASS1_TOKENS, { effort: 'none', onResponse: value => { facts = value; } });
            const rows = parseProposals(answer);
            trace('organize.batch', { batch: doneBatches, kind: division, ms: Date.now() - t0, estIn: Buffer.byteLength(prompt, 'utf8') });
            const finish = ['complete', 'length', 'refusal'].includes(facts.finish) ? facts.finish : 'unknown';
            const reason = finish === 'length' ? 'output-limit' : finish === 'refusal' ? 'refusal' : !answer ? 'empty-response' : 'invalid-format';
            trace('organize.reply', { batch: doneBatches, why: !rows ? 'unreadable' : Array.isArray(parseObject(answer).proposals) ? 'parsed' : 'salvaged',
                count: rows?.length ?? 0, finish, textBytes: Buffer.byteLength(answer || '', 'utf8'), ...(!rows ? { reason } : {}) });
            if (!rows) { unreadable += 1; why.unreadable += 1; consecutive += 1; failedFiles += batch.length; continue; }
            consecutive = 0;
            answered += 1;
            batchesPerDivision[division] = (batchesPerDivision[division] || 0) + 1;
            batch.forEach(f => processedKeys.add(f.id));
            const parsed = { proposals: rows };
            const decode = value => reverse.get(value) || value;
            parsed.proposals = parsed.proposals.filter(row => {
                if (row && typeof row === 'object' && Array.isArray(row.evidence) && Array.isArray(row.create) && Array.isArray(row.changes)
                    && row.create.every(c => c && typeof c === 'object') && row.changes.every(c => c && typeof c === 'object')) return true;
                proposals.skipped++; why.invalid++; return false;
            });
            for (const row of parsed.proposals) {
                row.evidence = row.evidence?.map(decode);
                row.create = row.create?.map(c => ({ ...c, parent: decode(c.parent), groupId: decode(c.groupId) }));
                // Models may reuse the evidence's parentId name; normalize before protection checks and strict compilation.
                row.changes = row.changes?.map(c => ({ ...c, field: c.kind === 'group' && c.field === 'parentId' ? 'parent' : c.field,
                    id: decode(c.id), before: decode(c.before), after: decode(c.after) }));
            }
            const baseline = input.proposalState || input.state;
            const valid = parsed.proposals.filter(row => !row.changes?.some(c => {
                const item = baseline[`${c.kind}s`]?.find(x => (x.assetKey || x.key || x.id) === c.id);
                if (['manual', 'legacy'].includes(item?.[c.field]?.origin)) return true;
                // A move that strands a protected section is a protected edit: skip it rather than
                // letting compile reject the whole batch.
                if (c.kind === 'placement' && c.field === 'groupId') return ['manual', 'legacy'].includes(item?.section?.origin);
                if (c.kind === 'group' && c.field === 'parent') return ['manual', 'legacy'].includes(item?.section?.origin);
                return false;
            }));
            proposals.skipped += parsed.proposals.length - valid.length;
            why.protected += parsed.proposals.length - valid.length;
            if (parsed.proposals.length > valid.length) trace('organize.skip', { batch: batchIndex, why: 'protected', count: parsed.proposals.length - valid.length });
            parsed.proposals = valid;
            const batchInput = { ...input, keys: new Set(batch.map(f => f.id)), allowedDivisions: division === 'audio' ? input.allowedDivisions.filter(d => ['music', 'sfx'].includes(d)) : [division] };
            // One malformed model row must not fail the whole preview: compile rows separately and skip bad ones.
            const compiled = [];
            for (const row of parsed.proposals) {
                try { compiled.push(...compile(batchInput, { proposals: [row] }, input.proposalState || input.state)); }
                catch (error) { if (!/^Invalid organization proposal/.test(error.message)) throw error; proposals.skipped += 1; why.invalid += 1; trace('organize.skip', { batch: batchIndex, why: 'invalid', count: 1 }); }
            }
            for (const p of compiled) p.batch = batchIndex;
            proposals.push(...compiled);
        }
    }
    // A few unreadable batches are skipped; if none could be read the run has nothing to show.
    if (unreadable && !answered) {
        if (consecutive >= 2) trace('organize.unreadableStop', { failedBatches: unreadable, completedBatches: answered, remainingFiles: input.files.length });
        throw new Error(consecutive >= 2
        ? 'Stopped after two consecutive unreadable AI responses. Try “Try 20 files” in developer mode and inspect response diagnostics before running again.'
        : 'Invalid organization proposal: model response. Check response diagnostics and try a smaller developer trial.');
    }
    proposals.skipped += unreadable;
    const partial = processedKeys.size < input.files.length;
    onProgress({ label: partial || shouldStop() ? 'Finishing partial review…' : 'Groups done', step: doneBatches, steps: totalBatches, phase: 1 });
    // Group-wide edits also affect untouched members and their ancestors.
    const baseline = input.proposalState || input.state;
    const unsafeGroups = new Set();
    for (const state of [input.state, baseline]) {
        for (const p of state.placements) if (!processedKeys.has(p.assetKey) && p.groupId.value) unsafeGroups.add(p.groupId.value);
        let changed;
        do { changed = false; for (const g of state.groups) if (unsafeGroups.has(g.id) && g.parent?.value && !unsafeGroups.has(g.parent.value)) { unsafeGroups.add(g.parent.value); changed = true; } } while (changed);
    }
    const safe = p => !p.changes.some(c => (['asset', 'placement'].includes(c.kind) && !processedKeys.has(c.id))
        || (c.kind === 'group' && unsafeGroups.has(c.id))
        || (c.kind === 'section' && unsafeGroups.has(baseline.sections.find(s => s.id === c.id)?.groupId)));
    const scoped = partial ? { ...input, keys: processedKeys, files: input.files.filter(f => processedKeys.has(f.id)) } : input;
    const safeOnly = partial ? proposals.filter(safe) : proposals;
    proposals.skipped += proposals.length - safeOnly.length;
    why.protected += proposals.length - safeOnly.length;
    // Rows compile one at a time, so two rows can claim the same file or group: keep the first, skip the conflicting one.
    const eligible = [...await compatibleProposals(scoped, safeOnly, false, signal)]; // plain copy: drops are counted here, not again later
    proposals.skipped += safeOnly.length - eligible.length;
    why.invalid += safeOnly.length - eligible.length;
    const reviewed = await globalReview(client, scoped, eligible, { batchesPerDivision, notes, signal,
        shouldStop: () => !reviewEnabled || consecutive >= 2 || shouldStop(), onProgress, bounded, pass1Estimate, trace });
    const compat = await compatibleProposals(scoped, partial ? reviewed.proposals.filter(safe) : reviewed.proposals, false, signal);
    // A partial review must not pull unprocessed tracks into an otherwise completed album.
    const completed = await finalProposals(scoped, partial ? [...compat] : completeAlbums(input, [...compat]), signal);
    Object.assign(reviewed.coverage, { completedBatches: answered, totalBatches, attemptedBatches: doneBatches, failedBatches: unreadable,
        failedKeys: input.files.filter(f => !processedKeys.has(f.id)).map(f => f.id), processedFiles: processedKeys.size, failedFiles, totalFiles: input.files.length, remainingFiles: input.files.length - processedKeys.size,
        unattemptedFiles: input.files.length - processedKeys.size - failedFiles, unreadableStop: consecutive >= 2,
        partialReason: consecutive >= 2 ? 'unreadable-responses' : shouldStop() ? 'stop-here' : maxBatches && doneBatches < totalBatches ? 'batch-cap' : partial ? 'unreadable-responses' : null,
        globalReview: !reviewEnabled ? 'disabled' : consecutive >= 2 || shouldStop() || reviewed.coverage.incomplete || reviewed.coverage.unreviewed ? 'partial' : reviewed.coverage.calls ? 'completed' : 'not-needed',
        incomplete: partial || reviewed.coverage.incomplete });
    onProgress({ label: consecutive >= 2 ? 'Stopped after two consecutive unreadable responses. Remaining files were not reviewed.' : 'Validating completed suggestions…', phaseName: 'validation', step: answered, steps: totalBatches, phase: 1, processedFiles: processedKeys.size, totalFiles: input.files.length });
    if (consecutive >= 2) trace('organize.unreadableStop', { failedBatches: unreadable, completedBatches: answered, remainingFiles: input.files.length - processedKeys.size });
    if (shouldStop()) {
        Object.assign(reviewed.coverage, { incomplete: true, stoppedEarly: true });
        trace('organize.stopped', { completed: doneBatches, total: totalBatches });
        onProgress({ label: `Stopped after ${doneBatches} of ${totalBatches} batches. Review completed suggestions.`, step: doneBatches, steps: totalBatches, phase: 1 });
    }
    reviewed.proposals = Object.assign(completed, { dropped: (compat.dropped || 0) + (completed.dropped || 0) });
    if (reviewed.proposals.dropped) trace('organize.skip', { why: 'dropped', count: reviewed.proposals.dropped });
    reviewed.proposals.skipped = proposals.skipped + (reviewed.proposals.dropped || 0);
    reviewed.proposals.skippedWhy = { ...why, dropped: reviewed.proposals.dropped || 0 };
    reviewed.proposals.coverage = reviewed.coverage;
    return reviewed.proposals;
}

// ---- Leftovers: the AI looks only at what folder evidence could not decide ----
// Loose files (clustered by folder) and weak groups go out as short summaries, with every other group of the
// division by name only, for franchises. One request per division when it fits; otherwise windows plus the
// cross-batch review. Tokens (L1, M1, S1…) stay opaque: real keys and group IDs never leave the host.
const LEFTOVERS = { MAX_PROMPT_BYTES: 48 * 1024, OUTPUT_TOKENS: 4000, EXPECTED_OUTPUT: 2500, SAMPLES: 5, TAGS: 6 };
const bytesOf = text => Buffer.byteLength(text, 'utf8');
const shortFolder = folder => stripProfile(folder).split(/[\\/]/).filter(Boolean).slice(-2).join('/');

function leftoverSummaries(input) {
    const groups = new Map(input.state.groups.map(g => [g.id, g]));
    const byDivision = new Map();
    for (const f of input.files) {
        const division = f.division || f.kind;
        if (!input.allowedDivisions.includes(division)) continue; // audio not yet sorted into Music or Sound stays out
        if (!byDivision.has(division)) byDivision.set(division, { loose: new Map(), weak: new Map() });
        const b = byDivision.get(division);
        const [map, key] = f.groupId ? [b.weak, f.groupId] : [b.loose, String(f.folder).toLowerCase()];
        if (!map.has(key)) map.set(key, []);
        map.get(key).push(f);
    }
    const samples = files => files.slice(0, LEFTOVERS.SAMPLES).map(f => String(f.name || String(f.path).split(/[\\/]/).pop()).slice(0, 80));
    const out = [];
    for (const [division, { loose, weak }] of byDivision) {
        let n = 0;
        for (const files of loose.values()) {
            const tags = [...new Set(files.flatMap(f => f.tags || []))].slice(0, LEFTOVERS.TAGS);
            out.push({ division, token: `L${++n}`, folder: shortFolder(files[0].folder), count: files.length, samples: samples(files), ...(tags.length ? { tags } : {}), keys: files.map(f => f.id) });
        }
        n = 0;
        for (const [id, files] of weak) {
            const g = groups.get(id);
            out.push({ division, token: `M${++n}`, label: g.label.value, role: g.role, count: files.length, samples: samples(files), groupId: id, keys: files.map(f => f.id) });
        }
    }
    return out;
}

const publicSummary = s => JSON.stringify(s.groupId ? { token: s.token, label: s.label, role: s.role, count: s.count, samples: s.samples }
    : { token: s.token, folder: s.folder, count: s.count, samples: s.samples, ...(s.tags ? { tags: s.tags } : {}) });

function buildLeftoverPrompt(division, summaries, names) {
    return `Improve a media library that was already grouped from its folders. Library division: ${division}.
Only the items below were left undecided. L tokens are loose files clustered by folder (folder, file count, sample names, tags). M tokens are groups made from weak evidence (label, role, member count, sample names). The list after "Other groups:" names every other group in this division as [token, label, role, members, parent token, {folder, artist} hints]; use those names for consistent naming and to spot franchises and series.
Answer only JSON {"proposals":[...]} with these forms:
{"type":"set","items":["L1"],"label":"..."} a new group for loose clusters whose files clearly belong together (two or more files).
{"type":"join","items":["L2"],"into":"M3"} loose files that clearly belong in an M group.
{"type":"franchise","sets":["M1","S2"],"label":"..."} two or more distinct groups with role set (albums, seasons, packs; M or S tokens) of one franchise or series under a new parent. Fan games, fan works, remixes and spin-offs belong to the original franchise even when their names do not contain it (for example "The Joy of Creation" and "Five Nights at Candy's" go under "Five Nights at Freddy's"). Some fan games have unrelated names (for example "Project: Eden's Garden" is a Danganronpa fan game); use your knowledge of the game plus the folder and artist hints. When unsure, leave it out. An existing group with role umbrella (for example a folder franchise such as Eden's Garden holding its own albums) may be listed as one member; its albums then become a named section of the new franchise. To use an existing parent instead, give "under" with an S token whose role is umbrella, in place of "label".
{"type":"section","sets":["S1"],"label":"...","under":"S2"} a divider (like a disc heading) inside an existing group with role umbrella (S2): the listed sets that already belong to S2 are shown under it. Use it for openings, endings, extras and other kinds of videos or albums that a franchise page should keep apart.
Rules: use only listed tokens; never rename, merge or move existing groups other than giving them a franchise parent; descriptive tags cannot establish album, franchise, person or edition identity; add "unsure":true to any proposal you are not sure about; leave anything uncertain out; return {"proposals":[]} when nothing fits.
Undecided items:
${summaries.map(publicSummary).join('\n')}
Other groups:
${JSON.stringify(names.map(n => [n.token, n.label, n.role, n.count, ...(n.parentToken ? [n.parentToken] : []), ...(n.folder || n.artist ? [{ ...(n.folder ? { folder: n.folder } : {}), ...(n.artist ? { artist: n.artist } : {}) }] : [])]))}`;
}

// Too big for one request: items fill windows up to half the bound; the related names fill the rest.
// shortcut: names are cut in halves when a window still overflows; rank them by shared words if franchises get missed.
function leftoverWindows(division, summaries, names, bound) {
    const build = (list, n) => buildLeftoverPrompt(division, list, n);
    const whole = build(summaries, names);
    if (bytesOf(whole) <= bound) return [{ summaries, prompt: whole }];
    const related = list => {
        const terms = new Set(list.flatMap(s => normalizedTerms(`${s.label || ''} ${s.folder || ''}`)));
        return names.filter(n => normalizedTerms(n.label).some(t => terms.has(t)));
    };
    const fit = list => {
        let n = related(list), prompt = build(list, n);
        while (bytesOf(prompt) > bound && n.length) { n = n.slice(0, n.length >> 1); prompt = build(list, n); }
        return prompt;
    };
    const windows = [];
    let current = [];
    for (const s of summaries) {
        if (current.length && bytesOf(build([...current, s], [])) > bound / 2) { windows.push(current); current = []; }
        current.push(s);
    }
    if (current.length) windows.push(current);
    return windows.map(list => ({ summaries: list, prompt: fit(list) }));
}

function leftoverPlan(input, bound = LEFTOVERS.MAX_PROMPT_BYTES) {
    const summaries = leftoverSummaries(input);
    return [...new Set(summaries.map(s => s.division))].map(division => {
        const mine = summaries.filter(s => s.division === division);
        const weakIds = new Set(mine.filter(s => s.groupId).map(s => s.groupId));
        const named = (input.setNames || []).filter(g => g.division === division && !weakIds.has(g.id));
        const tokenOf = new Map(named.map((g, i) => [g.id, `S${i + 1}`]));
        for (const s of mine) if (s.groupId) tokenOf.set(s.groupId, s.token);
        const names = named.map(g => ({ ...g, token: tokenOf.get(g.id), parentToken: g.parent ? tokenOf.get(g.parent) || null : null }));
        return { division, summaries: mine, names, windows: leftoverWindows(division, mine, names, bound) };
    });
}

// What Improve with AI will send: requests, prompt bytes / 4 as tokens, plus the answer typically written back. Nothing is sent.
function leftoverEstimate(input, bound = LEFTOVERS.MAX_PROMPT_BYTES) {
    const plans = leftoverPlan(input, bound);
    const bytes = plans.reduce((n, p) => n + p.windows.reduce((m, w) => m + bytesOf(w.prompt), 0), 0);
    const requests = plans.reduce((n, p) => n + p.windows.length, 0);
    return { requests, tokens: Math.ceil(bytes / 4) + requests * LEFTOVERS.EXPECTED_OUTPUT, divisions: plans.map(p => p.division) };
}

// Token answers become ordinary proposal rows with real IDs. Unsure, unknown or protected references are dropped.
function leftoverRows(rows, plan, input) {
    const byToken = new Map([...plan.summaries.map(s => [s.token, s]), ...plan.names.map(n => [n.token, n])]);
    const groups = new Map(input.state.groups.map(g => [g.id, g]));
    const used = new Set();
    const out = [], why = { unsure: 0, invalid: 0 }, skips = [];
    const nameOf = r => slug(r?.label || r?.into || r?.type || 'row');
    for (const r of rows) {
        if (r && r.unsure === true) { why.unsure++; skips.push({ why: 'unsure', name: nameOf(r) }); continue; }
        const row = (() => {
            if (!r || typeof r !== 'object') return null;
            if (r.type === 'set' || r.type === 'join') {
                const items = Array.isArray(r.items) ? r.items.map(t => byToken.get(t)) : [];
                if (!items.length || new Set(r.items).size !== items.length || items.some(s => !s?.keys || s.groupId || used.has(s.token))) return null;
                const into = r.type === 'join' ? byToken.get(r.into) : null;
                if (r.type === 'join' ? !into?.groupId : !validLabel(r.label)) return null;
                items.forEach(s => used.add(s.token));
                const keys = items.flatMap(s => s.keys), target = into ? into.groupId : 'new0';
                return { name: into ? into.label : r.label.trim(), why: 'Improve with AI', evidence: keys,
                    create: into ? [] : [{ token: 'new0', kind: 'group', division: plan.division, role: 'set', label: r.label.trim() }],
                    changes: keys.map(id => ({ kind: 'placement', id, field: 'groupId', before: null, after: target })) };
            }
            if (r.type === 'franchise') {
                const { franchiseMember, franchiseParent } = require('./autofile');
                const tokens = [...new Set(Array.isArray(r.sets) ? r.sets : [])];
                if (!tokens.length) return null;
                // A new label that names an existing franchise extends that one instead of making a twin.
                const same = r.under === undefined && validLabel(r.label) ? plan.names.find(n => n.role === 'umbrella' && franchiseKey(n.label) === franchiseKey(r.label)) : null;
                const under = r.under !== undefined ? byToken.get(r.under) : same;
                if (under ? !under.id || !franchiseParent(input.state, under.id) : !validLabel(r.label)) return null;
                // Any album, season or pack (M or S) can join. A bad token, a hand-made group or a repeat drops out alone; the rest still go in.
                // A hands-off umbrella (a source folder franchise) brings its albums, which become a section named after it.
                const members = [], folded = [];
                for (const t of tokens) {
                    const s = byToken.get(t);
                    if (!s) continue;
                    if (s.role === 'umbrella') {
                        const kids = s.id && s.id !== under?.id && franchiseParent(input.state, s.id) ? input.state.groups.filter(g => g.parent?.value === s.id) : [];
                        if (kids.length && kids.every(g => g.role === 'set' && franchiseMember(input.state, g.id))) folded.push({ label: s.label, ids: kids.map(g => g.id) });
                        continue;
                    }
                    const id = s.groupId || (s.role === 'set' ? s.id : null);
                    if (id && franchiseMember(input.state, id) && (!under || groups.get(id).parent?.value !== under.id) && !members.includes(id)) members.push(id);
                }
                const total = members.length + folded.reduce((n, f) => n + f.ids.length, 0);
                if (!total || !under && total < 2) return null;
                const parent = under ? under.id : 'new0';
                const move = id => ({ kind: 'group', id, field: 'parent', before: groups.get(id).parent?.value ?? null, after: parent });
                return { name: under ? under.label : r.label.trim(), why: 'Improve with AI', evidence: [...members, ...folded.flatMap(f => f.ids)],
                    create: [...(under ? [] : [{ token: 'new0', kind: 'group', division: plan.division, role: 'umbrella', label: r.label.trim() }]),
                        ...folded.map((f, i) => ({ token: `new${i + 1}`, kind: 'section', groupId: parent, label: f.label }))],
                    changes: [...members.map(move), ...folded.flatMap((f, i) => f.ids.flatMap(id => [move(id),
                        { kind: 'group', id, field: 'section', before: groups.get(id).section?.value ?? null, after: `new${i + 1}` }]))] };
            }
            if (r.type === 'section') {
                const { franchiseMember, franchiseParent } = require('./autofile');
                const owner = byToken.get(r.under);
                if (!owner?.id || !validLabel(r.label) || !franchiseParent(input.state, owner.id)) return null;
                const ids = [...new Set(Array.isArray(r.sets) ? r.sets : [])].map(t => byToken.get(t)).map(s => s?.groupId || (s?.role === 'set' ? s.id : null))
                    .filter(id => id && groups.get(id)?.parent?.value === owner.id && franchiseMember(input.state, id));
                if (!ids.length) return null;
                return { name: r.label.trim(), why: 'Improve with AI', evidence: ids,
                    create: [{ token: 'new0', kind: 'section', groupId: owner.id, label: r.label.trim() }],
                    changes: ids.map(id => ({ kind: 'group', id, field: 'section', before: groups.get(id).section?.value ?? null, after: 'new0' })) };
            }
            return null;
        })();
        if (row) out.push(row); else { why.invalid++; skips.push({ why: 'bad-token', name: nameOf(r) }); }
    }
    return { rows: out, why, skips };
}

async function proposeLeftovers(client, input, { signal = null, notes = '', onProgress = () => {}, trace = () => {}, maxPromptBytes = LEFTOVERS.MAX_PROMPT_BYTES } = {}) {
    const { compile } = require('./organizationproposals');
    const bounded = limited(client, notes, signal);
    const plans = leftoverPlan(input, maxPromptBytes);
    const steps = plans.reduce((n, p) => n + p.windows.length, 0);
    const coverage = { calls: 0, bytes: 0, windows: 0, unreadable: 0, reviewCalls: 0, divisions: plans.length, skippedWhy: { unsure: 0, invalid: 0 }, reasons: { unsure: 0, 'bad-token': 0, store: 0, unsafe: 0 } };
    const proposals = [], windowed = {};
    let estimate = 0;
    for (const plan of plans) {
        for (const [i, w] of plan.windows.entries()) {
            throwIfCancelled(signal);
            onProgress({ label: `Improve with AI: ${plan.division}${plan.windows.length > 1 ? ` (part ${i + 1} of ${plan.windows.length})` : ''}`, step: coverage.windows, steps, phase: 1, phaseName: 'leftovers', division: plan.division });
            const size = bytesOf(w.prompt);
            coverage.calls++; coverage.windows++; coverage.bytes += size;
            estimate += size + outputReservation(client, LEFTOVERS.OUTPUT_TOKENS);
            const answer = await bounded.ask(w.prompt, null, LEFTOVERS.OUTPUT_TOKENS, { effort: 'none' });
            const rows = parseProposals(answer);
            trace('organize.leftovers', { division: plan.division, step: i + 1, estIn: size, count: rows?.length ?? 0, n: plan.summaries.length });
            if (!rows) { coverage.unreadable++; continue; }
            const { rows: raw, why, skips } = leftoverRows(rows, plan, input);
            coverage.skippedWhy.unsure += why.unsure; coverage.skippedWhy.invalid += why.invalid;
            for (const s of skips) { coverage.reasons[s.why]++; trace('organize.skip', { division: plan.division, why: s.why, name: s.name }); }
            for (const row of raw) {
                try { for (const p of compile({ ...input, allowedDivisions: [plan.division] }, { proposals: [row] }, input.proposalState || input.state)) proposals.push(Object.assign(p, { batch: i + 1, division: plan.division })); }
                catch (error) { if (!/^Invalid organization/.test(error.message)) throw error; coverage.skippedWhy.invalid++; coverage.reasons.store++; trace('organize.skip', { division: plan.division, why: 'store', name: slug(row.name) }); } // store checks (e.g. placement division) reject one row, not the run
            }
        }
        if (plan.windows.length > 1) windowed[plan.division] = plan.windows.length;
    }
    if (coverage.calls && coverage.unreadable === coverage.calls) throw new Error('Invalid organization proposal: model response. Check response diagnostics and try again.');
    const divisions = Object.keys(windowed);
    if (!divisions.length) return Object.assign(proposals, { coverage });
    // Windows can split one franchise or album: the bounded cross-batch review joins them, only for those divisions.
    const scoped = { ...input, allowedDivisions: divisions };
    const eligible = [...await compatibleProposals(scoped, proposals.filter(p => divisions.includes(p.division)), false, signal)];
    const reviewed = await globalReview(client, scoped, eligible, { batchesPerDivision: windowed, notes, signal, onProgress, bounded, pass1Estimate: estimate, trace });
    coverage.reviewCalls = reviewed.coverage.calls;
    coverage.calls += reviewed.coverage.calls;
    coverage.bytes += reviewed.coverage.estimated.input;
    return Object.assign([...proposals.filter(p => !divisions.includes(p.division)), ...reviewed.proposals], { coverage });
}

module.exports = { albumBatches, completeAlbums, examplesNote, organizeInfo, proposeOrganization, compatibleProposals, stripProfile, WHAT_IS_SENT,
    LEFTOVERS, leftoverSummaries, buildLeftoverPrompt, leftoverEstimate, proposeLeftovers };
