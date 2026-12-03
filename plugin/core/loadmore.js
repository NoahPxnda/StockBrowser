// When the grid fetches its next page by itself. Pure, so the panel page loads it as a plain
// script (window.StockLoadMore) and the tests require() it.
//
// Online fills the viewport on search and resize. Other paged views fetch on scroll near the end.
// Searches that ask YouTube fetch page 2 by themselves at most: every page costs API quota and
// yt-dlp lookups, which is what gets YouTube's bot check. Past that, the "Load more" button (see shouldPress).
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockLoadMore = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const AHEAD_SCREENS = 3; // the next page is asked for while the end is still two screens below what's shown
    const YOUTUBE_AUTO_PAGES = 2; // pages fetched without the button (page 1 included)
    const NO_PAGING = ['collections'];

    // With fillViewport, sentinelTop is the distance from the top of the unscrolled results area.
    function shouldLoad(s) {
        if (s.loading || !s.hasMore || NO_PAGING.includes(s.site)) return false;
        if (s.youtube && s.page >= YOUTUBE_AUTO_PAGES) return false;
        if (s.fillViewport) return s.viewport > 0 && s.sentinelTop < s.viewport;
        return s.byScroll && s.sentinelTop < s.viewport * AHEAD_SCREENS;
    }

    // A whole page hidden by the filters: how many more pages to fetch by themselves.
    function filteredRetries(youtube) { return youtube ? 1 : 4; }

    // The page to come back to when the results are set aside (a playlist opens) while a page is
    // loading: that page was counted before it arrived and is abandoned, so ask for it again.
    function resumePage(s) { return s.loading && s.page > 1 ? s.page - 1 : s.page; }

    // A next page that failed outright (every site erred, nothing new arrived) was never loaded:
    // the page to count instead, so Load more asks for it again. null = keep the page.
    function retryPage(s) { return !s.reset && s.calls > 0 && s.errors >= s.calls && !s.fresh ? s.page - 1 : null; }

    // Settings → Browsing "Load more automatically" (on unless switched off): whether a Load more button
    // on screen presses itself. Not after a failed page, or one that brought nothing new: that would loop.
    // No YouTube page cap here: the setting stands in for the click.
    function shouldPress(s) { return s.setting !== false && !s.loading && s.hasMore && !s.failed && s.fresh; }

    // Folders keeps the whole listing in the panel and shows it a page at a time: files [from, to) of page 1..page.
    const DISK_PAGE = 120;
    function diskPage(total, page) {
        const to = Math.min(total, page * DISK_PAGE);
        return { from: Math.min(total, (page - 1) * DISK_PAGE), to, hasMore: to < total };
    }

    return { shouldLoad, shouldPress, filteredRetries, resumePage, retryPage, diskPage, DISK_PAGE, YOUTUBE_AUTO_PAGES };
});
