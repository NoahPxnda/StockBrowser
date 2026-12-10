// Edit library's open draft, and the throwaway copy that previews a drop on top of it.
// real: the saved library; open(): a new draft; run(org, steps): applies edit steps; use(org|null): shows that library.
// afterSave(saved): runs once after a successful save (never on discard); what it returns is merged into the result.
function draftSlot({ real, open, run, use, afterSave }) {
    let draft = null, preview = null;
    const org = () => preview?.org || draft?.org || null;
    const show = (next, shown = null) => { draft = next; preview = shown; use(org()); };
    const endPreview = () => { if (preview) show(draft); };
    const state = () => ({ empty: draft?.empties() || [], changes: draft?.steps() || 0, dirty: !!draft?.dirty(), revision: (draft?.org || real)?.current().revision, touched: draft?.last() || { ids: [], divisions: [] }, ...(draft?.labels() || { undo: '', redo: '' }) });
    const need = () => { if (!draft) throw new Error('Open Edit library first.'); };
    return {
        draft: () => draft,
        org,
        state,
        open: () => { if (!draft) show(open()); return state(); },
        group: (action, options) => { need(); endPreview(); return draft.group(action, options); },
        // Shows what the steps would do. The copy is never saved.
        preview(steps) {
            need();
            show(draft, draft.fork());
            try { preview.group(() => run(preview.org, steps)); } catch (error) { endPreview(); throw error; }
            return { touched: preview.last() };
        },
        endPreview,
        // A failed save throws and keeps the draft.
        save: async options => {
            endPreview();
            const saved = draft ? draft.save(options) : { changes: 0, removed: 0 };
            show(null);
            return { ...saved, ...(await afterSave?.(saved)) };
        },
        discard: () => show(null),
    };
}

module.exports = { draftSlot };
