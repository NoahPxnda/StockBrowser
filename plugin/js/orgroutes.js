// Every organisation launch point maps to one shared-guide entry: exact caller, pool, target and mode. Never broadens scope.
(function (root) {
    const division = i => i.division || (i.kind === 'audio' ? (i.category === 'music' ? 'music' : 'sfx') : i.kind);
    const Routes = {
        setup: caller => ({ caller }),
        albums: caller => ({ caller, target: { division: 'music' } }),
        reset: pool => ({ caller: 'library', ...(pool ? { pool, reset: true } : {}) }),
        // A group card targets its stable group; a file selection targets exactly those files.
        group: item => ({ caller: 'library', target: { division: division(item), ...(item.group?.stable ? { groupId: item.group.id } : { assetKeys: [item.key] }) } }),
        files(items) {
            const divisions = new Set(items.map(division));
            if (divisions.size !== 1) throw Error('Pick files or groups in one media type.');
            return { caller: 'library', target: { division: [...divisions][0], assetKeys: items.map(i => i.key) } };
        },
        division,
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = Routes;
    else root.OrganizationRoutes = Routes;
})(typeof window !== 'undefined' ? window : globalThis);
