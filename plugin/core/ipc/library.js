// Library / project IPC: the Library list (inventory, "This project" reconcile, groups, pages) and the project list.
// Called once from main.js with the main process' own services; tests call it with fakes.
const { pageOf, ListCache, indexEntries } = require('../librarypage');

function register(ipcMain, { bridge, devlog, decorate, library, folderSource, settings, applyFilters, tagNames, organization, tags, siteTagsFor, withCategory, remember, wrap }) {
    // The open Resolve project ({ id, name }); with none open, "This project" matches nothing.
    const currentProject = async () => {
        const st = await bridge.status().catch(() => ({}));
        return st && st.projectId ? { id: st.projectId, name: st.project } : null;
    };
    ipcMain.handle('stock:projectList', wrap(() => library.projects()));
    const libraryStage = (phase, fn) => devlog.checks ? devlog.time('library', `entry.${phase}`, fn) : fn();
    // The Project tab's "This project" shows the media actually in the open project (Media Pool /
    // timeline), not only what the panel placed. Reconcile from the cached Media Pool map — a superset
    // of the timeline, since placing a clip imports it — so library media laid outside the panel shows.
    const reconcileProject = async project => {
        const map = await bridge.poolMap().catch(() => null);
        if (!map || !map.size) return 0;
        return library.markProject(project, [...map.keys()]);
    };
    let siteBackfilled = false; // once per session: library entries from before site tags get theirs
    const backfillSiteTags = () => {
        siteBackfilled = true;
        try {
            const items = indexEntries(library.readIndex().items);
            const withTags = items.filter(i => i.asset && i.asset.tags);
            const todo = new Set(tags.missingSite(withTags.map(i => i.key)));
            const map = {};
            for (const i of withTags) if (todo.has(i.key)) map[i.key] = siteTagsFor(withCategory(i.asset));
            if (todo.size) tags.setSiteMany(map);
        } catch (e) { devlog.info('tags', 'site tag backfill failed', { error: e.message }); }
    };
    const libraryItems = async params => {
        if (!siteBackfilled) backfillSiteTags();
        // Kept: groupList also refreshes the folder scan that organization.groupItems below reads.
        await libraryStage('inventory', () => folderSource.groupList(settings));
        let project = params.project || 'all';
        if (project === 'current') {
            const current = await libraryStage('project', currentProject);
            project = (current || {}).id || '-none-';
            if (current) await libraryStage('reconcile', () => reconcileProject(current));
        }
        const files = await libraryStage('list', () => applyFilters(library.list({ ...params, project, tagsOf: tagNames }), params.filters));
        return !params.query && !params.tag ? libraryStage('groups', () => organization.groupItems(files, { ...params, project })) : files;
    };
    const libraryList = new ListCache(30000);
    ipcMain.handle('stock:library', wrap(async params => {
        const { page = 1, ...rest } = params;
        // Page 1 always recomputes (the library may have changed); later pages reuse that list.
        if (page === 1) libraryList.key = null;
        const all = await libraryList.getAsync(JSON.stringify(rest), () => libraryItems(rest));
        const { items, hasMore } = pageOf(all, page);
        remember(items);
        return { items: await libraryStage('decorate', () => decorate(items)), errors: [], hasMore, exhausted: [] };
    }));

    // Folders scope: one folder of the disk, read-only (chunk 218).
    ipcMain.handle('stock:disk', wrap(async ({ path: dir = '', kind = '', query = '' } = {}) => {
        const v = await folderSource.diskView(settings, dir, kind, String(query));
        remember(v.files);
        return { ...v, files: await decorate(v.files) };
    }));

    return { currentProject, libraryItems };
}

module.exports = { register };
