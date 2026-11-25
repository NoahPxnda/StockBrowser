const fs = require('node:fs');
const crypto = require('node:crypto');
const { randomUUID } = crypto;
const { validateState, enforceOrigin, clone } = require('./organization');
const { Spend } = require('./aispend');
const { SOURCES } = require('./enrichmentcovers');

// Evidence-backed album details: the title and album artist that every track's embedded tags agree on.
// The host builds every candidate and all provenance; the AI only picks listed candidate tokens.
const LIMITS = { ALBUMS: 20, MEMBERS: 200, TRACKS: 400, CALLS: 2, PER_CALL: 10, COVERS: 10, OUTPUT_TOKENS: 1200, PROMPT_BYTES: 16 * 1024, READERS: 4, ATTEMPTS: 3 };
const INFO = {
    sent: 'Embedded details sends your connected AI only album group labels, unanimous embedded album/album-artist text and opaque tokens. No paths, file names, media, images or credentials. Catalog identity and artwork are reviewed separately; an AI pick cannot confirm picture suitability.',
    allowance: `Embedded details: at most ${LIMITS.ALBUMS} albums, ${LIMITS.TRACKS} tracks and ${LIMITS.CALLS} AI calls (up to ${LIMITS.PER_CALL} albums and ${LIMITS.OUTPUT_TOKENS} output tokens each, ${LIMITS.PROMPT_BYTES / 1024} KiB prompt). Accepting replaces the previous undo.`,
};
const norm = s => String(s ?? '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
const text = s => String(s ?? '').trim().replace(/\s+/g, ' ');
const protectedOrigin = o => o === 'manual' || o === 'legacy';
const memberHash = keys => crypto.createHash('sha256').update([...keys].sort().join('\n')).digest('hex');
const FIELDS = { title: 'Album title', artist: 'Album artist' };

// The one value every track agrees on (compared normalized, shown as written), else null.
function consensus(values) {
    const shown = values.map(text);
    return shown.length && shown.every(v => v && norm(v) === norm(shown[0])) ? shown[0] : null;
}

async function prepare(organization, { readMetadata, stat = fs.statSync, check = () => {}, covers = null, scopedInput = null }) {
    if (!readMetadata) throw new Error('Embedded tags are unavailable, so album details cannot be reviewed.');
    const input = scopedInput || organization.proposalInput('music', null, 'organize');
    const state = input.state;
    const assets = new Map(state.assets.map(a => [a.key, a]));
    const members = new Map();
    for (const p of state.placements) if (p.groupId.value && input.keys.has(p.assetKey)) {
        if (!members.has(p.groupId.value)) members.set(p.groupId.value, []);
        members.get(p.groupId.value).push(p.assetKey);
    }
    const sets = state.groups.filter(g => g.division === 'music' && g.role === 'set' && members.has(g.id))
        .sort((a, b) => a.label.value.localeCompare(b.label.value) || a.id.localeCompare(b.id));
    const outcomes = { unchanged: 0, uncertain: 0, skipped: 0 };
    const candidates = [];
    let tracks = 0, n = 0, wants = 0;
    for (const g of sets) {
        const keys = members.get(g.id);
        if (keys.length > LIMITS.MEMBERS || tracks + keys.length > LIMITS.TRACKS) { outcomes.skipped++; continue; }
        tracks += keys.length;
        const stats = new Map(), metas = new Map();
        const queue = [...keys];
        const worker = async () => {
            for (let key = queue.shift(); key; key = queue.shift()) {
                check();
                const file = assets.get(key)?.path;
                try { const s = stat(file); stats.set(key, { mtimeMs: s.mtimeMs, size: s.size }); } catch { continue; }
                const meta = await readMetadata(file).catch(() => null);
                check();
                if (meta) metas.set(key, meta);
            }
        };
        await Promise.all(Array.from({ length: Math.min(LIMITS.READERS, keys.length) }, worker));
        if (metas.size !== keys.length || stats.size !== keys.length) { outcomes.uncertain++; continue; }
        const found = { title: consensus(keys.map(k => metas.get(k).album)), artist: consensus(keys.map(k => metas.get(k).album_artist)) };
        const current = { title: g.label.value, artist: g.metadata?.value?.artist || '' };
        const open = { title: !protectedOrigin(g.label.origin), artist: !(g.metadata && protectedOrigin(g.metadata.origin)) };
        const offered = Object.keys(FIELDS).filter(f => found[f] && open[f] && norm(found[f]) !== norm(current[f]));
        // Cover assistance fills missing art only: a deliberate choice (even clearing it) or any working art is left alone.
        let want = null;
        if (covers && found.title && found.artist && covers.manual(g.id) === undefined && !await covers.hasArt({ group: g, keys, path: assets.get(keys[0]).path })) {
            check();
            if (wants < LIMITS.COVERS) { wants++; want = { album: found.title, artist: found.artist }; } else outcomes.skipped++;
        }
        if (!offered.length && !want) { outcomes[Object.values(found).some(Boolean) ? 'unchanged' : 'uncertain']++; continue; }
        if (candidates.length >= LIMITS.ALBUMS) { outcomes.skipped++; continue; }
        candidates.push({ groupId: g.id, name: g.label.value, keys, stats: Object.fromEntries(stats), found, current, want,
            fields: offered.map(f => ({ token: `c${++n}`, field: f, before: current[f], after: found[f] })) });
    }
    return { input, candidates, outcomes };
}

// Look up cover evidence for the albums that want one (at most three searches each); albums left with nothing to offer drop out.
async function gather(prepared, covers, { check = () => {}, signal } = {}) {
    let n = 0;
    for (const c of prepared.candidates) {
        if (!c.want) continue;
        check();
        const found = await covers.evidence(c.want, { signal });
        check();
        c.coverOptions = found.options.map(o => ({ ...o, token: `v${++n}` }));
    }
    prepared.candidates = prepared.candidates.filter(c => c.fields.length || c.coverOptions?.length || (prepared.outcomes.uncertain++, false));
}

// Ask the AI which listed tokens to offer. Whole albums only; at most two calls, each within the prompt bound.
async function propose(client, prepared, { check = () => {}, settings = null } = {}) {
    const spend = settings && new Spend(settings);
    const usage = { calls: 0, input: 0, output: 0, estimated: true };
    if (client) client.onUsage = u => { usage.estimated = false; usage.input += u.input || 0; usage.output += u.output || 0; spend?.record(u); };
    const picked = new Set();
    const queue = [...prepared.candidates];
    while (queue.length && usage.calls < LIMITS.CALLS) {
        const batch = queue.splice(0, LIMITS.PER_CALL);
        const build = rows => `Pick which album detail corrections to offer for review. Each candidate replaces a music album's current title or album artist with the value every track's embedded tags agree on. Pick a token only when the proposed value is clearly the same release's real name. Rows with kind \"cover\" are existing releases whose album and artist exactly match the album's tags: pick one only when it is clearly the same edition. Never invent values. Answer with JSON {"picks":["c1"]} using only the listed tokens; pick none when unsure.\n${JSON.stringify({ candidates: rows })}`;
        const rowsOf = list => list.flatMap(c => [...c.fields.map(f => ({ token: f.token, field: f.field, album: c.name.slice(0, 200), current: String(f.before).slice(0, 200), proposed: String(f.after).slice(0, 200) })),
            ...(c.coverOptions || []).map(o => ({ token: o.token, kind: 'cover', album: c.name.slice(0, 200), release: o.album, releaseArtist: o.artist, source: SOURCES[o.source], year: o.date }))]);
        let kept = batch;
        while (kept.length && Buffer.byteLength(build(rowsOf(kept))) > LIMITS.PROMPT_BYTES) kept = kept.slice(0, -1);
        prepared.outcomes.skipped += batch.length - kept.length;
        if (!kept.length) continue;
        const prompt = build(rowsOf(kept));
        const reserve = Buffer.byteLength(prompt) + LIMITS.OUTPUT_TOKENS * (client?.conn?.id === 'openai' ? 4 : 1);
        if (spend?.budget() && spend.used() + reserve * LIMITS.ATTEMPTS > spend.budget()) throw new Error('The monthly AI budget would be exceeded by this review. Raise it under Settings → AI and tagging.');
        check();
        usage.calls++;
        const answer = await client.ask(prompt, null, LIMITS.OUTPUT_TOKENS, { effort: 'low' });
        check();
        const tokens = new Set(kept.flatMap(c => [...c.fields, ...(c.coverOptions || [])].map(f => f.token)));
        let parsed;
        try { parsed = JSON.parse(String(answer).match(/\{[\s\S]*\}/)[0]); } catch { throw new Error('Invalid AI answer for album details. Run the review again.'); }
        const list = parsed?.picks;
        if (!Array.isArray(list) || Object.keys(parsed).length !== 1 || list.some(t => typeof t !== 'string' || !tokens.has(t)) || new Set(list).size !== list.length) throw new Error('Invalid AI answer: unknown or duplicate album detail. Run the review again.');
        for (const t of list) picked.add(t);
    }
    prepared.outcomes.skipped += queue.length;
    const units = [];
    for (const c of prepared.candidates) {
        const fields = c.fields.filter(f => picked.has(f.token));
        const pendingCover = (c.coverOptions || []).find(o => picked.has(o.token)) || null;
        if (!fields.length && !pendingCover) { prepared.outcomes.uncertain++; continue; }
        const label = f => `${FIELDS[f.field]}: ${f.field === 'artist' && !f.before ? 'None' : f.before}`;
        units.push({ id: randomUUID(), pendingCover, groupId: c.groupId, name: c.name, status: 'changed', count: c.keys.length, affected: [c.groupId], evidence: c.keys,
            fields: fields.map(f => ({ field: f.field, before: f.before, after: f.after })),
            before: fields.map(label), after: fields.map(f => `${FIELDS[f.field]}: ${f.after}`),
            why: `All ${c.keys.length} tracks' embedded tags agree.` });
    }
    return { units, usage };
}

// Download each picked cover (one image per album, host-validated). A cover that cannot be staged is simply not offered.
async function stageCovers(prepared, units, covers, { check = () => {}, signal } = {}) {
    const kept = [];
    for (const u of units) {
        const { pendingCover: o } = u;
        delete u.pendingCover;
        if (o) {
            check();
            const staged = await covers.stage(o, { signal });
            check();
            if (staged.blob) {
                u.cover = { blob: staged.blob, source: o.source, sourceId: o.sourceId, album: o.album, artist: o.artist, candidateId: `${o.source}:${o.sourceId}`, thumb: covers.preview(staged.blob) };
                u.before.push('Cover: None');
                u.after.push(`Cover: ${o.album} · ${SOURCES[o.source]}${o.date ? ` · ${o.date}` : ''}`);
                u.why += ` Cover is an exact album and artist match on ${SOURCES[o.source]}.`;
            } else prepared.outcomes.skipped++;
        }
        if (u.fields.length || u.cover) kept.push(u); else prepared.outcomes.uncertain++;
    }
    return kept;
}

// Reject a review whose media changed on disk after it was prepared.
function verify(prepared, units, { stat = fs.statSync } = {}) {
    for (const u of units) {
        const c = prepared.candidates.find(x => x.groupId === u.groupId);
        for (const key of c.keys) {
            let now;
            try { now = stat(prepared.input.state.assets.find(a => a.key === key).path); } catch { now = null; }
            if (!now || now.mtimeMs !== c.stats[key].mtimeMs || now.size !== c.stats[key].size) throw new Error(`Files in "${c.name}" changed since the review. Run it again.`);
        }
    }
}

// Cloned state with the chosen albums' accepted values and provenance. Never touches media or protected decisions.
function candidate(prepared, units, picks, { covers = null, automatic = false } = {}) {
    const state = clone(prepared.input.state);
    for (const pick of picks) {
        const u = units.find(x => x.id === pick.id);
        const c = prepared.candidates.find(x => x.groupId === u.groupId);
        const g = state.groups.find(x => x.id === u.groupId);
        if (!g || g.role !== 'set' || g.division !== 'music') throw new Error('That album changed. Run the review again.');
        const want = pick.fields === undefined ? null : new Set(pick.fields);
        const offered = [...u.fields.map(f => f.field), ...(u.cover ? ['cover'] : [])];
        if (want && (!Array.isArray(pick.fields) || !pick.fields.length || pick.fields.some(f => !offered.includes(f)))) throw new Error('Unknown album detail selection. Run the review again.');
        const chosen = f => !want || want.has(f);
        const fields = {};
        for (const f of u.fields.filter(x => chosen(x.field))) {
            if (f.field === 'title') { if (protectedOrigin(g.label.origin) || g.label.value !== f.before) throw new Error('That album changed. Run the review again.'); g.label = { value: f.after, origin: 'ai' }; }
            else { if (g.metadata && protectedOrigin(g.metadata.origin) || (g.metadata?.value?.artist || '') !== f.before) throw new Error('That album changed. Run the review again.'); g.metadata = { value: { ...g.metadata?.value, artist: f.after }, origin: 'ai' }; }
            fields[f.field] = { value: f.after, source: 'embedded-consensus', supporting: c.keys.length, keys: [...c.keys].sort().slice(0, 3) };
        }
        const hash = memberHash(c.keys);
        const old = g.enrichment?.value.memberHash === hash ? g.enrichment.value : null;
        let cover = old?.cover;
        if (u.cover && chosen('cover')) {
            // Manual choices (stable, legacy, inherited or cleared) always win; the picture must still be the staged bytes.
            if (!covers || covers.manual(g.id) !== undefined) throw new Error('That album\'s cover changed. Run the review again.');
            if (!covers.verify(u.cover.blob)) throw new Error('The cover picture is missing or changed. Run the review again.');
            const { thumb, ...record } = u.cover;
            cover = record;
        }
        g.enrichment = { origin: 'ai', value: { version: 1, memberHash: hash, fields: { ...old?.fields, ...fields }, ...(cover ? { cover } : {}) } };
    }
    validateState(state);
    enforceOrigin(prepared.input.state, state, 'ai');
    for (const pick of automatic ? [] : picks) {
        const u = units.find(x => x.id === pick.id), g = state.groups.find(x => x.id === u.groupId);
        for (const f of u.fields.filter(f => !pick.fields || pick.fields.includes(f.field))) {
            g[f.field === 'title' ? 'label' : 'metadata'].origin = 'manual';
        }
    }
    return { state, units, outcomes: { changed: units.length, ...prepared.outcomes, failed: 0 } };
}

module.exports = { memberHash, prepare, gather, propose, stageCovers, verify, candidate, INFO, LIMITS };
