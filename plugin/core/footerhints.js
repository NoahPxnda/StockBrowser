// The footer's hint line: what can be done with the control under the pointer or holding focus.
// One table of [selector, text]; the first selector the element (or an ancestor) matches wins, so
// specific rows come before the containers around them. Pure: the panel loads it as window.FooterHints.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory(require('./shortcuts'));
    else root.FooterHints = factory(root.Shortcuts);
})(typeof self !== 'undefined' ? self : this, Shortcuts => {
    const ARROWS = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' };
    const key = (c, id) => Shortcuts.binding(c.settings, id).replace(/Arrow(Left|Right|Up|Down)/, m => ARROWS[m]);
    const join = (...parts) => parts.filter(Boolean).join(' · ');
    const NEEDS_RESOLVE = 'Open this panel from Resolve (Workspace → Workflow Integrations) to use this';
    const previewKey = c => String(c.settings.hoverKey || 'p').toUpperCase();
    const marks = c => `${key(c, 'mark.in')} / ${key(c, 'mark.out')}`;
    const cardItem = (n, c) => { const card = n.closest('.card'); return card ? c.item(card.dataset.key) : null; };
    const playerKeys = c => `${key(c, 'player.back')} / ${key(c, 'player.pause')} / ${key(c, 'player.fwd')}`;

    function plays(item) { return item.kind === 'video' || item.kind === 'audio'; }

    function card(node, c) {
        const item = cardItem(node, c);
        if (!item) return '';
        const off = c.settings.hoverPreviews === false;
        const live = plays(item);
        const mark = live && c.canMark(item);
        return join(
            live && (off ? `${previewKey(c)} plays` : 'Hover plays'),
            live ? 'Click the playing preview to jump, elsewhere or Enter to open' : 'Click or Enter opens',
            'Ctrl-click picks', 'Right-click for more', 'Drag to the timeline',
            mark && `${marks(c)} mark In and Out, Alt + right-drag marks a range`);
    }

    function track(node, c) {
        const item = cardItem(node, c);
        if (!item) return '';
        if (!node.querySelector('.no')?.textContent) return card(node, c);
        return join('Number opens the full preview', 'Click the playing waveform to jump', 'Ctrl-click picks', 'Right-click for more',
            'Drag to the timeline', `${marks(c)} mark In and Out`);
    }

    // Folder groups (albums, series, packs, franchises) and the sites' playlists.
    function group(node, c) {
        const item = cardItem(node, c);
        if (!item) return '';
        const menu = item.group?.id ? 'right-click: details'
            : (item.ytdlp && item.source === 'youtube') || (item.kind === 'audio' && item.source !== 'folders') ? 'right-click: open or download all' : '';
        return join('Click or Enter: see what is inside', menu);
    }

    function add(item, c) {
        if (!c.connected) return NEEDS_RESOLVE;
        return join('Click: add at the playhead in the timeline', item && c.hasSound(item) && 'Shift: video only · Alt: audio only',
            item && c.canConvert(item) && 'right-click: more, Convert to…');
    }

    const soundMenu = c => `Right-click: Normalize loudness, Compress volume${c.sound ? ', Skip silence' : ''}`;

    function stage(node, c) {
        const item = c.playerItem();
        if (!item) return '';
        if (item.kind === 'audio') return join('Drag across to scrub', 'Shift-drag marks a range', 'Right-drag marks In and Out', `${key(c, 'player.play')} play / pause`);
        if (item.kind === 'video' && !item.gif) return join('Click: play / pause', c.canMark(item) && 'Right-drag marks In and Out', 'Drag to the timeline');
        return 'Drag to the timeline';
    }

    const ACT = {
        add: (n, c) => add(cardItem(n, c), c),
        import: (n, c) => (c.connected ? 'Click: put it in the Media Pool only' : NEEDS_RESOLVE),
        download: () => 'Click: download to the library',
        open: () => 'Click: open the full preview',
        openlist: () => 'Click: see what is inside, pick some or download all',
        playlist: () => 'Click: download all',
        star: () => 'Click: star into collections',
        pick: () => 'Click: pick · while anything is picked a click adds or removes, Esc ends',
        cancel: () => 'Click: cancel the download',
        tag: () => 'Click: show everything with this tag',
        'tags-edit': () => 'Click: edit tags',
    };

    const TABLE = [
        // Player
        ['#pPrev', (n, c) => `Previous result (${key(c, 'player.previous')})`],
        ['#pNext', (n, c) => `Next result (${key(c, 'player.next')})`],
        ['#pClose', () => 'Close the player (Esc)'],
        ['.handle', n => `Drag to move the ${n.closest('.h-in') ? 'In' : 'Out'} point · double right-click removes it`],
        ['.mk', () => 'Click: go to this point · double right-click removes it'],
        ['[data-clear]', (n, c) => `Clear In and Out (${key(c, 'mark.clear')})`],
        ['.marks', (n, c) => `${marks(c)} mark In and Out at the playhead`],
        ['.tj', (n, c) => `Play backward (${key(c, 'player.back')}), again for faster`],
        ['.tl', (n, c) => `Play forward (${key(c, 'player.fwd')}), again for faster`],
        ['.tplay', (n, c) => `Play / pause (${key(c, 'player.play')}) · shuttle ${playerKeys(c)}`],
        ['.pvol', (n, c) => `Drag: volume · click the speaker or press ${key(c, 'player.mute')}: mute`],
        ['#pStage .pline', (n, c) => (c.playerItem()?.kind === 'audio' ? stage(n, c) : join('Drag to scrub', 'Shift-drag marks a range'))],
        ['#pStage', stage],
        ['#pAdd', (n, c) => (c.connected ? join(add(c.playerItem(), c), 'Enter') : NEEDS_RESOLVE)],
        ['#pImport', (n, c) => ACT.import(n, c)],
        ['#pDownload', ACT.download],
        ['#pDownloadAll', ACT.playlist],
        ['#pOpenList', ACT.openlist],
        ['#pCancel', ACT.cancel],
        ['#pFolder', () => 'Click: show the file in Explorer'],
        ['#pSimilar', () => 'Click: find similar results'],
        ['#pPage', () => 'Click: open the page on the site'],
        ['#pTags button', () => 'Click: show everything with this tag'],
        ['#pSaveAs', () => 'Choose: save as a sound effect or music'],
        ['#pYtMode', () => 'Choose: download video with audio, video only or audio only'],
        ['#player', (n, c) => `Esc closes · ${key(c, 'player.previous')} / ${key(c, 'player.next')} step through the results`],
        // Header and results bar
        ['#normBtn', () => 'Normalize loudness: every preview comes out equally loud (only what you hear)'],
        ['#compBtn', () => 'Compress volume: loud and quiet parts come out closer together (only what you hear)'],
        ['#skipBtn', () => 'Skip silence: sounds start at the first sound instead of a silent start'],
        ['#muteBtn', (n, c) => `Click: mute or unmute previews · ${soundMenu(c)}`],
        ['.vol-inline', (n, c) => `Drag: preview volume · ${soundMenu(c)}`],
        ['#searchForm', (n, c) => join('Type and press Enter to search', '/ lists filters', `${key(c, 'search.focus')} jumps here`, `${key(c, 'palette')}: actions`)],
        ['#filtersPanel', () => 'Set filters · Esc closes'],
        ['#filtersBtn', () => 'Click: show or hide filters'],
        ['#sortBtn', () => 'Click: choose the order of the results'],
        ['#sizeBtn, #sizeMenu', (n, c) => join('Result size', 'Ctrl + wheel over the results', `${key(c, 'card.bigger')} / ${key(c, 'card.smaller')} bigger or smaller`, `${key(c, 'card.reset')} resets`)],
        ['#pinBtn', () => 'Click: keep this window on top, or stop'],
        ['.resolve-stat', (n, c) => (c.connected ? 'Resolve is connected: Add to timeline works' : 'Resolve is not connected: browsing works, adding needs a project open in Resolve')],
        ['#settingsBtn', () => 'Click: open Settings'],
        // Folders view
        ['[data-pin]', () => 'Click: pin to the top, or unpin'],
        ['.fr.file[data-key]', () => 'Click or Enter: open the preview · right-click for more'],
        ['.ti[data-path]', () => 'Click or Enter: open · P pins · * opens everything below · right-click for more'],
        ['#diskTree', () => 'Arrows move and open · Enter opens · P pins · * opens everything below'],
        ['.ft[data-path], .fr[data-path]', () => 'Click or Enter: open the folder · right-click for more'],
        // Results
        ['.fr-head', () => 'Click or Enter: expand or collapse · right-click for more'],
        ['[data-act]', (n, c) => ACT[n.dataset.act]?.(n, c)],
        ['.card.is-playlist', group],
        ['.card.strk', track],
        ['.card', card],
    ];

    // The hint for an element, or '' when there is nothing to say about it.
    function hint(el, ctx) {
        if (!el?.closest) return '';
        for (const [selector, text] of TABLE) {
            const node = el.closest(selector);
            if (!node) continue;
            const out = text(node, ctx);
            if (out !== undefined) return out; // an unknown data-act falls through to its card
        }
        return '';
    }

    return { hint, TABLE };
});
