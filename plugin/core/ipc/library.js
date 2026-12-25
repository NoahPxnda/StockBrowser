// Library / project IPC: the Library list (inventory, "This project" reconcile, groups, pages) and the project list.
// Called once from main.js with the main process' own services; tests call it with fakes.
const { pageOf, ListCache } = require('../librarypage');
const { countsOf } = require('../libraryview');

function register(ipcMain, { bridge, devlog, decorate, library, folderSource, settings, applyFilters, tagNames, organization, remember, wrap, knownFps = a => a.fps || 0 }) {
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
    const libraryItems = async params => {
        // Kept: groupList also refreshes the folder scan that organization.groupItems below reads.
        await libraryStage('inventory', () => folderSource.groupList(settings));
        let project = params.project || 'all';
        if (project === 'current') {
            const current = await libraryStage('project', currentProject);
            project = (current || {}).id || '-none-';
            if (current) await libraryStage('reconcile', () => reconcileProject(current));
        }
        let hidden = [];
        const files = await libraryStage('list', () => {
            let all = library.list({ ...params, project, tagsOf: tagNames });
            if (params.filters?.fps) all = all.map(a => ({ ...a, fps: knownFps(a) }));
            const kept = applyFilters(all, params.filters);
            const shown = new Set(kept);
            hidden = all.filter(a => !shown.has(a));
            return kept;
        });
        return { items: !params.query && !params.tag ? await libraryStage('groups', () => organization.groupItems(files, { ...params, project })) : files, hidden };
    };
    const libraryList = new ListCache(30000);
    ipcMain.handle('stock:library', wrap(async params => {
        const { page = 1, ...rest } = params;
        // Page 1 always recomputes (the library may have changed); later pages reuse that list.
        if (page === 1) libraryList.key = null;
        const all = await libraryList.getAsync(JSON.stringify(rest), () => libraryItems(rest), Date.now(), page > 1);
        const { items, hasMore } = pageOf(all.items, page);
        const hidden = page === 1 ? all.hidden : [];
        const joined = [...items, ...hidden];
        remember(joined);
        const out = await libraryStage('decorate', () => decorate(joined));
        return { items: out.slice(0, items.length), hiddenItems: out.slice(items.length), hidden: hidden.length, errors: [], hasMore, exhausted: [], ...(page === 1 ? { counts: countsOf(all.items) } : {}) };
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
