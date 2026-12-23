// Keyboard shortcuts: the list of rebindable actions, their default keys, and matching a key press
// to an action. Pure, so the panel loads it as a plain script (window.Shortcuts) and tests require() it.
// A key is written as a chord string: "Ctrl+K", "Ctrl+Alt+Shift+L", "Space", "Home". Only the keys the
// user changed are stored (settings.shortcuts = { actionId: chord }); everything else follows the default.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.Shortcuts = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const ACTIONS = [
        { id: 'palette', group: 'Interface', label: 'Open the action palette', def: 'Ctrl+K' },
        { id: 'organization.edit', group: 'Interface', label: 'Edit library on / off', def: 'Ctrl+Shift+E' },
        { id: 'card.bigger', group: 'Interface', label: 'Bigger results', def: 'Ctrl+=' },
        { id: 'card.smaller', group: 'Interface', label: 'Smaller results', def: 'Ctrl+-' },
        { id: 'card.reset', group: 'Interface', label: 'Reset result size', def: 'Ctrl+0' },
        { id: 'app.restart', group: 'Interface', label: 'Restart Stock Browser', def: 'Ctrl+Shift+R' },
        ...[['online', 'Online'], ['folders', 'Library'], ['disk', 'Folders'], ['collections', 'Collections']]
            .map(([scope, name], i) => ({ id: 'scope.' + scope, group: 'Interface', label: 'Go to ' + name, def: 'Ctrl+' + (i + 1) })),
        ...[1, 2, 3, 4, 5, 6, 7].map(n => ({ id: 'kind.' + n, group: 'Interface', label: `Media type ${n}, counted from the left`, def: 'Alt+' + n })),
        { id: 'player.play', group: 'Playback', label: 'Play / pause', def: 'Space' },
        { id: 'player.back', group: 'Playback', label: 'Shuttle backward', def: 'J' },
        { id: 'player.pause', group: 'Playback', label: 'Pause (shuttle stop)', def: 'K' },
        { id: 'player.fwd', group: 'Playback', label: 'Shuttle forward', def: 'L' },
        { id: 'player.mute', group: 'Playback', label: 'Mute / unmute', def: 'M' },
        { id: 'player.start', group: 'Playback', label: 'Jump to the start', def: 'Home' },
        { id: 'player.end', group: 'Playback', label: 'Jump to the end', def: 'End' },
        { id: 'search.focus', group: 'Search and navigation', label: 'Focus search', def: '/' },
        { id: 'card.add', group: 'Search and navigation', label: 'Add to the timeline: the open clip, the picked cards, or the card under the pointer', def: 'R' },
        { id: 'player.previous', group: 'Search and navigation', label: 'Previous clip', def: 'ArrowLeft', aliases: ['ArrowUp', 'PageUp'] },
        { id: 'player.next', group: 'Search and navigation', label: 'Next clip', def: 'ArrowRight', aliases: ['ArrowDown', 'PageDown'] },
        { id: 'mark.in', group: 'Marks and trimming', label: 'Set the in point', def: 'I' },
        { id: 'mark.out', group: 'Marks and trimming', label: 'Set the out point', def: 'O' },
        { id: 'mark.clear', group: 'Marks and trimming', label: 'Clear in / out', def: 'Alt+X' },
        { id: 'player.frameBack', group: 'Marks and trimming', label: 'Step one frame back', def: 'Shift+ArrowLeft' },
        { id: 'player.frameForward', group: 'Marks and trimming', label: 'Step one frame forward', def: 'Shift+ArrowRight' },
        // Edit mode only (chunk 209): active while editing groups, never while playing, so they may reuse playback keys.
        { id: 'edit.open', group: 'Edit mode', scope: 'edit', label: 'Open / close the group', def: 'Enter' },
        { id: 'edit.rename', group: 'Edit mode', scope: 'edit', label: 'Rename the group', def: 'F2' },
        { id: 'edit.group', group: 'Edit mode', scope: 'edit', label: 'Put in a new franchise', def: 'G' },
        { id: 'edit.newGroup', group: 'Edit mode', scope: 'edit', label: 'New group from the files', def: 'N' },
        { id: 'edit.merge', group: 'Edit mode', scope: 'edit', label: 'Combine the selected groups', def: 'M' },
        { id: 'edit.remove', group: 'Edit mode', scope: 'edit', label: 'Remove from group / ungroup', def: 'Delete' },
        { id: 'edit.divider', group: 'Edit mode', scope: 'edit', label: 'Add a divider to the franchise', def: 'D' },
        { id: 'edit.contents', group: 'Edit mode', scope: 'edit', label: 'Group contents: names or thumbnails', def: 'T' },
        { id: 'edit.ungrouped', group: 'Edit mode', scope: 'edit', label: 'Ungrouped list on / off', def: 'U' },
        { id: 'edit.select', group: 'Edit mode', scope: 'edit', label: 'Quick preview, or open the group', def: 'Space' },
        { id: 'edit.undo', group: 'Edit mode', scope: 'edit', label: 'Undo the last group change', def: 'Ctrl+Z' },
        { id: 'edit.redo', group: 'Edit mode', scope: 'edit', label: 'Redo the undone group change', def: 'Ctrl+Shift+Z' },
        { id: 'edit.details', group: 'Edit mode', scope: 'edit', label: 'Details of the group or file', def: 'I' },
        { id: 'edit.top', group: 'Edit mode', scope: 'edit', label: 'Move to top', def: 'P' },
        { id: 'edit.hide', group: 'Edit mode', scope: 'edit', label: 'Hide / show while browsing', def: 'H' },
        ...[1, 2, 3, 4, 5, 6].map(n => ({ id: 'edit.color' + n, group: 'Edit mode', scope: 'edit', label: 'Colour tag ' + n, def: String(n) })),
        { id: 'edit.color0', group: 'Edit mode', scope: 'edit', label: 'Clear colour tag', def: '0' },
    ];
    // Keys that work but cannot be changed here (shown in the list; they also block clashes).
    const FIXED = [
        { chord: 'Escape', label: 'Close / cancel (contextual)' },
        { chord: 'Tab', label: 'Move focus (native)' },
        { chord: 'Shift+Tab', label: 'Move focus backward (native)' },
        ...['A', 'C', 'V', 'X', 'Z', 'Y'].map(key => ({ chord: `Ctrl+${key}`, label: 'Native text editing' })),
    ];
    const byId = Object.fromEntries(ACTIONS.map(a => [a.id, a]));
    const MODS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph']);

    // Key press -> chord string, or null for a lone modifier. + and = are one key; so are - and _.
    function chord(e) {
        if (!e || typeof e.key !== 'string' || MODS.has(e.key)) return null;
        let key = e.key, shift = !!e.shiftKey;
        const code = e.code || '';
        if (code === 'NumpadAdd') key = '=';
        else if (code === 'NumpadSubtract') key = '-';
        else if (/^Numpad\d$/.test(code)) key = code.slice(6);
        if (key === '+' || key === '_') { key = key === '+' ? '=' : '-'; shift = false; }
        if (key === ' ') key = 'Space';
        else if (key.length === 1) key = key.toUpperCase();
        if (code === 'NumpadAdd' || code === 'NumpadSubtract') shift = false;
        return [(e.ctrlKey || e.metaKey) && 'Ctrl', e.altKey && 'Alt', shift && 'Shift', key].filter(Boolean).join('+');
    }

    const overrides = s => (s && s.shortcuts && typeof s.shortcuts === 'object' ? s.shortcuts : {});

    function binding(settings, id) {
        const a = byId[id];
        if (!a) return null;
        const v = overrides(settings)[id];
        return typeof v === 'string' && v ? v : a.def;
    }

    const bindings = (settings, action) => binding(settings, action.id) === action.def ? [action.def, ...(action.aliases || [])] : [binding(settings, action.id)];

    // The action a key press triggers (limited to `ids` when given), or null.
    function actionFor(e, settings, ids) {
        if (e?.key === ' ' && e.target?.tagName === 'BUTTON' && e.target.id !== 'pClose') return null;
        const c = chord(e);
        if (!c) return null;
        for (const a of ACTIONS) if ((ids ? ids.includes(a.id) : a.scope !== 'edit') && bindings(settings, a).includes(c)) return a.id;
        return null;
    }

    // Who already uses this chord? -> { label } or null. An action's own current key is not a clash.
    function conflict(settings, id, c) {
        // An edit-mode key clashes only with other edit keys and the Interface group; any other key ignores edit keys.
        const edit = byId[id]?.scope === 'edit';
        for (const a of ACTIONS) {
            if (a.id === id || !bindings(settings, a).includes(c)) continue;
            if (edit ? a.scope === 'edit' || a.group === 'Interface' : a.scope !== 'edit') return { label: a.label };
        }
        const hover = String((settings && settings.hoverKey) || 'p').toUpperCase();
        if (c === hover) return { label: 'Preview the card under the pointer (hover previews off)' };
        const f = FIXED.find(x => x.chord === c && !(edit && x.label === 'Native text editing'));
        return f ? { label: f.label } : null;
    }

    // New overrides object with `id` set to `c`; a chord equal to the default removes the override.
    function setBinding(current, id, c) {
        const next = { ...(current || {}) };
        if (!byId[id] || c === byId[id].def) delete next[id]; else next[id] = c;
        return next;
    }

    return { ACTIONS, FIXED, chord, binding, actionFor, conflict, setBinding };
});
