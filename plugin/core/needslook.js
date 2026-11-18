// "Needs a look": plain-words reasons, the small Check badge and the per-division count. Pure, so the panel page
// loads it as a plain script (window.StockNeedsLook) and the tests require() it.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockNeedsLook = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    // Medium-confidence evidence reasons from the organizer, said the way a person would.
    const REASON = {
        'folder-name': 'Grouped by its folder name',
        'single-file': 'A single file with no album details',
        'track-numbers': 'Grouped by track numbers',
        'disc-folders': 'Grouped from disc folders',
        'season-loose': 'Loose files treated as one season',
        'ai-season-number': 'Season number guessed from the names',
        'episode-markers': 'Episodes found from the file names',
        'loose-files': 'Loose files gathered together',
        'clips': 'Gathered as clips',
        'show-from-names': 'Show name taken from the file names',
        'merged-by-name': 'Folders merged because the show names match',
        'title-prefix': 'Grouped by a shared title start',
        'named': 'Franchise named from similar titles',
        'ai': 'Suggested by your AI from names and folders',
        'ai-franchise': 'Grouped into a franchise by AI, including fan works',
        'catalog': 'Matched in an online catalog',
    };
    const tip = reasons => {
        const text = [...new Set((reasons || []).map(r => REASON[r]).filter(Boolean))];
        return text.length ? `${text.join('. ')}. Check it, or choose Looks right.` : 'Grouped by a best guess. Check it, or choose Looks right.';
    };
    // Groups waiting for a look in one division (scope '' = every division).
    const count = (overview, scope) => (scope ? overview?.needsLookBy?.[scope] : overview?.needsLook) || 0;
    // The small badge on a flagged group card, or null.
    const badge = (h, group) => group?.needsLook ? h('span', { class: 'badge look', title: tip(group.lookReasons || group.evidence?.reasons), text: 'Check' }) : null;
    return { REASON, tip, count, badge };
});
