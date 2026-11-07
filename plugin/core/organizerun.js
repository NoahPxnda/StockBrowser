const { mapOrganize, sortOrganize, fixAlbums, cleanList, askRefine, refinePlan, proposeOrganization, WHAT_IS_SENT } = require('./organize');
const { throwIfCancelled } = require('./cancel');
const { randomUUID } = require('node:crypto');
const SCOPE_KEYS = { video: ['shows', 'clips', 'kinds', 'episodeSeasons', 'seasons'], music: ['albums', 'packs', 'franchise'], all: ['shows', 'clips', 'kinds', 'episodeSeasons', 'seasons', 'albums', 'packs', 'franchise'] };

// One owner for the full run, including independent work while the Franchise list is edited.
function createOrganizeRun({ settings, folderSource, organization, ai, musicInfo, albumExists, tags, tv, searcher, progressTo, readMetadata = null }) {
    // Step 1 only asks and PROPOSES (nothing changes); step 2 (organizeApply) writes the ticked proposals.
    const organizePlans = new Map();
    let organizeCtl = null;
    let busy = false;
    const cancel = () => { if (organizeCtl) organizeCtl.abort(); organizePlans.clear(); };
    const exclusive = (fn, start = false) => async opts => {
        if (busy) throw new Error('Organize is already running.');
        if (start) { cancel(); organizeCtl = new AbortController(); }
        if (!organizeCtl || organizeCtl.signal.aborted) throw new Error('That list is out of date. Run Organize again.');
        busy = true;
        try {
            const result = await fn(opts);
            throwIfCancelled(organizeCtl.signal);
            return result;
        } catch (error) {
            if (start) cancel();
            throw error;
        } finally { busy = false; }
    };
    // Step 1: the franchise list. The dialog lets the user edit it, then organizeSort puts everything into it.
    // unsingle: also ask about files you ungrouped.
    const checkAlbumOf = (album, artist) => (musicInfo.albumCached(artist, album) ? true : albumExists({ album, artist }));
    const canonical = !!(organization?.proposalInput && organization?.applyCanonicalProposals);
    const display = (proposals, input) => proposals.map(p => ({ id: p.id, type: 'proposal', name: p.name, editable: p.create.some(g => g.kind === 'group'), count: p.affected.length || p.create.length, why: p.why, checked: true, tree: [{ label: 'Affected items', count: p.evidence.length, items: p.evidence.map(id => input.files.find(f => f.id === id)?.name || input.groups.find(g => g.id === id)?.label || id), more: 0 }] }));
    function checkAlbumProposals(proposals, input) {
        for (const p of proposals) {
            const groups = new Map([...input.groups, ...p.create.filter(x => x.kind === 'group')].map(g => [g.id, g]));
            const resolve = id => p.create.find(x => x.token === id)?.id || id;
            const sections = new Map([...input.sections, ...p.create.filter(x => x.kind === 'section')].map(x => [x.id, resolve(x.groupId)]));
            const musicSet = id => groups.get(id)?.division === 'music' && groups.get(id)?.role === 'set';
            const validCreate = x => x.kind === 'group' ? musicSet(x.id) : musicSet(sections.get(x.id));
            const validChange = c => {
                if (c.kind === 'group') return musicSet(c.id) && c.field !== 'parent';
                if (c.kind === 'section') return musicSet(sections.get(c.id));
                if (c.kind === 'asset') return c.after === 'music';
                return c.field !== 'groupId' && c.field !== 'section' || c.field === 'groupId' && musicSet(c.after) || c.field === 'section' && (c.after === null || musicSet(sections.get(c.after)));
            };
            if (!p.create.every(validCreate) || !p.changes.every(validChange)) throw new Error('Invalid organization proposal: Fix albums may change music albums only.');
        }
    }
    async function canonicalPlan(scope, notes = '', albumOnly = false) {
        const input = organization.proposalInput(scope === 'music' ? 'audio' : scope);
        if (readMetadata) {
            const pending = input.files.filter(f => f.kind === 'audio' && f.path && !f.album);
            const worker = async () => { for (let f = pending.shift(); f; f = pending.shift()) { throwIfCancelled(organizeCtl.signal); const meta = await readMetadata(f.path).catch(() => null); if (meta) Object.assign(f, { album: meta.album || f.album, artist: meta.album_artist || meta.artist || f.artist, track: meta.track || f.track, disc: meta.disc || f.disc }); } };
            await Promise.all(Array.from({ length: Math.min(4, pending.length) }, worker));
        }
        const proposals = await proposeOrganization(new ai.AiClient(ai.connection(settings)), input, { signal: organizeCtl.signal, notes, onProgress: progressTo });
        throwIfCancelled(organizeCtl.signal);
        if (albumOnly) checkAlbumProposals(proposals, input);
        const id = randomUUID();
        const represented = new Set(proposals.flatMap(p => p.evidence).filter(key => input.keys.has(key)));
        const outcomes = { changed: proposals.length, unchanged: 0, skipped: 0, uncertain: input.files.length - represented.size, failed: 0 };
        organizePlans.clear();
        organizePlans.set(id, { canonical: true, input, proposals, outcomes, notes, scope, albumOnly });
        return { id, proposals, input, outcomes };
    }
    async function organizeMap({ redo = false, scope = 'all', notes = '', rules = null, unsingle = false } = {}) {
        if (!settings.get('aiProvider')) throw new Error('Connect an AI first (Settings → AI tagging).');
        if (!SCOPE_KEYS[scope]) scope = 'all';
        if (canonical) {
            const { id, proposals, input, outcomes } = await canonicalPlan(scope, [notes, ...Object.values(rules || {})].filter(Boolean).join('\n'));
            return { id, canonical: true, outcomes, list: display(proposals, input).map(p => ({ id: p.id, name: p.name, editable: p.editable, kind: 'group', count: p.count, examples: [p.why || 'Proposed group change'] })), lines: proposals.length, autoAudio: [], sent: WHAT_IS_SENT };
        }
        const client = new ai.AiClient(ai.connection(settings));
        const input = await folderSource.organizeInput(settings, { fresh: redo, forget: SCOPE_KEYS[scope], unsingle, scope });
        throwIfCancelled(organizeCtl.signal);
        const expectedRevision = input.revision;
        const map = await mapOrganize(client, input, { scope, notes, rules, signal: organizeCtl.signal, checkAlbum: checkAlbumOf, onProgress: progressTo });
        const id = randomUUID();
        organizePlans.clear();
        organizePlans.set(id, { map, expectedRevision, redo, scope, notes, unsingled: input.unsingled || [], series: input.series, seasonDirs: input.seasonDirs });
        const list = map.list.map(e => ({ id: e.id, name: e.name, aliases: e.aliases || [], tag: e.tag || '', kind: e.kind || 'franchise', existing: !!e.existing, count: e.lines.size, examples: [...e.lines].slice(0, 3).map(i => map.lines[i].title) }));
        return { id, list, lines: map.lines.length, autoAudio: input.autoAudio || [], sent: WHAT_IS_SENT };
    }

    // Step 2: list = the list as the user left it ([{ id?, name, kind, aliases?, removed? }]).
    async function organizeSort({ id, list = [] } = {}) {
        const plan = organizePlans.get(id);
        if (!plan) throw new Error('That list is out of date. Run Organize again.');
        if (plan.canonical) {
            const selected = new Map(list.filter(x => !x.removed).map(x => [x.id, x]));
            if (selected.size !== list.filter(x => !x.removed).length || [...selected.keys()].some(key => !plan.proposals.some(p => p.id === key))) throw new Error('Unknown or duplicate proposal. Run Organize again.');
            const removed = plan.proposals.length - selected.size;
            plan.proposals = plan.proposals.filter(p => selected.has(p.id)).map(p => ({ ...p, name: String(selected.get(p.id).name || p.name).trim().slice(0, 120) || p.name }));
            plan.outcomes = { ...plan.outcomes, changed: plan.proposals.length, skipped: removed };
            return { id, canonical: true, outcomes: plan.outcomes, proposals: display(plan.proposals, plan.input), unsure: 0, themes: {}, skipped: 0, left: 0, autoAudio: [], sent: WHAT_IS_SENT };
        }
        if (!plan.map) throw new Error('That list is out of date. Run Organize again.');
        const r = await sortOrganize(plan.map, cleanList(list, plan.map.list));
        Object.assign(plan, { proposals: r.proposals, themeFiles: r.themeFiles });
        return { id, proposals: lightOf(r.proposals), unsure: r.unsure, themes: r.themes, skipped: r.skipped, left: r.left, autoAudio: [], sent: WHAT_IS_SENT };
    }

    // "Fix albums…": album names, duplicate folders, discs and mixed albums only; stored like a plan so organizeApply works.
    async function organizeFixAlbums({ notes = '', rules = null } = {}) {
        if (!settings.get('aiProvider')) throw new Error('Connect an AI first (Settings → AI tagging).');
        if (canonical) {
            const { id, proposals, input, outcomes } = await canonicalPlan('music', `${notes}\nOnly fix Music albums, their sections and tracks. Do not change sound packs or umbrella groups.`, true);
            return { id, canonical: true, outcomes, proposals: display(proposals, input), unsure: 0, themes: {}, skipped: 0, left: 0, autoAudio: [], sent: WHAT_IS_SENT };
        }
        const client = new ai.AiClient(ai.connection(settings));
        const input = await folderSource.organizeInput(settings, { scope: 'music' });
        throwIfCancelled(organizeCtl.signal);
        const expectedRevision = input.revision;
        const r = await fixAlbums(client, input, { notes, rules, signal: organizeCtl.signal, onProgress: progressTo });
        const id = randomUUID();
        organizePlans.clear();
        organizePlans.set(id, { proposals: r.proposals, expectedRevision, redo: false, scope: 'music', notes, unsingled: [], series: [], seasonDirs: input.seasonDirs, themeFiles: {} });
        return { id, proposals: lightOf(r.proposals), unsure: 0, themes: {}, skipped: 0, left: r.left, autoAudio: [], sent: WHAT_IS_SENT };
    }

    // What the dialog needs of a proposal (the file lists stay here, for organizeApply).
    const lightOf = proposals => proposals.map(({ id, type, name, artist, items, more, count, low, big, checked, tree, why, franchise, kind, tag, regroup, existing, from, already }) => ({ id, type, name, artist, items, more, count, low, big, checked, tree, why, franchise, kind, tag, regroup, existing, from, already }));

    // The reply box under the result: "move the OVAs into Naruto". names: the row names as the user edited them
    // (applied first, so the AI sees them). Only the stored proposals change; nothing is written until Accept.
    async function organizeRefine({ id, text = '', names = {} } = {}) {
        const plan = organizePlans.get(id);
        if (!plan || !plan.proposals) throw new Error('That list is out of date. Run Organize again.');
        const ask = String(text || '').trim();
        if (!ask) throw new Error('Type what you want changed first.');
        if (plan.canonical) {
            const proposals = await proposeOrganization(new ai.AiClient(ai.connection(settings)), plan.input, { signal: organizeCtl.signal, notes: `${plan.notes}\nUser request: ${ask}`, onProgress: progressTo });
            throwIfCancelled(organizeCtl.signal);
            if (plan.albumOnly) checkAlbumProposals(proposals, plan.input);
            plan.proposals = proposals;
            const represented = new Set(proposals.flatMap(p => p.evidence).filter(key => plan.input.keys.has(key)));
            plan.outcomes = { changed: proposals.length, unchanged: 0, skipped: 0, uncertain: plan.input.files.length - represented.size, failed: 0 };
            return { proposals: display(proposals, plan.input), applied: proposals.length, skipped: 0, reasons: [] };
        }
        const proposals = plan.proposals.map(p => ({ ...p, name: String((names || {})[p.id] || '').trim().slice(0, 120) || p.name }));
        const ops = await askRefine(new ai.AiClient(ai.connection(settings)), proposals, ask, plan.notes);
        throwIfCancelled(organizeCtl.signal);
        const r = refinePlan(proposals, ops, { seasonDirs: plan.seasonDirs });
        plan.proposals = r.proposals;
        return { proposals: lightOf(r.proposals), applied: r.applied, skipped: r.skipped, reasons: r.reasons };
    }

    // picks: [{ id, name }] (the ticked proposals, with the name as the user left it). Commit before optional side effects.
    function organizeApply({ id, picks = [], themeTags = [] } = {}) {
        if (busy) throw new Error('Organize is already running.');
        const plan = organizePlans.get(id);
        if (!plan || !plan.proposals) throw new Error('That list is out of date. Run Organize again.');
        if (plan.canonical) {
            const byId = new Map(plan.proposals.map(p => [p.id, p]));
            if (!Array.isArray(picks) || picks.some(p => !p || !byId.has(p.id)) || new Set(picks.map(p => p.id)).size !== picks.length) throw new Error('Unknown or duplicate proposal. Run Organize again.');
            const renamed = plan.proposals.map(p => {
                const pick = picks.find(x => x.id === p.id);
                const name = String(pick?.name || p.name).trim().slice(0, 120);
                const firstGroup = p.create.find(g => g.kind === 'group');
                return pick && name && firstGroup ? { ...p, create: p.create.map(g => g === firstGroup ? { ...g, label: name } : g) } : p;
            });
            organization.applyCanonicalProposals(plan.input, renamed, picks);
            searcher.cache.clear();
            cancel();
            return { shows: 0, clips: 0, albums: 0, packs: 0, franchises: 0, tagged: 0, regrouped: 0, changes: picks.length };
        }
        if (!organization || !Number.isInteger(plan.expectedRevision)) throw new Error('Organization state is unavailable. Run Organize again.');
        const byId = new Map(plan.proposals.map(p => [p.id, p]));
        if (!Array.isArray(picks) || picks.some(pick => !pick || !byId.has(pick.id)) || new Set(picks.map(pick => pick.id)).size !== picks.length) throw new Error('Unknown or duplicate proposal. Run Organize again.');
        organization.applyProposals(plan.proposals, picks, { expectedRevision: plan.expectedRevision, redo: plan.redo, scope: plan.scope });
        const done = { shows: 0, clips: 0, albums: 0, packs: 0, franchises: 0, tagged: 0, regrouped: 0 };
        for (const pick of picks) {
            const p = byId.get(pick.id);
            if (p.type === 'franchise') { done.franchises += 1; done.clips += p.clips.length; done.shows += p.series.length ? 1 : 0; } else if (p.type === 'album') { done.albums += p.tracks.length; if (p.regroup) done.regrouped += 1; } else done.packs += p.sounds.length;
        }
        // Themes ("Footsteps") the user ticked become ordinary tags on those sounds.
        for (const name of themeTags) for (const p of (plan.themeFiles && plan.themeFiles[name]) || []) { tags.add(folderSource.soundKeyOf(p), name); done.tagged += 1; }
        if (plan.redo && plan.scope !== 'music') for (const s of plan.series) tv.forget(s.title);
        searcher.cache.clear();
        cancel();
        return done;
    }

    return { map: exclusive(organizeMap, true), sort: exclusive(organizeSort), fixAlbums: exclusive(organizeFixAlbums, true), refine: exclusive(organizeRefine), apply: organizeApply, cancel };
}

module.exports = { createOrganizeRun, SCOPE_KEYS };
