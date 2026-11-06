const { mapOrganize, sortOrganize, fixAlbums, cleanList, applyProposal, askRefine, refinePlan, WHAT_IS_SENT } = require('./organize');
const { throwIfCancelled } = require('./cancel');
const { randomUUID } = require('node:crypto');
const SCOPE_KEYS = { video: ['shows', 'clips', 'kinds', 'episodeSeasons', 'seasons'], music: ['albums', 'packs', 'franchise'], all: ['shows', 'clips', 'kinds', 'episodeSeasons', 'seasons', 'albums', 'packs', 'franchise'] };

// One owner for the full run, including independent work while the Franchise list is edited.
function createOrganizeRun({ settings, folderSource, ai, musicInfo, albumExists, tags, tv, searcher, progressTo }) {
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
    async function organizeMap({ redo = false, scope = 'all', notes = '', rules = null, unsingle = false } = {}) {
        if (!settings.get('aiProvider')) throw new Error('Connect an AI first (Settings → AI tagging).');
        if (!SCOPE_KEYS[scope]) scope = 'all';
        const client = new ai.AiClient(ai.connection(settings));
        const input = await folderSource.organizeInput(settings, { fresh: redo, forget: SCOPE_KEYS[scope], unsingle, scope });
        throwIfCancelled(organizeCtl.signal);
        const map = await mapOrganize(client, input, { scope, notes, rules, signal: organizeCtl.signal, checkAlbum: checkAlbumOf, onProgress: progressTo });
        const id = randomUUID();
        organizePlans.clear();
        organizePlans.set(id, { map, redo, scope, notes, unsingled: input.unsingled || [], series: input.series, seasonDirs: input.seasonDirs });
        const list = map.list.map(e => ({ id: e.id, name: e.name, aliases: e.aliases || [], tag: e.tag || '', kind: e.kind || 'franchise', existing: !!e.existing, count: e.lines.size, examples: [...e.lines].slice(0, 3).map(i => map.lines[i].title) }));
        return { id, list, lines: map.lines.length, autoAudio: input.autoAudio || [], sent: WHAT_IS_SENT };
    }

    // Step 2: list = the list as the user left it ([{ id?, name, kind, aliases?, removed? }]).
    async function organizeSort({ id, list = [] } = {}) {
        const plan = organizePlans.get(id);
        if (!plan || !plan.map) throw new Error('That list is out of date. Run Organize again.');
        const r = await sortOrganize(plan.map, cleanList(list, plan.map.list));
        Object.assign(plan, { proposals: r.proposals, themeFiles: r.themeFiles });
        return { id, proposals: lightOf(r.proposals), unsure: r.unsure, themes: r.themes, skipped: r.skipped, left: r.left, autoAudio: [], sent: WHAT_IS_SENT };
    }

    // "Fix albums…": album names, duplicate folders, discs and mixed albums only; stored like a plan so organizeApply works.
    async function organizeFixAlbums({ notes = '', rules = null } = {}) {
        if (!settings.get('aiProvider')) throw new Error('Connect an AI first (Settings → AI tagging).');
        const client = new ai.AiClient(ai.connection(settings));
        const input = await folderSource.organizeInput(settings, { scope: 'music' });
        throwIfCancelled(organizeCtl.signal);
        const r = await fixAlbums(client, input, { notes, rules, signal: organizeCtl.signal, onProgress: progressTo });
        const id = randomUUID();
        organizePlans.clear();
        organizePlans.set(id, { proposals: r.proposals, redo: false, scope: 'music', notes, unsingled: [], series: [], seasonDirs: input.seasonDirs, themeFiles: {} });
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
        const proposals = plan.proposals.map(p => ({ ...p, name: String((names || {})[p.id] || '').trim().slice(0, 120) || p.name }));
        const ops = await askRefine(new ai.AiClient(ai.connection(settings)), proposals, ask, plan.notes);
        throwIfCancelled(organizeCtl.signal);
        const r = refinePlan(proposals, ops, { seasonDirs: plan.seasonDirs });
        plan.proposals = r.proposals;
        return { proposals: lightOf(r.proposals), applied: r.applied, skipped: r.skipped, reasons: r.reasons };
    }

    // picks: [{ id, name }] (the ticked proposals, with the name as the user left it). redo forgets that scope's earlier answers first.
    function organizeApply({ id, picks = [], themeTags = [] } = {}) {
        if (busy) throw new Error('Organize is already running.');
        const plan = organizePlans.get(id);
        if (!plan || !plan.proposals) throw new Error('That list is out of date. Run Organize again.');
        const old = { ...(settings.get('groupOverrides') || {}) };
        if (plan.redo) for (const k of SCOPE_KEYS[plan.scope]) delete old[k];
        // Start over gives every ungrouped file back to the folder layout; a plain run only frees the files it places (applyProposal).
        if (plan.redo && plan.unsingled && plan.unsingled.length) { old.single = { ...old.single }; for (const p of plan.unsingled) delete old.single[p]; }
        const next = { ...old, shows: { ...(old.shows || {}) }, seasons: { ...(old.seasons || {}) }, clips: { ...(old.clips || {}) }, kinds: { ...(old.kinds || {}) }, episodeSeasons: { ...(old.episodeSeasons || {}) }, albums: { ...(old.albums || {}) }, packs: { ...(old.packs || {}) }, franchise: { ...(old.franchise || {}) }, groupMeta: { ...(old.groupMeta || {}) } };
        const byId = new Map(plan.proposals.map(p => [p.id, p]));
        const done = { shows: 0, clips: 0, albums: 0, packs: 0, franchises: 0, tagged: 0, regrouped: 0 };
        for (const pick of picks) {
            const p = byId.get(pick.id);
            if (!p) continue;
            applyProposal(next, p, pick.name);
            if (p.type === 'franchise') { done.franchises += 1; done.clips += p.clips.length; done.shows += p.series.length ? 1 : 0; } else if (p.type === 'album') { done.albums += p.tracks.length; if (p.regroup) done.regrouped += 1; } else done.packs += p.sounds.length;
        }
        // Themes ("Footsteps") the user ticked become ordinary tags on those sounds.
        for (const name of themeTags) for (const p of (plan.themeFiles && plan.themeFiles[name]) || []) { tags.add(folderSource.soundKeyOf(p), name); done.tagged += 1; }
        if (plan.redo && plan.scope !== 'music') for (const s of plan.series) tv.forget(s.title);
        settings.update({ groupOverrides: next });
        searcher.cache.clear();
        cancel();
        return done;
    }

    return { map: exclusive(organizeMap, true), sort: exclusive(organizeSort), fixAlbums: exclusive(organizeFixAlbums, true), refine: exclusive(organizeRefine), apply: organizeApply, cancel };
}

module.exports = { createOrganizeRun, SCOPE_KEYS };
