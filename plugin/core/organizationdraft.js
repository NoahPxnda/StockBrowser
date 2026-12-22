// Edit library's working copy: a LibraryOrganization whose store lives in memory, written once on save.
const { isDeepStrictEqual: same } = require('util');
const { staleError, checkState, validateState, enforceOrigin, clone, sameJson } = require('./organization');

const COLLECTIONS = { groups: x => x.id, sections: x => x.id, assets: x => x.key, placements: x => x.assetKey, exclusions: x => `${x.assetKey}|${x.kind}`, albumHistory: x => x.id };
const rows = (state, name) => { const out = new Map(), key = COLLECTIONS[name]; for (const x of state[name] || []) out.set(key(x), x); return out; };
const conflict = what => new Error(what ? `${what} was removed in another panel. Your changes to it can't be saved.` : 'The library changed while you edited, and your changes no longer fit. They\'re still here.');
const called = (row, key) => row?.label?.value ? `“${row.label.value}”` : row?.display?.value?.title ? `“${row.display.value.title}”` : 'Something you edited';

// The state to store: unchanged rows of the state before are used again, so an undo step costs only what it changed,
// and only the rest is copied. A stored state is therefore never changed in place: edits work on a copy.
const SHARED = new Set(['groups', 'sections', 'assets', 'placements', 'exclusions']);
function share(before, after) {
    const keep = (old, value) => (old !== undefined && sameJson(old, value) ? old : clone(value));
    return Object.fromEntries(Object.entries(after).filter(([, value]) => value !== undefined).map(([name, value]) => {
        if (!SHARED.has(name)) return [name, keep(before[name], value)];
        const was = rows(before, name), key = COLLECTIONS[name];
        return [name, value.map(row => keep(was.get(key(row)), row))];
    }));
}

// What a step changed, for the flash: card ids (groups, sections, moved files and their groups) and their divisions.
function touched(before, after) {
    const ids = new Set(), divisions = new Set();
    for (const name of ['groups', 'sections', 'assets', 'placements']) {
        const a = rows(before, name), b = rows(after, name);
        for (const key of new Set([...a.keys(), ...b.keys()])) {
            const x = a.get(key), y = b.get(key);
            if (x === y || same(x, y)) continue;
            ids.add(key);
            for (const [state, row] of [[before, x], [after, y]]) {
                if (!row) continue;
                const owner = name === 'sections' ? row.groupId : name === 'placements' ? row.groupId.value : null;
                if (owner) ids.add(owner);
                const division = row.division || state.groups.find(g => g.id === owner)?.division;
                if (division) divisions.add(division);
            }
        }
    }
    return { ids: [...ids], divisions: [...divisions] };
}

// Three-way merge by row and field: our edits on top of whatever changed underneath (a scan, a download).
// dropGone: a row our edits touched that another panel removed keeps the other panel's version instead of failing.
function merge(base, ours, theirs, dropGone = false) {
    const out = structuredClone(theirs);
    for (const name of Object.keys(COLLECTIONS)) {
        const was = rows(base, name), mine = rows(ours, name), now = rows(out, name);
        for (const key of new Set([...was.keys(), ...mine.keys()])) {
            const a = was.get(key), b = mine.get(key), c = now.get(key);
            if (same(a, b)) continue;
            if (!b) { now.delete(key); continue; }
            if (a && !c) { if (dropGone) continue; throw conflict(called(a)); }
            if (!c) { now.set(key, structuredClone(b)); continue; } // the save may change it; the draft's rows stay
            for (const field of new Set([...Object.keys(a || {}), ...Object.keys(b)])) {
                if (same(a?.[field], b[field])) continue;
                if (b[field] === undefined) delete c[field]; else c[field] = structuredClone(b[field]);
            }
        }
        if (now.size || out[name]) out[name] = [...now.values()];
    }
    return out;
}

// Removes groups with no files (a franchise once nothing under it has any), in the changed divisions only. Returns their names.
function dropEmptyGroups(state, divisions) {
    const full = new Set(state.placements.map(p => p.groupId.value));
    const parents = new Map(state.groups.map(g => [g.id, g.parent?.value]));
    for (let id of [...full]) while ((id = parents.get(id)) && !full.has(id)) full.add(id);
    const gone = state.groups.filter(g => !full.has(g.id) && divisions.has(g.division));
    const ids = new Set(gone.map(g => g.id));
    state.groups = state.groups.filter(g => !ids.has(g.id));
    state.sections = state.sections.filter(s => !ids.has(s.groupId));
    return gone.map(g => g.label.value);
}

// Removes dividers nothing sits under, in the changed divisions only. Returns how many.
function dropEmptyDividers(state, divisions) {
    const used = new Set([...state.groups, ...state.placements].map(x => x.section?.value).filter(Boolean));
    const groups = new Map(state.groups.map(g => [g.id, g]));
    const before = state.sections.length;
    state.sections = state.sections.filter(s => used.has(s.id) || !divisions.has(groups.get(s.groupId)?.division));
    return before - state.sections.length;
}

// Names a step for the Undo and Redo tooltips.
function describe(before, after) {
    const diff = name => {
        const a = rows(before, name), b = rows(after, name);
        return {
            added: [...b.keys()].filter(k => !a.has(k)).map(k => b.get(k)),
            removed: [...a.keys()].filter(k => !b.has(k)).map(k => a.get(k)),
            changed: field => [...b.keys()].filter(k => a.has(k) && !same(a.get(k)[field], b.get(k)[field])).map(k => [a.get(k), b.get(k)]),
        };
    };
    const groups = diff('groups'), sections = diff('sections'), placements = diff('placements'), assets = diff('assets');
    const name = row => row.label?.value ?? row.label;
    const groupName = id => { const g = after.groups.find(x => x.id === id); return g ? name(g) : 'Ungrouped'; };
    const many = (list, word) => `${list.length} ${word}${list.length === 1 ? '' : 's'}`;
    const one = list => (list.length === 1 ? name(list[0]) : many(list, 'group'));
    const marked = assets.changed('division').filter(([a, b]) => a.division !== b.division);
    if (marked.length) return `Marked ${many(marked, 'file')} as ${marked[0][1].division === 'sfx' ? 'a sound effect' : 'music'}`;
    if (groups.added.length) return `Created ${one(groups.added)}`;
    const renamed = groups.changed('label').filter(([a, b]) => name(a) !== name(b));
    if (renamed.length) return `Renamed ${name(renamed[0][0])} to ${name(renamed[0][1])}`;
    if (groups.removed.length) return `Removed ${one(groups.removed)}`;
    const nested = groups.changed('parent').filter(([a, b]) => a.parent?.value !== b.parent?.value);
    if (nested.length) return `Moved ${one(nested.map(x => x[1]))} to ${nested[0][1].parent?.value ? groupName(nested[0][1].parent.value) : 'the top'}`;
    const moved = placements.changed('groupId').filter(([a, b]) => a.groupId.value !== b.groupId.value).map(x => x[1]).concat(placements.added);
    if (moved.length) return `Moved ${many(moved, 'file')} to ${groupName(moved[0].groupId?.value)}`;
    if (placements.removed.length) return `Removed ${many(placements.removed, 'file')} from a group`;
    if (sections.added.length) return `Added divider ${name(sections.added[0])}`;
    if (sections.removed.length) return `Removed divider ${name(sections.removed[0])}`;
    const relabelled = sections.changed('label').filter(([a, b]) => name(a) !== name(b));
    if (relabelled.length) return `Renamed divider ${name(relabelled[0][0])} to ${name(relabelled[0][1])}`;
    const sectioned = groups.changed('section').concat(placements.changed('section')).filter(([a, b]) => a.section?.value !== b.section?.value);
    if (sectioned.length) return `Put ${many(sectioned, 'item')} in a divider`;
    const covered = groups.changed('metadata').filter(([a, b]) => a.metadata?.value?.reviewCover !== b.metadata?.value?.reviewCover);
    if (covered.length) return `Changed the cover of ${one(covered.map(x => x[1]))}`;
    const coloured = groups.changed('color').filter(([a, b]) => a.color?.value !== b.color?.value);
    if (coloured.length) return `Changed the colour of ${one(coloured.map(x => x[1]))}`;
    const hidden = groups.changed('hidden').filter(([a, b]) => !!a.hidden !== !!b.hidden);
    if (hidden.length) return `${hidden[0][1].hidden ? 'Hid' : 'Showed'} ${one(hidden.map(x => x[1]))}`;
    if (groups.changed('order').length || sections.changed('order').length || placements.changed('order').length) return 'Changed the order';
    return 'Edited the library';
}

// The part of OrganizationStore that LibraryOrganization uses, in memory, with many undo steps.
class DraftStore {
    constructor(real, doc, follow) {
        this.real = real;
        this.follow = follow;
        this.file = real.file; // folder views rescan when the real file changes
        this.reset(doc, doc.revision);
    }

    reset(doc, revision) {
        this.base = doc;
        this.past = [];
        this.future = [];
        this.last = { ids: [], divisions: [] };
        this.set(doc.state, revision);
    }

    set(state, revision) {
        const { lastDrop, undoTags, redo, ...rest } = this.base;
        this.doc = { ...rest, revision, state, undo: this.past.at(-1)?.before || null, ...(this.future.length ? { redo: this.future.at(-1).after } : {}) };
        return this.doc;
    }

    load() {
        // A draft without steps stays current with downloads and scans.
        if (this.follow && !this.past.length && !this.future.length) {
            const doc = this.real.load();
            if (doc && doc.revision !== this.base.revision) this.reset(doc, Math.max(this.doc.revision + 1, doc.revision));
        }
        return this.doc;
    }

    withLock(action) { return action(); }

    check(revision) { if (this.load().revision !== revision) throw staleError('The library changed. Refresh and try again.'); }

    commit(expectedRevision, candidate, origin) {
        this.check(expectedRevision);
        checkState(candidate);
        const before = this.doc.state, after = share(before, candidate);
        enforceOrigin(before, after, origin);
        this.last = touched(before, after);
        this.past.push({ before, after, touched: this.last, label: describe(before, after) });
        this.future = [];
        return this.set(after, expectedRevision + 1);
    }

    undo(expectedRevision) {
        this.check(expectedRevision);
        const step = this.past.pop();
        if (!step) throw new Error('Nothing to undo.');
        this.future.push(step);
        this.last = step.touched;
        return this.set(step.before, expectedRevision + 1);
    }

    redo(expectedRevision) {
        this.check(expectedRevision);
        const step = this.future.pop();
        if (!step) throw new Error('Nothing to redo.');
        this.past.push(step);
        this.last = step.touched;
        return this.set(step.after, expectedRevision + 1);
    }

    // Runs several edits as one step; fold adds them to the step before. A throw leaves the draft as it was.
    group(run, { fold = false, label } = {}) {
        this.load();
        const past = this.past.slice(), future = this.future, state = this.doc.state, last = this.last;
        let result;
        try { result = run(); } catch (error) {
            if (this.past.length !== past.length || this.future !== future) {
                Object.assign(this, { past, future, last });
                this.set(state, this.doc.revision + 1);
            }
            throw error;
        }
        if (this.past.length === past.length) return result;
        const from = fold && past.length ? past.length - 1 : past.length;
        const steps = this.past.splice(from);
        const before = steps[0].before, after = steps.at(-1).after;
        const union = key => [...new Set(steps.flatMap(s => s.touched[key]))];
        this.last = { ids: union('ids'), divisions: union('divisions') };
        this.past.push({ before, after, touched: this.last, label: label || (from < past.length ? steps[0].label : describe(before, after)) });
        this.set(this.doc.state, this.doc.revision);
        return result;
    }

    paint() { return this.load(); }

    // Tags live in another file: they save at once and are not a draft step.
    commitTags(expectedRevision, keys, edit) {
        this.check(expectedRevision);
        this.real.commitTags(this.real.load().revision, keys, edit);
        return this.load();
    }
}

function openDraft(organization, from = null) {
    const real = organization.store;
    const doc = from || organization.current();
    const store = new DraftStore(real, doc, !from);
    const org = Object.assign(Object.create(organization), { store, doc: store.doc, showEmpty: true });
    const changed = () => new Set(store.past.flatMap(s => s.touched.divisions));
    // Scans still write the real library; the draft only shows its own state.
    org.refresh = (files, settings, makeAsset, divisionOf) => {
        organization.refresh(files, settings, makeAsset, divisionOf);
        for (const k of ['inventory', 'inventoryComplete', 'hydrate']) delete org[k];
        org.current();
        return org.project(files);
    };
    const reload = () => { const fresh = organization.current(); store.reset(fresh, Math.max(store.doc.revision + 1, fresh.revision)); org.doc = store.doc; };
    return {
        org, store,
        steps: () => store.past.length,
        dirty: () => store.past.length > 0,
        labels: () => ({ undo: store.past.at(-1)?.label || '', redo: store.future.at(-1)?.label || '' }),
        last: () => store.last,
        group: (run, options) => store.group(run, options),
        // A throwaway draft of the current draft state, for previews.
        fork: () => openDraft(organization, store.load()),
        discard: reload,
        // The names save() would remove as empty groups.
        empties: () => dropEmptyGroups({ ...store.load().state }, changed()),
        save({ dropGone = false } = {}) {
            const changes = store.past.length;
            if (!changes) return { changes: 0, removed: 0, removedGroups: 0 };
            const current = organization.current();
            const mine = store.doc.state;
            const state = current.revision === store.base.revision ? structuredClone(mine) : merge(store.base.state, mine, current.state, dropGone);
            const divisions = changed();
            const removedGroups = dropEmptyGroups(state, divisions).length; // first: a divider may hold only an empty group
            const removed = dropEmptyDividers(state, divisions);
            try { validateState(state); } catch { throw conflict(); }
            // Net change against the saved library, so a mark that was undone is not in it.
            const was = rows(store.base.state, 'assets');
            const categories = [...rows(mine, 'assets').values()].filter(a => a.kind === 'audio' && was.get(a.key)?.division !== a.division).map(a => ({ key: a.key, category: a.division }));
            organization.change(s => { Object.assign(s, state); }, current.revision, 'manual');
            reload();
            return { changes, removed, removedGroups, categories };
        },
    };
}

module.exports = { openDraft };
