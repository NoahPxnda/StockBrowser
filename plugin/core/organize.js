// "Organize with AI" proposes changes to stable Library groups. Acceptance writes only organization state.

const { throwIfCancelled } = require('./cancel');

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

function parseObject(text) {
    const m = String(text || '').match(/\{[\s\S]*\}/);
    if (!m) return {};
    try { const o = JSON.parse(m[0]); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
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
            const result = await inner.ask(withNotes(t, notes), img, n, { ...o, timeout: SLOW });
            throwIfCancelled(signal);
            return result;
        } finally { active -= 1; const w = waiting.shift(); if (w) w(); }
    } };
}

async function proposeOrganization(client, input, { signal = null, notes = '', onProgress = () => {} } = {}) {
    const { compile } = require('./organizationproposals');
    const bounded = limited(client, notes, signal);
    const proposals = [];
    proposals.skipped = 0;
    const divisions = [...new Set(input.files.map(f => f.division || (f.kind === 'audio' ? 'audio' : f.kind)))];
    for (const division of divisions) {
        const files = input.files.filter(f => (f.division || (f.kind === 'audio' ? 'audio' : f.kind)) === division);
        const groups = input.groups.filter(g => division === 'audio' ? ['music', 'sfx'].includes(g.division) : g.division === division);
        const sections = input.sections.filter(s => groups.some(g => g.id === s.groupId));
        // shortcut: cross-batch links can be missed, revisit when a division regularly exceeds 80 assets.
        for (const batch of chunk(files)) {
            throwIfCancelled(signal);
            onProgress({ label: `Groups: ${division}`, step: proposals.length, steps: 0 });
            const tokens = new Map();
            const named = (id, prefix) => { if (!tokens.has(id)) tokens.set(id, `${prefix}${tokens.size + 1}`); return tokens.get(id); };
            const listed = {
                files: batch.map(f => ({ ...f, id: named(f.id, 'A'), path: stripProfile(f.path), folder: stripProfile(f.folder), groupId: f.groupId ? named(f.groupId, 'G') : null })),
                groups: groups.map(g => ({ ...g, id: named(g.id, 'G'), parentId: g.parentId ? named(g.parentId, 'G') : null, sectionId: g.sectionId ? named(g.sectionId, 'S') : null })),
                sections: sections.map(s => ({ ...s, id: named(s.id, 'S'), groupId: named(s.groupId, 'G') })),
            };
            const reverse = new Map([...tokens].map(([id, token]) => [token, id]));
            const prompt = `Suggest organization changes from this evidence. Respond as JSON {"proposals":[{"name":"...","why":"...","evidence":["A1"],"create":[{"token":"new0","kind":"group","division":"music","role":"set","label":"..."}],"changes":[{"kind":"placement","id":"A1","field":"groupId","before":null,"after":"new0"}]}]}. Allowed changes: group label/aliases/parent/section/order, section label/order, audio asset division (music/sfx/null), placement groupId/section/order. Use only listed A/G/S tokens and new0..new999. New groups need role set or umbrella. A new umbrella needs two meaningful child groups in this division. Keep real album identities and Character/Disc/Version subdivisions. Related fan works may share a parent across folders. Music and Video groups stay separate. Manual and legacy decisions in origins and exclusions are protected. Do not invent file or group IDs. Return an empty proposals array for uncertainty. Keep each proposal an atomic unit, with all dependent creations and changes together. No tags or file operations. Scope: ${division}. ${notes}\n${JSON.stringify(listed)}`;
            const answer = await bounded.ask(prompt, null, 3000);
            const parsed = parseObject(answer);
            if (!Array.isArray(parsed.proposals)) throw new Error('Invalid organization proposal: model response');
            const decode = value => reverse.get(value) || value;
            for (const row of parsed.proposals) {
                row.evidence = row.evidence?.map(decode);
                row.create = row.create?.map(c => ({ ...c, parent: decode(c.parent), groupId: decode(c.groupId) }));
                row.changes = row.changes?.map(c => ({ ...c, id: decode(c.id), before: decode(c.before), after: decode(c.after) }));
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
            parsed.proposals = valid;
            const batchInput = { ...input, keys: new Set(batch.map(f => f.id)), allowedDivisions: division === 'audio' ? input.allowedDivisions.filter(d => ['music', 'sfx'].includes(d)) : [division] };
            proposals.push(...compile(batchInput, parsed, input.proposalState || input.state));
        }
    }
    return proposals;
}

module.exports = { organizeInfo, proposeOrganization, stripProfile, WHAT_IS_SENT };
