// Library tab helpers: paging, the remembered-asset cache and the cached full list. Pure, so tests require() them.
const PER_PAGE = 120;

function pageOf(list, page = 1, perPage = PER_PAGE) {
    const start = (Math.max(1, page) - 1) * perPage;
    return { items: list.slice(start, start + perPage), hasMore: start + perPage < list.length };
}

// Re-shown keys move to the end; eviction (oldest first, down to max(5000, page size)) never touches the current page.
function remember(assets, items, limit = 5000) {
    for (const a of items) { assets.delete(a.key); assets.set(a.key, a); }
    let over = assets.size - Math.max(limit, items.length);
    if (over <= 0) return;
    for (const k of assets.keys()) { if (over-- <= 0) break; assets.delete(k); }
}

// One full filtered list, kept briefly so page 2+ does not recompute it.
class ListCache {
    constructor(ttl = 30000) { this.ttl = ttl; this.key = null; this.at = 0; this.value = null; }
    get(key, make, now = Date.now()) {
        if (this.key === key && now - this.at < this.ttl) return this.value;
        this.value = null; // an expired list is not kept while the next one is made
        this.value = make(); this.key = key; this.at = now;
        return this.value;
    }
    // later: a page after the first reuses the same list however old, so pages never shift under the reader.
    async getAsync(key, make, now = Date.now(), later = false) {
        if (this.key === key && this.value && (later || now - this.at < this.ttl)) return this.value;
        const value = await make();
        this.value = value; this.key = key; this.at = Date.now();
        return value;
    }
}

const indexEntries = items => Object.entries(items || {}).map(([key, e]) => ({ key, ...e }));

module.exports = { PER_PAGE, pageOf, remember, ListCache, indexEntries };
