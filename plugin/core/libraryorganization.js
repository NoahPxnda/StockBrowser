const path = require('path');
const { randomUUID } = require('crypto');
const { OrganizationStore } = require('./organizationstore');
const { clean, KINDS } = require('./groupedit');
const { franchiseInfo, showKey, episodeNumber } = require('./foldergroups');
const organizationProposals = require('./organizationproposals');
const decision = (value, origin = 'manual') => ({ value, origin });
const idOf = key => String(key).split(':').pop();
const lower = value => String(value || '').toLowerCase();
const divisionOf = a => a.division || a.category || (a.kind === 'audio' ? null : a.kind);

// One projection of persisted organization over the current inventories. Media remains owned by its source.
class LibraryOrganization {
    constructor({ file, downloads = () => [] }) {
        this.store = new OrganizationStore(file);
        this.downloads = downloads;
        this.doc = null;
        this.inventory = new Map();
    }

    refresh(files, settings, legacyGroups, makeAsset) {
        const inventory = files.map(f => ({ ...makeAsset(f), path: f.path }));
        for (const a of this.downloads()) if (!inventory.some(x => x.key === a.key)) inventory.push(a);
        this.inventory = new Map(inventory.map(a => [a.key, a]));
        const input = { inventory, groups: legacyGroups, groupOverrides: settings.get('groupOverrides') || {}, coverOverrides: settings.get('coverOverrides') || {} };
        this.doc = this.store.reconcile(input);
        return this.project(files);
    }

    current() {
        const doc = this.store.load();
        if (!doc) throw new Error('Scan the Library before editing groups.');
        this.doc = doc;
        return doc;
    }

    proposalInput(scope = 'all', target = null) {
        return organizationProposals.proposalInput(this.current(), this.inventory, scope, target);
    }

    applyCanonicalProposals(input, proposals, picks) {
        return this.change(state => organizationProposals.apply(state, input, proposals, picks), input.revision, 'ai');
    }

    change(action, expectedRevision = this.doc?.revision, origin = 'manual') {
        const doc = this.current();
        if (expectedRevision !== doc.revision) throw new Error('Stale organization revision. Refresh and try again.');
        const state = structuredClone(doc.state);
        action(state);
        this.doc = this.store.commit(expectedRevision, state, origin);
        return this.doc;
    }

    group(state, key) {
        const g = state.groups.find(x => x.id === idOf(key));
        if (!g) throw new Error('That group has changed. Refresh and select it again.');
        return g;
    }

    keys(state, groupId) {
        const ids = new Set([groupId, ...state.groups.filter(g => g.parent?.value === groupId).map(g => g.id)]);
        return state.placements.filter(p => ids.has(p.groupId.value)).map(p => p.assetKey);
    }

    project(files) {
        const { state, revision } = this.doc;
        const raw = new Map(files.map(f => [require('./sources/folders').fileKey(f), f]));
        for (const a of this.inventory.values()) if (!raw.has(a.key)) raw.set(a.key, { key: a.key, asset: a, path: a.localFile, kind: a.kind, name: a.title, rel: a.title, top: path.dirname(a.localFile || '.'), root: path.dirname(a.localFile || '.') });
        const sections = new Map(state.sections.map(s => [s.id, s.label.value]));
        const byId = new Map();
        const member = new Map();
        const natural = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true });
        const rank = (a, b) => (a.order?.value ?? Infinity) - (b.order?.value ?? Infinity) || natural(a.label.value, b.label.value) || natural(a.id, b.id);
        const memberRank = (a, b) => {
            if (a.order?.origin === 'manual' || b.order?.origin === 'manual') return (a.order?.origin === 'manual' ? a.order.value : Infinity) - (b.order?.origin === 'manual' ? b.order.value : Infinity);
            const left = raw.get(a.assetKey), right = raw.get(b.assetKey);
            if (left?.kind === 'video' && right?.kind === 'video') {
                const x = episodeNumber(left.name || left.path), y = episodeNumber(right.name || right.path);
                if (x.episode != null || y.episode != null) return (x.season ?? Infinity) - (y.season ?? Infinity) || (x.episode ?? Infinity) - (y.episode ?? Infinity);
            }
            return natural(left?.name || a.assetKey, right?.name || b.assetKey) || natural(a.assetKey, b.assetKey);
        };
        for (const g of [...state.groups].sort(rank)) {
            const meta = g.metadata?.value || {};
            const keys = this.keys(state, g.id);
            const placements = state.placements.filter(p => keys.includes(p.assetKey)).sort(memberRank);
            const available = placements.map(p => raw.get(p.assetKey)).filter(Boolean);
            const type = meta.legacyType || (g.division === 'music' ? g.role === 'umbrella' ? 'franchise' : 'album' : g.division === 'sfx' ? 'pack' : g.role === 'umbrella' ? 'series' : 'season');
            const first = available[0];
            const out = { ...meta, id: g.id, stable: true, division: g.division, revision, role: g.role, aliases: g.aliases?.value || [], type, title: g.label.value, kind: ['music', 'sfx'].includes(g.division) ? 'audio' : g.division, files: available, memberKeys: keys, dir: first ? path.dirname(first.path) : '', top: first?.top || '', virtual: true, artist: meta.artist || '', group: meta.group || '', section: g.section ? sections.get(g.section.value) || '' : '', sectionId: g.section?.value || null, mine: g.label.origin === 'manual', ai: g.label.origin === 'ai', parentId: g.parent?.value, sections: state.sections.filter(s => s.groupId === g.id).sort(rank).map(s => ({ id: s.id, label: s.label.value })) };
            byId.set(g.id, out);
        }
        for (const g of byId.values()) {
            const children = [...byId.values()].filter(x => x.parentId === g.id);
            const sectionRank = child => child.sectionId ? g.sections.findIndex(s => s.id === child.sectionId) : g.sections.length;
            const ordered = children.sort((a, b) => {
                const left = state.groups.find(x => x.id === a.id)?.order, right = state.groups.find(x => x.id === b.id)?.order;
                return sectionRank(a) - sectionRank(b) || (left?.origin === 'manual' ? left.value : Infinity) - (right?.origin === 'manual' ? right.value : Infinity) || (left?.value ?? Infinity) - (right?.value ?? Infinity) || natural(a.title, b.title) || natural(a.id, b.id);
            });
            if (g.type === 'series') { g.seasons = ordered; for (const c of ordered) c.series = g; }
            if (g.type === 'franchise') g.albums = ordered;
            if (g.type === 'season' && !g.series) g.series = byId.get(g.parentId) || { title: g.title, dir: g.dir };
        }
        for (const p of state.placements) { const f = raw.get(p.assetKey), g = byId.get(p.groupId.value); if (f && g) member.set(f.path, g); }
        const groups = [...byId.values()].filter(g => !g.parentId);
        const groupMeta = Object.fromEntries(state.groups.map(g => [showKey(g.label.value), { tag: g.metadata?.value?.tag, type: g.metadata?.value?.typeHint }]));
        const franchise = Object.fromEntries(state.assets.filter(a => a.path && a.legacy?.value?.franchise).map(a => [lower(a.path), a.legacy.value.franchise]));
        const { tagByPath } = franchiseInfo(groups, { groupMeta, franchise });
        const tagByKey = new Map([...raw].filter(([, f]) => tagByPath.has(lower(f.path))).map(([key, f]) => [key, tagByPath.get(lower(f.path))]));
        return { files: [...raw.values()], groups, byId, member, tagByKey };
    }

    context(key) {
        if (!this.doc) return '';
        const p = this.doc.state.placements.find(x => x.assetKey === key);
        const g = this.doc.state.groups.find(x => x.id === p?.groupId.value);
        const parent = g && this.doc.state.groups.find(x => x.id === g.parent?.value);
        return [parent, g].filter(Boolean).flatMap(x => [x.label.value, ...(x.aliases?.value || [])]).join(' / ');
    }

    asset(a) {
        const stored = this.doc?.state.assets.find(x => x.key === a.key);
        return { ...a, ...(stored?.division && a.kind === 'audio' ? { category: stored.division } : {}), ...(this.context(a.key) ? { organizationPath: this.context(a.key) } : {}) };
    }

    legacyMetadata() {
        const out = { albums: {}, dividers: {} };
        for (const a of this.doc.state.assets) if (a.path) {
            if (a.legacy?.value.albums) out.albums[lower(a.path)] = a.legacy.value.albums;
            if (Object.hasOwn(a.legacy?.value || {}, 'dividers')) out.dividers[lower(a.path)] = a.legacy.value.dividers;
        }
        return out;
    }

    groupItems(items) {
        const eligible = new Map(items.map(a => [a.key, a]));
        const projection = this.project([]);
        const grouped = new Set();
        const cards = [];
        const trim = g => {
            const out = { ...g, files: g.files.filter(f => eligible.has(f.key || f.asset?.key)) };
            if (g.seasons) out.seasons = g.seasons.map(trim).filter(x => x.files.length);
            if (g.albums) out.albums = g.albums.map(trim).filter(x => x.files.length);
            return out;
        };
        for (const raw of projection.groups) {
            const g = trim(raw);
            if (!g.files.length) continue;
            cards.push(require('./sources/folders').groupAsset(g));
            for (const f of g.files) grouped.add(f.key || f.asset?.key);
        }
        return [...cards, ...items.filter(a => !grouped.has(a.key))];
    }

    rename(key, name, artist, revision) {
        if (!clean(name)) throw new Error('Type a name first.');
        return this.change(s => { const g = this.group(s, key); g.label = decision(clean(name)); if (artist !== undefined) g.metadata = decision({ ...g.metadata?.value, artist: clean(artist) }); }, revision);
    }

    merge(source, target, revision) {
        return this.change(s => this.mergeState(s, source, target), revision);
    }

    edit({ action, keys = [], targetId, label, artist, expectedRevision }) {
        if (!Array.isArray(keys) || !keys.length || new Set(keys).size !== keys.length) throw new Error('Select distinct groups or files first.');
        return this.change(s => {
            const groups = keys.map(key => s.groups.find(g => g.id === idOf(key)));
            const groupSelection = groups.every(Boolean);
            if (!groupSelection && groups.some(Boolean)) throw new Error('Select groups or files, not both.');
            const assets = groupSelection ? [] : keys.map(key => s.assets.find(a => a.key === key));
            if (assets.some(a => !a)) throw new Error('A selected file changed. Refresh and try again.');
            const division = groupSelection ? groups[0].division : divisionOf(assets[0]);
            if (!division || (groupSelection ? groups.some(g => g.division !== division || g.role !== groups[0].role) : assets.some(a => divisionOf(a) !== division))) throw new Error('Select one compatible media division.');
            const role = groupSelection ? groups[0].role : 'set';
            if (action === 'rename') {
                if (!groupSelection || groups.length !== 1 || !clean(label)) throw new Error('Select one group and type a name.');
                groups[0].label = decision(clean(label));
                if (artist !== undefined) groups[0].metadata = decision({ ...groups[0].metadata?.value, artist: clean(artist) });
            } else if (action === 'merge') {
                if (!groupSelection || !targetId || keys.includes(targetId)) throw new Error('Choose a separate target group.');
                for (const g of groups) this.mergeState(s, g.id, targetId);
            } else if (action === 'create' || action === 'move') {
                if (groupSelection && role !== 'set') throw new Error('Only leaf groups can move under a parent.');
                if (action === 'create' && !clean(label)) throw new Error('Type a group name first.');
                const target = action === 'create' ? {
                    id: randomUUID(), division, role: groupSelection ? 'umbrella' : 'set', label: decision(clean(label)), parent: decision(null), metadata: decision({})
                } : this.group(s, targetId);
                if (action === 'create') s.groups.push(target);
                if (target.division !== division || target.role !== (groupSelection ? 'umbrella' : 'set')) throw new Error('Choose a compatible group in the same division.');
                if (groupSelection) for (const g of groups) { if (g.id === target.id) throw new Error('A group cannot contain itself.'); g.parent = decision(target.id); delete g.section; }
                else for (const a of assets) {
                    const p = s.placements.find(p => p.assetKey === a.key);
                    if (!p) throw new Error('A selected file has no placement. Refresh and try again.');
                    p.groupId = decision(target.id); delete p.section;
                    s.exclusions = s.exclusions.filter(e => e.assetKey !== a.key || e.kind !== 'ungrouped');
                }
            } else if (action === 'remove') {
                if (groupSelection) {
                    if (groups.some(g => g.role !== 'set')) throw new Error('Select leaf groups to remove from their parent.');
                    for (const g of groups) { g.parent = decision(null); delete g.section; for (const key of this.keys(s, g.id)) this.exclude(s, key, 'noUmbrella'); }
                } else for (const a of assets) {
                    const p = s.placements.find(p => p.assetKey === a.key);
                    if (!p) throw new Error('A selected file has no placement. Refresh and try again.');
                    p.groupId = decision(null); delete p.section; this.exclude(s, a.key, 'ungrouped');
                }
            } else if (action === 'ungroup') {
                if (!groupSelection || groups.length !== 1) throw new Error('Select one group to ungroup.');
                const g = groups[0];
                if (g.role === 'umbrella') for (const c of s.groups.filter(c => c.parent?.value === g.id)) { c.parent = decision(null); delete c.section; }
                for (const p of s.placements.filter(p => p.groupId.value === g.id)) { p.groupId = decision(null); delete p.section; this.exclude(s, p.assetKey, 'ungrouped'); }
                if (g.role === 'umbrella') for (const key of this.keys(this.doc.state, g.id)) this.exclude(s, key, 'noUmbrella');
                s.sections = s.sections.filter(x => x.groupId !== g.id);
                s.groups = s.groups.filter(x => x.id !== g.id);
            } else throw new Error('Unknown group edit.');
        }, expectedRevision);
    }

    mergeState(s, source, target) {
        const from = this.group(s, source), to = this.group(s, target);
        if (from.id === to.id || from.division !== to.division || from.role !== to.role) throw new Error('Choose a different compatible group in the same division.');
        for (const section of s.sections) if (section.groupId === from.id) section.groupId = to.id;
        for (const g of s.groups) if (g.parent?.value === from.id) g.parent = decision(to.id);
        for (const p of s.placements) if (p.groupId.value === from.id) p.groupId = decision(to.id);
        s.groups = s.groups.filter(g => g.id !== from.id);
    }

    target(s, nameOrId, division, role, origin = 'manual', type) {
        const direct = s.groups.find(g => g.id === idOf(nameOrId));
        if (direct) { if (direct.division !== division || direct.role !== role) throw new Error('Target is in another division or has an incompatible role.'); return direct; }
        const matches = s.groups.filter(g => g.division === division && g.role === role && lower(g.label.value) === lower(nameOrId));
        if (matches.length) throw new Error('Select the existing group by ID. Refresh the group choices.');
        if (!clean(nameOrId)) throw new Error('Type a name first.');
        const g = { id: randomUUID(), division, role, label: decision(clean(nameOrId), origin), parent: decision(null, origin), metadata: decision({ legacyType: type || (division === 'music' ? role === 'umbrella' ? 'franchise' : 'album' : division === 'sfx' ? 'pack' : role === 'umbrella' ? 'series' : 'season') }, origin) };
        s.groups.push(g);
        return g;
    }

    ungroup(key, revision) {
        return this.edit({ action: 'ungroup', keys: [key], expectedRevision: revision });
    }

    exclude(s, key, kind) {
        s.exclusions = s.exclusions.filter(x => x.assetKey !== key || x.kind !== kind);
        s.exclusions.push({ assetKey: key, kind, decision: decision(true) });
    }

    join(key, target, revision) {
        return this.change(s => { const g = this.group(s, key); if (g.role !== 'set') throw new Error('Only a playable set can join a group.'); const to = target ? this.target(s, target, g.division, 'umbrella') : null; g.parent = decision(to?.id || null); delete g.section; if (!to) for (const k of this.keys(s, g.id)) this.exclude(s, k, 'noUmbrella'); }, revision);
    }

    metadata(key, field, value, revision) {
        return this.change(s => { const g = this.group(s, key); g.metadata = decision({ ...g.metadata?.value, [field]: value }); }, revision);
    }

    section(key, name, revision) {
        return this.change(s => {
            const g = this.group(s, key), parent = this.group(s, g.parent?.value);
            let section = s.sections.find(x => x.groupId === parent.id && lower(x.label.value) === lower(name));
            if (name && !section) { section = { id: randomUUID(), groupId: parent.id, label: decision(clean(name)) }; s.sections.push(section); }
            g.section = decision(section?.id || null);
        }, revision);
    }

    editSections({ action, groupId, sectionId, label, destinationId = null, keys = [], order = [], expectedRevision }) {
        return this.change(s => {
            const owner = this.group(s, groupId);
            const section = s.sections.find(x => x.id === sectionId && x.groupId === owner.id);
            const siblings = s.sections.filter(x => x.groupId === owner.id);
            if (['rename', 'remove'].includes(action) && !section) throw new Error('Section changed. Refresh and try again.');
            if (action === 'create') {
                if (!clean(label)) throw new Error('Type a section name first.');
                s.sections.push({ id: randomUUID(), groupId: owner.id, label: decision(clean(label)), order: decision(siblings.length) });
            } else if (action === 'rename') {
                if (!clean(label)) throw new Error('Type a section name first.');
                section.label = decision(clean(label));
            } else if (action === 'remove' || action === 'assign') {
                if (action === 'assign' && (!Array.isArray(keys) || !keys.length || new Set(keys).size !== keys.length)) throw new Error('Select distinct members first.');
                if (destinationId && (!siblings.some(x => x.id === destinationId) || destinationId === sectionId)) throw new Error('Choose another section in this group.');
                const members = action === 'remove' ? [...s.groups, ...s.placements].filter(x => x.section?.value === sectionId) : keys.map(key => s.groups.find(g => g.id === idOf(key)) || s.placements.find(p => p.assetKey === key));
                if (members.some(x => !x || ('assetKey' in x ? x.groupId.value !== owner.id : x.parent?.value !== owner.id))) throw new Error('Selected member changed or belongs to another group.');
                for (const member of members) member.section = decision(destinationId);
                if (action === 'remove') s.sections = s.sections.filter(x => x.id !== sectionId);
            } else if (action === 'reorderSections') {
                if (!Array.isArray(order) || order.length !== siblings.length || new Set(order).size !== order.length || order.some(id => !siblings.some(x => x.id === id))) throw new Error('Section order changed. Refresh and try again.');
                order.forEach((id, i) => { siblings.find(x => x.id === id).order = decision(i); });
            } else if (action === 'reorderMembers') {
                if (sectionId && !section) throw new Error('Section changed. Refresh and try again.');
                const members = [...s.groups.filter(x => x.parent?.value === owner.id && (x.section?.value || null) === (sectionId || null)), ...s.placements.filter(x => x.groupId.value === owner.id && (x.section?.value || null) === (sectionId || null))];
                if (!Array.isArray(order) || !order.length || new Set(order).size !== order.length || order.some(id => !members.some(x => (x.assetKey || x.id) === id))) throw new Error('Member order changed. Refresh and try again.');
                [...order, ...members.map(x => x.assetKey || x.id).filter(id => !order.includes(id))].forEach((id, i) => { const member = members.find(x => (x.assetKey || x.id) === id); member.order = decision(i); });
            } else throw new Error('Unknown section edit.');
        }, expectedRevision);
    }

    editSection(key, from, to, revision) {
        return this.change(s => {
            const g = this.group(s, key), found = s.sections.filter(x => x.groupId === g.id && x.label.value === from);
            if (found.length !== 1) throw new Error('Section changed. Refresh and try again.');
            const section = found[0];
            if (to !== null) { if (!clean(to)) throw new Error('Type a name first.'); section.label = decision(clean(to)); }
            else { for (const x of [...s.groups, ...s.placements]) if (x.section?.value === section.id) x.section = decision(null); s.sections = s.sections.filter(x => x.id !== section.id); }
        }, revision);
    }

    divider(key, label, revision) {
        return this.change(s => { const a = s.assets.find(a => a.key === key); if (!a || a.kind !== 'audio') throw new Error('Track changed. Refresh and try again.'); a.legacy = decision({ ...a.legacy?.value, dividers: clean(label).slice(0, 40) }); }, revision);
    }

    videos(keys, target, kind, whole, revision) {
        if (kind && !KINDS.includes(kind)) throw new Error('Unknown video kind.');
        return this.change(s => {
            const wanted = whole ? this.keys(s, this.group(s, keys[0]).id) : keys;
            if (!wanted.length) throw new Error('Select videos first.');
            const destination = target ? this.target(s, target, 'video', 'umbrella') : null;
            for (const key of wanted) {
                const a = s.assets.find(a => a.key === key), p = s.placements.find(p => p.assetKey === key);
                if (!a || a.kind !== 'video' || !p) throw new Error('Video changed. Refresh and try again.');
                const old = s.groups.find(g => g.id === p.groupId.value);
                const parent = destination || s.groups.find(g => g.id === (old?.parent?.value || (old?.role === 'umbrella' ? old.id : null)));
                if (!parent) throw new Error('Move this video to a group first.');
                const label = kind === 'clip' ? 'Clips' : ['ova', 'movie', 'special'].includes(kind) ? 'OVA & Movies' : old?.metadata?.value.group || 'Episodes';
                let child = s.groups.find(g => g.parent?.value === parent.id && g.metadata?.value.group === label);
                if (!child) { child = { id: randomUUID(), division: 'video', role: 'set', label: decision(label), parent: decision(parent.id), metadata: decision({ legacyType: 'season', group: label, number: null }) }; s.groups.push(child); }
                p.groupId = decision(child.id); delete p.section;
                a.legacy = decision({ ...a.legacy?.value, kinds: kind || 'episode' });
                s.exclusions = s.exclusions.filter(x => x.assetKey !== key);
            }
        }, revision);
    }

    reset(scope, revision) {
        return this.change(s => this.resetState(s, scope), revision);
    }

    resetState(s, scope) {
        const divisions = scope === 'music' ? ['music', 'sfx'] : scope === 'video' ? ['video'] : ['video', 'music', 'sfx', 'image', 'texture', 'gif'];
        const eligible = new Set(s.groups.filter(g => divisions.includes(g.division)).map(g => g.id));
        for (const p of s.placements) if (eligible.has(p.groupId.value) && p.groupId.origin === 'ai') { p.groupId = decision(null); delete p.section; this.exclude(s, p.assetKey, 'ungrouped'); }
        for (const g of s.groups) if (eligible.has(g.id)) for (const field of ['parent', 'section', 'order', 'aliases', 'metadata']) if (g[field]?.origin === 'ai') {
            if (field === 'parent') { if (g.section && ['manual', 'legacy'].includes(g.section.origin)) continue; g.parent = decision(null); delete g.section; }
            else delete g[field];
        }
        const used = new Set([...s.placements.map(p => p.groupId.value), ...s.groups.map(g => g.parent?.value)]);
        const removed = new Set(s.groups.filter(g => eligible.has(g.id) && g.label.origin === 'ai' && !used.has(g.id)).map(g => g.id));
        s.groups = s.groups.filter(g => !removed.has(g.id));
        s.sections = s.sections.filter(x => !removed.has(x.groupId));
    }

    applyProposals(proposals, picks, { expectedRevision, redo = false, scope = 'all' }) {
        return this.change(s => {
            if (redo) this.resetState(s, scope);
            const byId = new Map(proposals.map(p => [p.id, p]));
            const seen = new Set();
            const known = (name, division, role, type) => {
                const matches = s.groups.filter(g => g.division === division && g.role === role && (lower(g.label.value) === lower(name) || (g.aliases?.value || []).some(x => lower(x) === lower(name))));
                if (matches.length > 1) throw new Error('Ambiguous organizer target. Refresh and choose a unique group.');
                return matches[0] || this.target(s, name, division, role, 'ai', type);
            };
            const asset = p => {
                const matches = s.assets.filter(a => lower(a.path) === lower(p));
                if (matches.length !== 1) throw new Error('Organizer file is missing or ambiguous. Refresh and try again.');
                return matches[0];
            };
            const place = (a, g) => {
                if (s.exclusions.some(e => e.assetKey === a.key && ['manual', 'legacy'].includes(e.decision.origin))) throw new Error('Organizer cannot replace a manual or legacy exclusion.');
                a.division = g.division;
                const p = s.placements.find(p => p.assetKey === a.key);
                if (!p) throw new Error('Organizer placement is missing.');
                if (p.groupId.value !== g.id) { p.groupId = decision(g.id, 'ai'); delete p.section; }
            };
            for (const pick of picks) {
                const p = byId.get(pick.id);
                if (!p || seen.has(pick.id)) throw new Error('Organizer proposal changed. Run Organize again.');
                seen.add(pick.id);
                const name = clean(pick.name || p.name);
                if (!name) throw new Error('Organizer group needs a name.');
                if (p.type === 'album' || p.type === 'pack') {
                    const division = p.type === 'album' ? 'music' : 'sfx';
                    if (scope === 'video') throw new Error('Organizer proposal crosses the selected division.');
                    const g = known(name, division, 'set', p.type);
                    for (const entry of p.type === 'album' ? p.tracks || [] : (p.sounds || []).map(path => ({ path }))) {
                        const a = asset(entry.path);
                        if (a.kind !== 'audio') throw new Error('Organizer audio proposal contains another media kind.');
                        place(a, g);
                        if (entry.disc) a.legacy = decision({ ...a.legacy?.value, albums: { album: name, artist: entry.artist || '', disc: entry.disc } }, 'ai');
                    }
                } else if (p.type === 'franchise') {
                    if ((p.shows?.length || p.clips?.length) && scope === 'music') throw new Error('Organizer proposal crosses the selected division.');
                    if (p.paths?.length && scope === 'video') throw new Error('Organizer proposal crosses the selected division.');
                    if (p.paths?.length) {
                        const parent = known(name, 'music', 'umbrella', 'franchise');
                        for (const raw of p.paths) {
                            const a = asset(raw), placement = s.placements.find(x => x.assetKey === a.key);
                            const child = s.groups.find(g => g.id === placement?.groupId.value);
                            if (!child || child.role !== 'set' || child.division !== 'music') throw new Error('Organizer album target changed.');
                            if (s.exclusions.some(e => e.assetKey === a.key && ['manual', 'legacy'].includes(e.decision.origin))) throw new Error('Organizer cannot replace an exclusion.');
                            if (child.parent?.value !== parent.id) { child.parent = decision(parent.id, 'ai'); delete child.section; }
                        }
                    }
                    if (p.shows?.length || p.clips?.length) {
                        const parent = known(name, 'video', 'umbrella', 'series');
                        for (const key of p.shows || []) {
                            const source = this.group(s, key);
                            if (source.division !== 'video' || source.role !== 'umbrella') throw new Error('Organizer show target changed.');
                            if (source.id === parent.id) continue;
                            for (const g of s.groups.filter(g => g.parent?.value === source.id)) { g.parent = decision(parent.id, 'ai'); delete g.section; }
                            for (const placement of s.placements.filter(x => x.groupId.value === source.id)) placement.groupId = decision(parent.id, 'ai');
                            s.sections = s.sections.filter(x => x.groupId !== source.id);
                            s.groups = s.groups.filter(g => g.id !== source.id);
                        }
                        for (const clip of p.clips || []) {
                            const a = asset(clip.path);
                            if (a.kind !== 'video') throw new Error('Organizer video proposal contains another media kind.');
                            const label = clip.kind === 'clip' ? 'Clips' : clip.kind === 'episode' ? 'Episodes' : 'OVA & Movies';
                            let child = s.groups.find(g => g.parent?.value === parent.id && g.metadata?.value.group === label);
                            if (!child) { child = { id: randomUUID(), division: 'video', role: 'set', label: decision(label, 'ai'), parent: decision(parent.id, 'ai'), metadata: decision({ legacyType: 'season', group: label, number: clip.season?.n ?? null }, 'ai') }; s.groups.push(child); }
                            place(a, child);
                        }
                    }
                } else throw new Error('Unsupported organizer proposal.');
            }
            const original = new Set(this.doc.state.groups.map(g => g.id));
            for (const g of [...s.groups]) if (!original.has(g.id) && g.role === 'umbrella') {
                const children = s.groups.filter(c => c.parent?.value === g.id);
                if (children.length < 2 && !s.placements.some(p => p.groupId.value === g.id)) {
                    for (const child of children) { child.parent = decision(null, 'ai'); delete child.section; }
                    s.groups = s.groups.filter(x => x.id !== g.id);
                    s.sections = s.sections.filter(x => x.groupId !== g.id);
                }
            }
        }, expectedRevision, 'ai');
    }
}

module.exports = { LibraryOrganization, divisionOf };
