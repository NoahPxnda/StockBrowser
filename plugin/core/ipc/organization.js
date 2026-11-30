// Organization IPC: group/section edits and undo, franchise and divider names.
// Called once from main.js with the main process' own services; tests call it with fakes.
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
        return { revision: doc.revision, ...(draft ? { changes: draft.state().changes } : {}), canUndo: !!doc.undo, canRedo: !!doc.redo, groups: [...doc.state.groups].sort((a, b) => (a.order?.value ?? Infinity) - (b.order?.value ?? Infinity) || a.label.value.localeCompare(b.label.value, undefined, { numeric: true })).map(g => ({ id: g.id, name: g.label.value, division: g.division, role: g.role, parentId: g.parent?.value || null, sectionId: g.section?.value || null, color: g.color?.value || 0, hidden: !!g.hidden })) };
    }));
    // Edit library's draft: save writes it once and closes it, discard just closes it.
    ipcMain.handle('stock:draftOpen', wrap(() => draft.open()));
    ipcMain.handle('stock:draftState', wrap(() => draft.state()));
    ipcMain.handle('stock:draftSave', wrap(() => organizationEdit(() => draft.save())));
    ipcMain.handle('stock:draftDiscard', wrap(() => draft.discard()));
    ipcMain.handle('stock:organizationUngrouped', wrap(options => { const result = organization.ungrouped(options); remember?.(result.items); return result; }));
    ipcMain.handle('stock:organizationTree', wrap(options => organization.tree(options)));
    ipcMain.handle('stock:organizationReview', wrap(options => organization.review(options)));
    ipcMain.handle('stock:organizationOverview', wrap(() => organization.overview()));
    ipcMain.handle('stock:editGroups', wrap(edit => organizationEdit(() => {
        if (edit?.action === 'drop') throw new Error('Invalid group edit.'); // only an Explorer drop makes one
        return organization.edit(edit);
    })));
    ipcMain.handle('stock:previewGroupEdit', wrap(edit => organization.previewEdit(edit)));
    ipcMain.handle('stock:editSections', wrap(edit => organizationEdit(() => organization.editSections(edit))));
    // Undoing a drop also removes the links it added.
    ipcMain.handle('stock:undoOrganization', wrap(revision => organizationEdit(() => (organization.current().lastDrop ? undoDrop(revision) : organization.undo(revision)))));
    ipcMain.handle('stock:undoDrop', wrap(({ revision } = {}) => organizationEdit(() => undoDrop(revision))));
    ipcMain.handle('stock:reapplyDrop', wrap(({ dropId, overrides } = {}) => organizationEdit(() => replanDrop(dropId, overrides))));
    ipcMain.handle('stock:redoOrganization', wrap(revision => organizationEdit(() => organization.redo(revision))));
}

module.exports = { register };
