// Organization IPC: the organizer run, group/section edits and undo, franchise and divider names.
// Called once from main.js with the main process' own services; tests call it with fakes.
const { INFO: ENRICH_INFO } = require('../enrichment');
const { INFO: ALBUM_INFO } = require('../albumreview');
const { divisionsOK } = require('../organizationjobs');
const { choices } = require('../librarysetup');
function register(ipcMain, { organization, organizeInfo, organizeRun, librarySetup, ungroupCard, setVideoKind, setAlbumFranchise, setAlbumSection, renameFranchiseSection, removeFranchiseSection, setDivider, setFranchiseTag, folderSource, organizationEdit, tv, searcher, remember, settings, wrap }) {
    const setupOptions = (value, allowed, selected = false) => {
        if (value === undefined) value = {};
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !allowed.includes(k))
            || 'runId' in value && (typeof value.runId !== 'string' || !value.runId.length || value.runId.length > 80)
            || 'retry' in value && typeof value.retry !== 'boolean'
            || 'authorization' in value && (typeof value.authorization !== 'string' || !/^[a-f0-9]{64}$/.test(value.authorization))
            || 'expectedRevision' in value && (!Number.isSafeInteger(value.expectedRevision) || value.expectedRevision < 0)) throw new Error('Invalid Library setup options');
        if (selected) choices(value);
        if ('choices' in value) choices(value.choices);
        return value;
    };
    ipcMain.handle('stock:librarySetupStart', wrap(value => {
        const opts = setupOptions(value, ['jobs', 'divisions', 'future', 'mode', 'pools', 'authorization', 'expectedRevision'], true);
        if (!opts.authorization) throw new Error('Invalid Library setup authorization');
        return librarySetup.start(opts);
    }));
    ipcMain.handle('stock:librarySetupStatus', wrap(value => { setupOptions(value, []); return librarySetup.status(); }));
    ipcMain.handle('stock:librarySetupScope', wrap(value => librarySetup.scope(setupOptions(value, ['jobs', 'divisions', 'future', 'mode', 'pools'], true))));
    let rebuildPreview = null;
    ipcMain.handle('stock:librarySetupRebuild', wrap(async value => {
        if (!value || typeof value !== 'object' || Array.isArray(value)
            || Object.keys(value).some(k => !['choices', 'apply', 'confirmation'].includes(k))
            || typeof value.apply !== 'boolean' || value.confirmation !== undefined && typeof value.confirmation !== 'string') throw Error('Invalid AI rebuild.');
        const selected = choices(value.choices);
        if (!selected.pools || selected.divisions.length !== 1) throw Error('Choose one exact media pool.');
        const idle = () => { const s = librarySetup.status(); if (s.runId && !['completed', 'completed-with-exceptions', 'cancelled'].includes(s.state)) throw Error('Finish or cancel setup before rebuilding.'); };
        idle(); const scope = await librarySetup.scope(selected); idle();
        if (!scope.keys.length) throw Error('No matching files in these folders.');
        const division = selected.divisions[0], input = organization.proposalInput(division, { assetKeys: scope.keys }, 'automatic');
        const groups = new Set(input.state.groups.filter(g => g.division === division && organization.keys(input.state, g.id).length
            && organization.keys(input.state, g.id).every(k => input.keys.has(k))).map(g => g.id));
        const next = require('../organizationproposals').clearScope(input.state, input, { mode: 'rebuild', groupIds: groups });
        const fingerprint = require('../organizationjobs').digest([selected, scope, input.revision, input.state, next]);
        if (value.apply) {
            if (!rebuildPreview || rebuildPreview.fingerprint !== fingerprint || rebuildPreview.token !== value.confirmation) throw Error('Preview and confirm this exact scope again.');
            rebuildPreview = null;
            return organizationEdit(() => organization.commitCandidate(input, next, 'manual'));
        }
        if (JSON.stringify(next) === JSON.stringify(input.state)) throw Error('No AI-owned organisation to rebuild in this scope.');
        rebuildPreview = { fingerprint, token: require('node:crypto').randomUUID() };
        return { confirmation: rebuildPreview.token, files: scope.keys.length,
            changed: input.state.placements.filter(p => input.keys.has(p.assetKey) && p.groupId.value && next.placements.find(n => n.assetKey === p.assetKey)?.groupId.value === null).length };
    }));
    ipcMain.handle('stock:librarySetupPause', wrap(value => librarySetup.pause(setupOptions(value, ['expectedRevision', 'runId']))));
    ipcMain.handle('stock:librarySetupResume', wrap(value => librarySetup.resume(setupOptions(value, ['expectedRevision', 'runId', 'authorization', 'retry']))));
    ipcMain.handle('stock:librarySetupContinue', wrap(value => librarySetup.continue(setupOptions(value, ['runId', 'expectedRevision', 'authorization', 'choices']))));
    ipcMain.handle('stock:librarySetupCancel', wrap(value => librarySetup.cancel(setupOptions(value, ['runId', 'expectedRevision']))));
    ipcMain.handle('stock:librarySetupInfo', wrap(value => {
        if (value === undefined) return librarySetup.info();
        const opts = setupOptions(value, ['jobs', 'divisions', 'future', 'mode', 'pools'], true);
        return librarySetup.prepareInfo ? librarySetup.prepareInfo(opts) : librarySetup.info(opts);
    }));
    const options = (value, field) => {
        if (value === undefined) return {};
        const fields = Array.isArray(field) ? field : [field];
        if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(k => !fields.includes(k))
            || fields.some(k => k in value && typeof value[k] !== 'boolean')) throw new Error('Invalid organization options');
        return value;
    };
    ipcMain.handle('stock:organizeStart', wrap(opts => {
        if (opts === undefined) return organizeRun.start({});
        if (!opts || typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Invalid organization options');
        if (opts.mode === 'leftovers') { const { mode, ...flags } = opts; return organizeRun.start({ mode, estimate: options(flags, ['estimate']).estimate === true }); }
        const { divisions, ...flags } = opts;
        options(flags, ['retry', 'restart']);
        if ('divisions' in opts && !divisionsOK(divisions)) throw new Error('Invalid organization options');
        return organizeRun.start({ ...flags, ...(divisions ? { divisions } : {}) });
    }));
    ipcMain.handle('stock:organizeStatus', wrap(opts => organizeRun.status(options(opts, 'exceptions'))));
    ipcMain.handle('stock:organizePause', wrap(() => organizeRun.pause()));
    ipcMain.handle('stock:organizeInfo', wrap(async () => ({ ...organizeInfo(true), enrich: { sent: ALBUM_INFO.sent, allowance: ALBUM_INFO.allowance + ' ' + ENRICH_INFO.allowance }, ungrouped: 0, fixes: organization.fixes.count() })));
    ipcMain.handle('stock:organizeRefine', wrap(opts => organizeRun.refine(opts || {})));
    ipcMain.handle('stock:organizePreview', wrap(opts => organizeRun.preview(opts || {})));
    ipcMain.handle('stock:organizeApply', wrap(opts => organizeRun.apply(opts || {})));
    ipcMain.handle('stock:organizeCancel', wrap(opts => {
        if (options(opts, 'discardPending').discardPending === true) organizeRun.discardPending();
        else organizeRun.cancel();
        return true;
    }));
    ipcMain.handle('stock:organizeStopHere', wrap(() => organizeRun.stopHere()));
    ipcMain.handle('stock:ungroup', wrap(key => ungroupCard(key)));
    ipcMain.handle('stock:confirmGroup', wrap((key, revision) => organizationEdit(() => organization.confirm(key, revision))));
    ipcMain.handle('stock:setVideoKind', wrap((keys, kind) => setVideoKind(keys, kind)));
    ipcMain.handle('stock:setFranchise', wrap((key, name, revision) => setAlbumFranchise(key, name, revision)));
    ipcMain.handle('stock:setSection', wrap((key, franchise, name) => setAlbumSection(key, franchise, name)));
    ipcMain.handle('stock:renameSection', wrap((key, from, to) => renameFranchiseSection(key, from, to)));
    ipcMain.handle('stock:removeSection', wrap((key, name) => removeFranchiseSection(key, name)));
    ipcMain.handle('stock:setDivider', wrap((key, label) => setDivider(key, label)));
    ipcMain.handle('stock:setFranchiseTag', wrap((key, tag) => setFranchiseTag(key, tag)));
    ipcMain.handle('stock:groupNames', wrap(key => ({ names: folderSource.groupNames(key), franchises: folderSource.franchiseNames() })));
    ipcMain.handle('stock:groupEditChoices', wrap(() => {
        const doc = organization.current();
        return { revision: doc.revision, canUndo: !!doc.undo, canRedo: !!doc.redo, groups: [...doc.state.groups].sort((a, b) => (a.order?.value ?? Infinity) - (b.order?.value ?? Infinity) || a.label.value.localeCompare(b.label.value, undefined, { numeric: true })).map(g => ({ id: g.id, name: g.label.value, division: g.division, role: g.role, parentId: g.parent?.value || null, sectionId: g.section?.value || null, color: g.color?.value || 0, hidden: !!g.hidden })) };
    }));
    ipcMain.handle('stock:organizationUngrouped', wrap(options => { const result = organization.ungrouped(options); remember?.(result.items); return result; }));
    ipcMain.handle('stock:organizationReview', wrap(options => organization.review(options)));
    ipcMain.handle('stock:organizationOverview', wrap(() => organization.overview()));
    ipcMain.handle('stock:editGroups', wrap(edit => organizationEdit(() => organization.edit(edit))));
    ipcMain.handle('stock:previewGroupEdit', wrap(edit => organization.previewEdit(edit)));
    ipcMain.handle('stock:editSections', wrap(edit => organizationEdit(() => organization.editSections(edit))));
    ipcMain.handle('stock:startOver', wrap(() => {
        const status = librarySetup.status();
        if (status.runId && !['completed', 'completed-with-exceptions', 'cancelled'].includes(status.state)) throw Error('Finish or cancel setup before rebuilding.');
        organizeRun.assertSetupReady();
        return organizationEdit(() => organization.startOver(settings));
    }));
    ipcMain.handle('stock:undoOrganizeRun', wrap(() => organizationEdit(() => organization.undoRun(organization.lastRunId(), organization.current().revision, settings))));
    ipcMain.handle('stock:undoOrganization', wrap(revision => organizationEdit(() => organization.undo(revision))));
    ipcMain.handle('stock:redoOrganization', wrap(revision => organizationEdit(() => organization.redo(revision))));
    // A show's information is asked for again (TVmaze, and the AI when the name finds nothing).
    ipcMain.handle('stock:lookupAgain', wrap(key => { const name = folderSource.showNameOf(key); if (name) tv.forget(name); searcher.cache.clear(); return !!name; }));
}

module.exports = { register };
