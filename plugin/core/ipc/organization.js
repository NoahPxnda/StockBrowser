// Organization IPC: group/section edits and undo, franchise and divider names.
// Called once from main.js with the main process' own services; tests call it with fakes.
const { orderRank } = require('../editactions');
const rankOf = g => orderRank({ division: g.division, role: g.role, type: g.metadata?.value?.legacyType, parentId: g.parent?.value, order: g.order?.value });

// Steps are { edit } or { sections }, applied in order; a membership edit confirms itself.
function validSteps(steps) {
    const valid = x => x && typeof x === 'object' && !x.edit !== !x.sections && typeof (x.edit || x.sections) === 'object'
        && (x.edit || x.sections).action !== 'drop' && (x.edit || x.sections).expectedRevision === undefined;
    return Array.isArray(steps) && steps.length > 0 && steps.length <= 500 && steps.every(valid);
}
function runSteps(organization, steps) {
    const state = () => organization.current();
    for (const step of steps) {
        const expectedRevision = state().revision;
        if (step.sections) { organization.editSections({ ...step.sections, expectedRevision }); continue; }
        const edit = { ...step.edit, expectedRevision };
        if (edit.keys?.length && ['create', 'move', 'remove', 'merge', 'nest'].includes(edit.action)) edit.confirmation = organization.previewEdit(edit).confirmation;
        organization.edit(edit);
    }
}

function register(ipcMain, { organization, draft, ungroupCard, setAlbumFranchise, setAlbumSection, renameFranchiseSection, removeFranchiseSection, setDivider, setFranchiseTag, folderSource, organizationEdit, undoDrop, replanDrop, remember, wrap }) {
    ipcMain.handle('stock:ungroup', wrap(key => ungroupCard(key)));
    ipcMain.handle('stock:setFranchise', wrap((key, name, revision) => setAlbumFranchise(key, name, revision)));
    ipcMain.handle('stock:setSection', wrap((key, franchise, name) => setAlbumSection(key, franchise, name)));
    ipcMain.handle('stock:renameSection', wrap((key, from, to) => renameFranchiseSection(key, from, to)));
    ipcMain.handle('stock:removeSection', wrap((key, name) => removeFranchiseSection(key, name)));
    ipcMain.handle('stock:setDivider', wrap((key, label) => setDivider(key, label)));
    ipcMain.handle('stock:setFranchiseTag', wrap((key, tag) => setFranchiseTag(key, tag)));
    ipcMain.handle('stock:groupNames', wrap(key => ({ names: folderSource.groupNames(key), franchises: folderSource.franchiseNames() })));
    ipcMain.handle('stock:groupEditChoices', wrap(() => {
        const doc = organization.current();
        return { revision: doc.revision, ...(draft ? { changes: draft.state().changes } : {}), canUndo: !!doc.undo, canRedo: !!doc.redo, groups: [...doc.state.groups].sort((a, b) => rankOf(a) - rankOf(b) || a.label.value.localeCompare(b.label.value, undefined, { numeric: true })).map(g => ({ id: g.id, name: g.label.value, division: g.division, role: g.role, parentId: g.parent?.value || null, sectionId: g.section?.value || null, color: g.color?.value || 0, hidden: !!g.hidden })), sections: [...doc.state.sections].sort((a, b) => (a.order?.value ?? Infinity) - (b.order?.value ?? Infinity) || a.label.value.localeCompare(b.label.value, undefined, { numeric: true })).map(s => ({ id: s.id, groupId: s.groupId, name: s.label.value })) };
    }));
    // Edit library's draft: save writes it once and closes it, discard just closes it.
    ipcMain.handle('stock:draftOpen', wrap(() => draft.open()));
    ipcMain.handle('stock:draftState', wrap(() => draft.state()));
    ipcMain.handle('stock:draftSave', wrap(() => organizationEdit(() => draft.save())));
    ipcMain.handle('stock:draftDiscard', wrap(() => draft.discard()));
    // Shows a drop menu entry on a throwaway copy of the draft.
    ipcMain.handle('stock:draftPreview', wrap(steps => {
        if (!validSteps(steps)) throw new Error('Invalid group edit.');
        return draft.preview(steps);
    }));
    ipcMain.handle('stock:draftPreviewEnd', wrap(() => draft.endPreview()));
    ipcMain.handle('stock:organizationUngrouped', wrap(options => { const result = organization.ungrouped(options); remember?.(result.items); return result; }));
    ipcMain.handle('stock:organizationTree', wrap(options => organization.tree(options)));
    ipcMain.handle('stock:organizationReview', wrap(options => organization.review(options)));
    ipcMain.handle('stock:organizationOverview', wrap(() => organization.overview()));
    ipcMain.handle('stock:editGroups', wrap(edit => organizationEdit(() => {
        if (edit?.action === 'drop') throw new Error('Invalid group edit.'); // only an Explorer drop makes one
        draft?.endPreview?.();
        // A combine is one draft step with its own label (the draft would call it "Edited").
        if (edit?.action === 'disc' && Array.isArray(edit.keys) && draft?.draft?.()) return draft.group(() => organization.edit(edit), { label: `Combined ${edit.keys.length + 1} groups` });
        return organization.edit(edit);
    })));
    ipcMain.handle('stock:previewGroupEdit', wrap(edit => organization.previewEdit(edit)));
    ipcMain.handle('stock:editSections', wrap(edit => organizationEdit(() => { draft?.endPreview?.(); return organization.editSections(edit); })));
    // Several group or divider edits as one draft step.
    ipcMain.handle('stock:editSteps', wrap((steps, options) => organizationEdit(() => {
        const { revision, fold, label } = options || {};
        if (!validSteps(steps) || !Number.isSafeInteger(revision) || label !== undefined && typeof label !== 'string') throw new Error('Invalid group edit.');
        return draft.group(() => {
            const state = () => organization.current();
            if (state().revision !== revision) throw new Error('Stale organization revision. Refresh and try again.');
            const before = new Set(state().state.groups.map(g => g.id));
            runSteps(organization, steps);
            return { created: state().state.groups.filter(g => !before.has(g.id)).map(g => g.id) };
        }, { fold: !!fold, label });
    })));
    // Undoing a drop also removes the links it added.
    ipcMain.handle('stock:undoOrganization', wrap(revision => organizationEdit(() => (organization.current().lastDrop ? undoDrop(revision) : organization.undo(revision)))));
    ipcMain.handle('stock:undoDrop', wrap(({ revision } = {}) => organizationEdit(() => undoDrop(revision))));
    ipcMain.handle('stock:reapplyDrop', wrap(({ dropId, overrides } = {}) => organizationEdit(() => replanDrop(dropId, overrides))));
    ipcMain.handle('stock:redoOrganization', wrap(revision => organizationEdit(() => organization.redo(revision))));
}

module.exports = { register, runSteps };
