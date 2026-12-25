const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const app = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8').replace(/\r\n/g, '\n');
const start = app.indexOf('    async function runSearch(');
const source = app.slice(start, app.indexOf('\n    }\n', start) + 7);

// Runs a new search whose one site answers after `whileLoading` ran; returns where the view ends up.
async function search({ from = 0, whileLoading = () => {} }) {
    const box = { scrollTop: from, dataset: {} };
    // Like the browser: emptying the grid leaves nothing to scroll, so the position drops to 0.
    // The tiled (masonry) layout of new cards drops it too, once, and the panel's observer runs it just after the fill.
    let laidOut = false;
    const layoutMasonry = () => { if (!laidOut) { laidOut = true; box.scrollTop = 0; } };
    const grid = { dataset: {}, classList: { remove() {} }, replaceChildren(...c) { if (!c.length) box.scrollTop = 0; }, append() { queueMicrotask(layoutMasonry); } };
    const other = {};
    let answer;
    const nothing = () => {};
    const ctx = {
        layoutMasonry, queueMicrotask, albumPrep: { clear: nothing },
        state: { site: 'pixabay', kind: 'video', query: '', filters: {}, reqId: 0, items: [], keys: new Set(), exhausted: [], mixCarry: new Map() },
        $: s => s === '#grid' ? grid : s === '#scroller' ? box : (other[s] ||= { replaceChildren() {} }),
        callsFor: () => ({ calls: [{ name: 'pixabay', run: () => new Promise(r => { answer = r; }) }], missingKeys: [] }),
        StockSiteSplit: { mixLists: lists => ({ items: lists.flat(), carry: lists.map(() => []) }) },
        StockSearchWait: { SOFT_BUDGET_MS: 3000 }, StockLoadMore: { retryPage: () => null, filteredRetries: () => 0 },
        performance, setTimeout, clearTimeout, h: () => ({}), browseVisible: items => items, cardFor: i => i,
        searchQuery: () => '', isLink: () => false, libViewKey: () => 'v', readyScope: () => null, warmPics: async () => {}, fetchBands: async () => {},
        editMode: false, bandsApplied: false, readyFill: false, readyGen: 0, bandsOn: () => false, groupSel: new Set(), inlineOpen: new Set(), inlineCache: new Map(), inlineStale: new Set(), bandLoading: new Set(),
        bandShown: { body: {} }, bandCache: new Map([['old', { node: {} }]]),
        asksYoutube: () => false, mixSeed: () => 1,
    };
    for (const name of ['closeAlbumPanel', 'leavePlaylistView', 'clearGroupSel', 'resetGalleries', 'releaseCardObservers', 'stopHover', 'fetchAllAhead', 'clearSearchNotices', 'updateResultInfo', 'paintLibView', 'startupMark', 'showNotices', 'refreshEditActions', 'showEmpty', 'queueViewportFill', 'prepareScopes', 'watchMore', 'paintStar', 'resetHidden', 'addHidden']) ctx[name] = nothing;
    const done = vm.runInNewContext(`${source}\nrunSearch(true)`, ctx);
    whileLoading(box, ctx);
    answer({ items: [{ key: 'a' }] });
    await done;
    return box.scrollTop;
}

test('first results keep a scroll made over the loading placeholders', async () => {
    assert.equal(await search({ whileLoading: box => { box.scrollTop = 120; } }), 120);
});

test('a new search still starts at the top', async () => {
    assert.equal(await search({ from: 400 }), 0);
});

test('a replacement search releases the old Load more grid and cached bands immediately', async () => {
    await search({ whileLoading: (_, ctx) => {
        assert.equal(ctx.bandShown, null);
        assert.equal(ctx.bandCache.size, 0);
    } });
});
