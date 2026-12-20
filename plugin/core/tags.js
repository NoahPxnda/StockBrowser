// Tags on library items and folder files, kept in the library's data folder (appdirs.js) as tags.json:
//
//   items: { <asset key>: { ai: [...], own: [...], removed: [...], by, sig, at, failed? } }
//
// ai: what the AI picked last time; own: tags added by hand; removed: AI tags taken off by hand
// (lower case), so they stay off when the file is tagged again. What shows is own + (ai - removed).
// sig: the file's size and date when it was tagged: a changed file is tagged again, nothing else is.
const fs = require('fs');
const path = require('path');
const { tidy, tagKey } = require('./tagnames');
const { readJson, replaceFileSync } = require('./jsonfile');

const FILE = 'tags.json';

class Tags {
    constructor(settings) {
        this.settings = settings;
        this.cache = { file: '', mtime: -1, data: null };
    }

    // The name is derived (a hash) from the settings file and library root: kept for as long as both
    // are unchanged. shortcut: a relative root depends on the working folder, so it is never kept.
    get file() {
        const root = this.settings.get('libraryDir'), from = this.settings.file;
        const kept = this.named;
        if (kept && kept.from === from && kept.root === root) return kept.file;
        const file = path.join(require('./appdirs').libraryDataDir(this.settings), FILE);
        this.named = typeof root === 'string' && path.isAbsolute(root) ? { from, root, file } : null;
        return file;
    }

    // Looked at on disk at most once a second (a search asks for every file's tags).
    read() {
        const file = this.file;
        if (this.cache.file === file && this.cache.data && Date.now() - (this.cache.checked || 0) < 1000) return this.cache.data;
        this.cache.checked = Date.now();
        let mtime = -1;
        try { mtime = fs.statSync(file).mtimeMs; } catch { /* none yet */ }
        if (this.cache.file === file && this.cache.mtime === mtime && this.cache.data) return this.cache.data;
        let data = readJson(file, null);
        if (!data || !data.items) data = { version: 1, items: {} };
        this.cache = { file, mtime, data, checked: Date.now() };
        return data;
    }

    // Read-modify-write, like the library index (a second running copy may write too).
    mutate(fn) {
        return this.withLock(() => this.mutateLocked(fn));
    }

    withLock(fn) {
        if (this.locked) return fn();
        return require('./reviewlock').withLock(`${this.file}.lock`, () => {
            this.locked = true;
            try { return fn(); } finally { this.locked = false; }
        });
    }

    fresh() {
        this.cache = { file: '', mtime: -2, data: null };
        return this.read();
    }

    write(data) {
        const file = this.file;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        const temporary = `${file}.${require('crypto').randomUUID()}.tmp`;
        let handle;
        try {
            handle = fs.openSync(temporary, 'wx');
            fs.writeFileSync(handle, JSON.stringify(data));
            fs.fsyncSync(handle);
            fs.closeSync(handle); handle = null;
            replaceFileSync(temporary, file);
        } finally {
            if (handle != null) fs.closeSync(handle);
            fs.rmSync(temporary, { force: true });
            this.cache = { file: '', mtime: -2, data: null };
        }
    }

    mutateLocked(fn) {
        const file = this.file;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        this.cache = { file: '', mtime: -2, data: null }; // read fresh
        const data = this.read();
        this.cache.data = null;
        const out = fn(data);
        this.write(data);
        this.cache = { file, mtime: fs.statSync(file).mtimeMs, data, checked: Date.now() };
        return out;
    }

    batch(data, keys, { add = [], remove = [] }) {
        if (![add, remove].every(xs => Array.isArray(xs) && xs.length <= 40 && xs.every(t => typeof t === 'string' && !!tidy(t) && t.length <= 80))) throw new Error('Invalid tag batch.');
        for (const key of keys) {
            const e = data.items[key] ||= { ai: [], own: [], removed: [] };
            for (const name of remove) {
                const low = tagKey(name);
                e.own = (e.own || []).filter(t => tagKey(t) !== low);
                if ((has(e.ai, name) || has(e.site, name)) && !(e.removed || []).includes(low)) e.removed = [...(e.removed || []), low];
            }
            for (const name of add.map(tidy)) {
                e.removed = (e.removed || []).filter(r => tagKey(r) !== tagKey(name));
                if (!has(e.own, name)) e.own = [...(e.own || []), name];
            }
        }
    }

    entry(key) { return this.read().items[key] || null; }

    // [{ name, ai }] that show for this key.
    shown(key) { return shownOf(this.entry(key)).filter(tag => !this.include || this.include(key, tag)); }

    // Keep rare suggestions stored: a later arrival can make the tag useful without retagging.
    eligible(key, tag, assets, minimum = 2) {
        if (!tag.ai) return true;
        const data = this.read();
        if (this.usage?.data !== data || this.usage.assets !== assets) {
            const counts = new Map();
            for (const [id, asset] of assets) {
                const pool = asset.division || asset.kind;
                for (const t of shownOf(data.items[id])) {
                    const k = `${pool}:${tagKey(t.name)}`;
                    counts.set(k, (counts.get(k) || 0) + 1);
                }
            }
            this.usage = { data, assets, counts };
        }
        const asset = assets.get(key);
        const min = [2, 3, 5, 10].includes(Number(minimum)) ? Number(minimum) : 2;
        return !!asset && (this.usage.counts.get(`${asset.division || asset.kind}:${tagKey(tag.name)}`) || 0) >= min;
    }

    // Tags from the site's own tags (already vocabulary names). Only the `site` list changes.
    setSite(key, names) { return this.setSiteMany({ [key]: names }); }

    setSiteMany(map) {
        return this.mutate(d => {
            for (const [key, names] of Object.entries(map)) {
                const e = d.items[key] || (d.items[key] = { ai: [], own: [], removed: [] });
                e.site = uniq(names.map(tidy).filter(Boolean));
            }
        });
    }

    // Adds a tag by hand (also brings back an AI tag that was removed).
    // Adds tags by hand to many items in one write.
    addMany(keys, names) {
        const tidyNames = names.map(tidy).filter(Boolean);
        if (!keys.length || !tidyNames.length) return;
        this.mutate(d => {
            for (const key of keys) {
                const e = d.items[key] || (d.items[key] = { ai: [], own: [], removed: [] });
                for (const t of tidyNames) {
                    e.removed = (e.removed || []).filter(r => tagKey(r) !== tagKey(t));
                    if (!has(e.own, t)) e.own = [...(e.own || []), t];
                }
            }
        });
    }
    add(key, name) { this.addMany([key], [name]); return this.shown(key); }

    // Folds the `from` keys' tags into `keepKey` (duplicate cleanup) and deletes theirs.
    merge(keepKey, fromKeys) {
        return this.mutate(d => {
            const kept = d.items[keepKey];
            const merged = unionTags([kept, ...fromKeys.map(k => d.items[k])]);
            d.items[keepKey] = { ...(kept || {}), ...merged };
            for (const k of fromKeys) delete d.items[k];
        });
    }

    // Takes a tag off: an own tag is dropped, an AI tag is remembered as removed.
    remove(key, name) {
        const low = tagKey(name);
        this.mutate(d => {
            const e = d.items[key];
            if (!e) return [];
            e.own = (e.own || []).filter(t => tagKey(t) !== low);
            if ((has(e.ai, name) || has(e.site, name)) && !(e.removed || []).some(r => tagKey(r) === low)) e.removed = [...(e.removed || []), low];
        });
        return this.shown(key);
    }

    // [{ name, count, ai }] over everything, most used first: the Tag filter's list.
    counts(include = this.include || (() => true)) {
        const map = new Map();
        for (const [key, e] of Object.entries(this.read().items)) {
            for (const t of shownOf(e)) {
                if (!include(key, t)) continue;
                const k = tagKey(t.name);
                const c = map.get(k) || { name: t.name, count: 0, ai: true };
                c.count++;
                c.ai = c.ai && t.ai;
                map.set(k, c);
            }
        }
        return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    }
}

function has(list, name) {
    const low = tagKey(name);
    return (list || []).some(t => tagKey(t) === low);
}

function uniq(list) {
    const seen = new Set();
    return list.filter(t => !seen.has(tagKey(t)) && seen.add(tagKey(t)));
}

function shownOf(e) {
    if (!e) return [];
    const removed = new Set((e.removed || []).map(tagKey));
    const own = (e.own || []).map(name => ({ name, ai: false }));
    const ai = uniq([...(e.ai || []), ...(e.site || [])]).filter(t => !removed.has(tagKey(t)) && !has(e.own, t)).map(name => ({ name, ai: true }));
    return [...own, ...ai];
}

// One tags entry from several (kept first): lists are unions, case-insensitive, first spelling wins.
function unionTags(entries) {
    const out = { ai: [], site: [], own: [], removed: [] };
    for (const field of Object.keys(out)) {
        const seen = new Set();
        for (const e of entries) for (const t of (e && e[field]) || []) if (!seen.has(tagKey(t))) { seen.add(tagKey(t)); out[field].push(t); }
    }
    return out;
}

module.exports = { Tags, shownOf, unionTags };
