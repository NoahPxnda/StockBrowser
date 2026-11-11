// Keyboard shortcuts: the list of rebindable actions, their default keys, and matching a key press
// to an action. Pure, so the panel loads it as a plain script (window.Shortcuts) and tests require() it.
// A key is written as a chord string: "Ctrl+K", "Ctrl+Alt+Shift+L", "Space", "Home". Only the keys the
// user changed are stored (settings.shortcuts = { actionId: chord }); everything else follows the default.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.Shortcuts = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const ACTIONS = [
        { id: 'palette', group: 'Anywhere', label: 'Open the action palette', def: 'Ctrl+K' },
        { id: 'card.bigger', group: 'Results', label: 'Bigger results', def: 'Ctrl+=' },
        { id: 'card.smaller', group: 'Results', label: 'Smaller results', def: 'Ctrl+-' },
        { id: 'card.reset', group: 'Results', label: 'Reset result size', def: 'Ctrl+0' },
        { id: 'player.play', group: 'Player', label: 'Play / pause', def: 'Space' },
        { id: 'player.back', group: 'Player', label: 'Shuttle backward', def: 'J' },
        { id: 'player.pause', group: 'Player', label: 'Pause (shuttle stop)', def: 'K' },
        { id: 'player.fwd', group: 'Player', label: 'Shuttle forward', def: 'L' },
        { id: 'player.start', group: 'Player', label: 'Jump to the start', def: 'Home' },
        { id: 'player.end', group: 'Player', label: 'Jump to the end', def: 'End' },
    ];
    // Keys that work but cannot be changed here (shown in the list; they also block clashes).
    const FIXED = [
        { chord: 'I', label: 'Set the in point' },
        { chord: 'O', label: 'Set the out point' },
        { chord: 'Alt+X', label: 'Clear in / out' },
        { chord: '/', label: 'Search' },
        { chord: 'Escape', label: 'Close / cancel' },
        { chord: 'ArrowLeft', label: 'Previous clip' },
        { chord: 'ArrowRight', label: 'Next clip' },
        { chord: 'ArrowUp', label: 'Previous clip' },
        { chord: 'ArrowDown', label: 'Next clip' },
        { chord: 'Shift+ArrowLeft', label: 'Step one frame back' },
        { chord: 'Shift+ArrowRight', label: 'Step one frame forward' },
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

    // The action a key press triggers (limited to `ids` when given), or null.
    function actionFor(e, settings, ids) {
        const c = chord(e);
        if (!c) return null;
        for (const a of ACTIONS) if ((!ids || ids.includes(a.id)) && binding(settings, a.id) === c) return a.id;
        return null;
    }

    // Who already uses this chord? -> { label } or null. An action's own current key is not a clash.
    function conflict(settings, id, c) {
        for (const a of ACTIONS) if (a.id !== id && binding(settings, a.id) === c) return { label: a.label };
        const hover = String((settings && settings.hoverKey) || 'p').toUpperCase();
        if (c === hover) return { label: 'Turn hover previews on / off' };
        const f = FIXED.find(x => x.chord === c);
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
