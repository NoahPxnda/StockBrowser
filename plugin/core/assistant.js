// The "Ask AI" helper (Settings → AI). The user says what they want in plain words; the AI looks
// things up with read-only tools and answers with *proposals* (make a collection, tag items, switch a
// site on, run a search, open a key page). A proposal changes nothing until the user confirms it in
// the panel, and there is no tool that deletes files. Group edits (rename, merge, ungroup, join) only
// hand the confirmed edit back as ui.regroup: main.js applies it to the panel's grouping, never to files. The AI never sees API keys: only whether one is set.

const MAX_STEPS = 6;
const MAX_RESULTS = 150;

const SYSTEM = `You are the helper inside "Stock Browser", a panel inside DaVinci Resolve that finds free stock video, images, GIFs, sound effects and music, keeps a library of downloads, and lets the user star items into collections and tag them.
Use the tools to look things up. To change anything (collections, tags, sites, search), call a proposing tool: the user sees a preview and confirms, nothing happens before. Never claim a change was made; say what you proposed.
Sounds can only be matched by title, folder and tags: you cannot listen to them. Keep answers short and plain. Types are: video, image, texture, gif, audio (sound effects), music.
TV episodes: for "the episode where ..." call find_episode, then say which show, season and episode fit best (and that the info is from TVmaze). It only knows shows whose folders were opened in the panel.
Grouping songs into albums: look at the song names, folders and tags (search_library, kind music), then propose create_collection named after the album, one per album. One show or series is ONE collection (episodes of the same show, even across seasons, never split into several unless the user asks for it); one album is one collection; check list_collections first and use add_to_collection when it already exists. That is a suggestion the user confirms; you never move, rename or delete files and have no tool that could.
Groups on the Folders tab: call list_groups, then edit_group to propose rename, merge (into a group of the same type, by its targetId from list_groups in the same division), ungroup, or join (a season under another show, an album into a music franchise). One call per change. It only changes the panel's grouping; files never move.
For "how do I get a key for <site>": call list_sites, then open_key_page, and give 2 or 3 short steps.`;

const obj = (properties, required = []) => ({ type: 'object', properties, required });
const keysArg = { type: 'array', items: { type: 'string' }, description: 'Item keys from search_library' };

const TOOLS = [
    { name: 'search_library', description: 'Search the downloaded library (title, tags, author, AI tags). Returns up to 150 items: key, title, kind, tags.',
        schema: obj({ query: { type: 'string' }, kind: { type: 'string', description: 'video, image, texture, gif, audio or music (optional)' }, tag: { type: 'string', description: 'exact tag (optional)' } }) },
    { name: 'list_collections', description: 'The user\'s collections with how many items each holds.', schema: obj({}) },
    { name: 'list_sites', description: 'All sites: name, label, kinds, whether it is switched on, whether it needs a key and has one.', schema: obj({}) },
    { name: 'create_collection', description: 'Propose a new collection holding these items.', schema: obj({ name: { type: 'string' }, keys: keysArg }, ['name']) },
    { name: 'add_to_collection', description: 'Propose adding items to an existing collection (by its name).', schema: obj({ collection: { type: 'string' }, keys: keysArg }, ['collection', 'keys']) },
    { name: 'rename_collection', description: 'Propose renaming a collection.', schema: obj({ collection: { type: 'string' }, name: { type: 'string' } }, ['collection', 'name']) },
    { name: 'tag_items', description: 'Propose adding your own tags to items.', schema: obj({ keys: keysArg, tags: { type: 'array', items: { type: 'string' } } }, ['keys', 'tags']) },
    { name: 'find_episode', description: 'Find a TV episode from plain words ("the one where ... happens") among the shows whose folders the user has opened. Returns show, season, episode, title and summary. Read-only.',
        schema: obj({ description: { type: 'string' } }, ['description']) },
    { name: 'list_groups', description: 'Groups on the Folders tab (shows, seasons, albums, sound packs, music franchises) with id, division, revision, type, name, artist, count and 3 example file names. Read-only.',
        schema: obj({ type: { type: 'string', description: 'series, season, album, pack or franchise (optional)' }, query: { type: 'string', description: 'words in the name (optional)' } }) },
    { name: 'edit_group', description: 'Propose changing how the panel groups files: rename a group, merge it into another group of the same type (by its targetId from list_groups in the same division), ungroup it (its files become single files), or join (a season goes under another show, an album into a music franchise). Only the panel\'s grouping changes; files on disk never do.',
        schema: obj({ action: { type: 'string', enum: ['rename', 'merge', 'ungroup', 'join'] }, group: { type: 'string', description: 'id from list_groups' }, name: { type: 'string', description: 'new name (rename)' }, targetId: { type: 'string', description: 'destination id from list_groups (merge or join), in the same division' }, artist: { type: 'string', description: 'album artist (rename an album, optional)' } }, ['action', 'group']) },
    { name: 'toggle_site', description: 'Propose switching a site on or off.', schema: obj({ site: { type: 'string' }, enabled: { type: 'boolean' } }, ['site', 'enabled']) },
    { name: 'open_key_page', description: 'Propose opening the page where the user gets a free key for a site.', schema: obj({ site: { type: 'string' } }, ['site']) },
    { name: 'set_search', description: 'Propose running a search in the panel.', schema: obj({ query: { type: 'string' }, kind: { type: 'string' }, site: { type: 'string', description: 'site name, or "all"' } }, ['query']) },
];

const KINDS = ['video', 'image', 'texture', 'gif', 'audio', 'music'];
const clean = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60);
const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

class Assistant {
    // deps: { library, tags, settings, groups?: async () => [{ id, type, name, ... }], sources: () => [{ name, label, kinds, keyUrl, needsKey, keySetting }] }
    constructor(deps) {
        this.d = deps;
        this.history = [];
        this.pending = new Map();
        this.n = 0;
    }

    reset() { this.history = []; this.pending.clear(); }

    byKey() {
        if (!this._lib) this._lib = new Map(this.d.library.list({ tagsOf: k => this.d.tags.shown(k).map(t => t.name) }).map(i => [i.key, i]));
        return this._lib;
    }

    // One user message → { text, proposals: [{ id, type, summary, items?, ... }] }. client: AiClient.
    async ask(client, text) {
        this._lib = null;
        this._groups = null;
        this.history.push({ role: 'user', text: String(text || '').slice(0, 2000) });
        if (this.history.length > 40) this.history.splice(0, this.history.length - 40);
        const proposals = [];
        let answer = '';
        for (let step = 0; step < MAX_STEPS; step++) {
            const r = await client.chat(SYSTEM, this.history, TOOLS);
            this.history.push({ role: 'assistant', text: r.text, calls: r.calls });
            answer = r.text || answer;
            if (!r.calls.length) break;
            for (const c of r.calls) {
                let result;
                try { result = await this.run(c.name, c.args || {}, proposals); } catch (e) { result = { error: e.message }; }
                this.history.push({ role: 'tool', id: c.id, name: c.name, result });
            }
        }
        return { text: answer, proposals };
    }

    async groupsNow() {
        if (!this._groups) this._groups = this.d.groups ? await this.d.groups() : [];
        return this._groups;
    }

    // Check an edit_group call against the rules for the group's type, then propose it.
    groupProposal(list, a, propose) {
        const g = list.find(x => x.id === a.group);
        if (!g) throw new Error('Unknown group id. Call list_groups first.');
        const action = a.action;
        const name = clean(a.name);
        const artist = clean(a.artist);
        const word = { series: 'show', season: 'season', album: 'album', pack: 'sound pack', franchise: 'music franchise' }[g.type];
        if (!g.division || !Number.isInteger(g.revision)) throw new Error('Group state is unavailable. Refresh list_groups.');
        let summary;
        let target;
        if (action === 'merge' || action === 'join') {
            target = list.find(x => x.id === a.targetId);
            if (!target || target.id === g.id) throw new Error('Choose another targetId from list_groups.');
            if (target.division !== g.division) throw new Error('Groups must be in the same division.');
            const targetType = action === 'merge' ? g.type : { season: 'series', album: 'franchise' }[g.type];
            if (!targetType || target.type !== targetType) throw new Error('The target group type is incompatible.');
        }
        if (action === 'rename') {
            if (g.type === 'season') throw new Error('Rename the show, not one season.');
            if (!name) throw new Error('A name is needed.');
            if (same(name, g.name) && !artist) throw new Error('The name is unchanged.');
            summary = `Rename ${word} “${g.name}” to “${name}”`;
        } else if (action === 'merge') {
            if (g.type === 'season') throw new Error('Merge the show, not one season.');
            summary = `Merge ${word} “${g.name}” into “${target.name}”`;
        } else if (action === 'ungroup') {
            if (g.type === 'season') throw new Error('Ungroup the whole show instead of one season.');
            summary = g.type === 'album' ? `Ungroup album “${g.name}”: its ${g.count} tracks become single files` : `Ungroup ${word} “${g.name}”: its ${g.count} files become single files`;
        } else if (action === 'join') {
            if (g.parentId === target.id) throw new Error('That group is already in this parent.');
            summary = g.type === 'season'
                ? `Put “${g.show} · ${g.name}” (${g.count} videos) under “${target.name}”`
                : `Add album “${g.name}” to the franchise “${target.name}”`;
        } else throw new Error('Unknown action.');
        return propose({ type: 'edit_group', action, id: g.id, gtype: g.type, gname: g.name, name, artist,
            division: g.division, expectedRevision: g.revision, targetId: target ? target.id : null,
            view: { type: 'edit_group', summary, note: 'Only the grouping in the panel changes. No file is moved or renamed.', items: g.examples.map(t => ({ title: t })) } });
    }

    run(name, a, proposals) {
        const propose = p => { const id = `p${++this.n}`; this.pending.set(id, p); proposals.push({ id, ...p.view }); return { proposed: true, note: 'Shown to the user; waiting for their confirm.' }; };
        switch (name) {
            case 'search_library': {
                const kind = KINDS.includes(a.kind) ? a.kind : undefined;
                const low = String(a.tag || '').toLowerCase();
                const words = String(a.query || '').toLowerCase().split(/\s+/).filter(Boolean);
                const out = [];
                for (const i of this.byKey().values()) {
                    if (kind && i.kind !== kind && !(kind === 'audio' && i.kind === 'audio')) continue;
                    const tg = this.d.tags.shown(i.key).map(t => t.name);
                    if (low && !tg.some(t => t.toLowerCase() === low)) continue;
                    const hay = `${i.title} ${i.tags} ${i.author} ${tg.join(' ')} ${i.category || ''}`.toLowerCase();
                    if (!words.every(w => hay.includes(w))) continue;
                    out.push({ key: i.key, title: i.title, kind: i.kind === 'audio' && i.category === 'music' ? 'music' : i.kind, tags: tg.join(', ') });
                    if (out.length >= MAX_RESULTS) break;
                }
                return { count: out.length, items: out };
            }
            case 'list_collections':
                return this.d.library.collections().map(c => ({ name: c.name, items: c.keys.length }));
            case 'list_sites': {
                const off = new Set(this.d.settings.get('disabledSources') || []);
                const keys = this.d.settings;
                return this.d.sources().map(s => ({
                    name: s.name, label: s.label, kinds: s.kinds, on: !off.has(s.name), needsKey: s.needsKey,
                    hasKey: s.needsKey ? !!keys.get(s.keySetting) : null, keyPage: s.keyUrl || null,
                }));
            }
            case 'create_collection': {
                const name = clean(a.name);
                if (!name) throw new Error('A collection needs a name.');
                const items = this.pick(a.keys);
                return propose({ type: 'create_collection', name, keys: items.map(i => i.key),
                    view: { type: 'create_collection', summary: `Make a collection “${name}” with ${items.length} item${items.length === 1 ? '' : 's'}`, items: this.view(items) } });
            }
            case 'add_to_collection': {
                const c = this.d.library.collections().find(x => same(x.name, a.collection));
                if (!c) throw new Error(`No collection called "${a.collection}". Use create_collection, or list_collections for the names.`);
                const items = this.pick(a.keys).filter(i => !c.keys.includes(i.key));
                return propose({ type: 'add_to_collection', id: c.id, keys: items.map(i => i.key),
                    view: { type: 'add_to_collection', summary: `Add ${items.length} item${items.length === 1 ? '' : 's'} to “${c.name}”`, items: this.view(items) } });
            }
            case 'rename_collection': {
                const c = this.d.library.collections().find(x => same(x.name, a.collection));
                const name = clean(a.name);
                if (!c || !name) throw new Error('Unknown collection or empty name.');
                return propose({ type: 'rename_collection', id: c.id, name, view: { type: 'rename_collection', summary: `Rename “${c.name}” to “${name}”` } });
            }
            case 'tag_items': {
                const items = this.pick(a.keys);
                const tags = [...new Set((Array.isArray(a.tags) ? a.tags : []).map(clean).filter(Boolean))].slice(0, 8);
                if (!tags.length) throw new Error('No tags given.');
                return propose({ type: 'tag_items', keys: items.map(i => i.key), tags,
                    view: { type: 'tag_items', summary: `Tag ${items.length} item${items.length === 1 ? '' : 's'}: ${tags.join(', ')}`, items: this.view(items) } });
            }
            case 'find_episode': {
                const found = this.d.tv ? this.d.tv.search(a.description) : [];
                return found.length ? { count: found.length, episodes: found, note: 'Episode info from TVmaze.' } : { count: 0, note: 'No match among the shows opened so far: open the series folder in the Folders tab first.' };
            }
            case 'list_groups': return this.groupsNow().then(list => {
                const type = ['series', 'season', 'album', 'pack', 'franchise'].includes(a.type) ? a.type : '';
                const words = String(a.query || '').toLowerCase().split(/\s+/).filter(Boolean);
                const hit = list.filter(g => (!type || g.type === type) && words.every(w => `${g.name} ${g.show || ''} ${g.franchise || ''}`.toLowerCase().includes(w)));
                return { total: hit.length, groups: hit.slice(0, 200), ...(hit.length > 200 ? { note: 'Narrow with type or query' } : {}) };
            });
            case 'edit_group': return this.groupsNow().then(list => this.groupProposal(list, a, propose));
            case 'toggle_site': {
                const s = this.site(a.site);
                return propose({ type: 'toggle_site', site: s.name, enabled: !!a.enabled,
                    view: { type: 'toggle_site', summary: `Switch ${s.label} ${a.enabled ? 'on' : 'off'}` } });
            }
            case 'open_key_page': {
                const s = this.site(a.site);
                if (!s.keyUrl) throw new Error(`${s.label} has no key page.`);
                return propose({ type: 'open_key_page', url: s.keyUrl, view: { type: 'open_key_page', summary: `Open ${s.label}'s key page in your browser`, url: s.keyUrl } });
            }
            case 'set_search': {
                const kind = KINDS.includes(a.kind) ? a.kind : null;
                const site = a.site && a.site !== 'all' ? this.site(a.site).name : 'all';
                const query = clean(a.query);
                return propose({ type: 'set_search', query, kind, site,
                    view: { type: 'set_search', summary: `Search ${kind || 'everything'} on ${site === 'all' ? 'all sites' : site} for “${query}”`, query, kind, site } });
            }
            default:
                throw new Error(`Unknown tool ${name}.`);
        }
    }

    site(name) {
        const s = this.d.sources().find(x => same(x.name, name) || same(x.label, name));
        if (!s) throw new Error(`Unknown site "${name}". Call list_sites for the names.`);
        return s;
    }

    pick(keys) {
        const map = this.byKey();
        const items = [...new Set(Array.isArray(keys) ? keys : [])].map(k => map.get(k)).filter(Boolean);
        if (!items.length) throw new Error('None of those keys are in the library. Use keys from search_library.');
        return items;
    }

    view(items) { return items.slice(0, 40).map(i => ({ key: i.key, title: i.title, kind: i.kind, thumb: i.localThumb || i.thumb || '' })); }

    // Do a proposal the user confirmed. Returns { ok, note, ui? } where ui is for the panel to carry out.
    apply(id) {
        const p = this.pending.get(id);
        if (!p) throw new Error('That proposal is no longer available.');
        this.pending.delete(id);
        const d = this.d;
        switch (p.type) {
            case 'create_collection': {
                const cid = d.library.createCollection(p.name);
                const map = this.byKey();
                for (const k of p.keys) if (map.get(k)) d.library.addToCollection(cid, map.get(k));
                return { ok: true, note: `Made “${p.name}” with ${p.keys.length} items.` };
            }
            case 'add_to_collection': {
                const map = this.byKey();
                for (const k of p.keys) if (map.get(k)) d.library.addToCollection(p.id, map.get(k));
                return { ok: true, note: `Added ${p.keys.length} items.` };
            }
            case 'rename_collection':
                d.library.renameCollection(p.id, p.name);
                return { ok: true, note: `Renamed to “${p.name}”.` };
            case 'tag_items':
                for (const k of p.keys) for (const t of p.tags) d.tags.add(k, t);
                return { ok: true, note: `Tagged ${p.keys.length} items.` };
            case 'toggle_site': {
                const off = new Set(d.settings.get('disabledSources') || []);
                if (p.enabled) off.delete(p.site); else off.add(p.site);
                d.settings.update({ disabledSources: [...off] });
                return { ok: true, note: `${p.site} is ${p.enabled ? 'on' : 'off'}.` };
            }
            case 'edit_group':
                return { ok: true, note: 'Regrouped.', ui: { regroup: { action: p.action, id: p.id, type: p.gtype, title: p.gname, name: p.name, artist: p.artist, division: p.division, expectedRevision: p.expectedRevision, targetId: p.targetId } } };
            case 'open_key_page':
                return { ok: true, note: 'Opened.', ui: { open: p.url } };
            case 'set_search':
                return { ok: true, note: 'Searching…', ui: { search: { query: p.query, kind: p.kind, site: p.site } } };
            default:
                throw new Error('Unknown proposal.');
        }
    }

    dismiss(id) { this.pending.delete(id); }
}

module.exports = { Assistant, TOOLS, SYSTEM };
