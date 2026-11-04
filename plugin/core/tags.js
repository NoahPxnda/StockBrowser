// Tags on library items and folder files, kept in <libraryDir>/tags.json:
//
//   items: { <asset key>: { ai: [...], own: [...], removed: [...], by, sig, at, failed? } }
//
// ai: what the AI picked last time; own: tags added by hand; removed: AI tags taken off by hand
// (lower case), so they stay off when the file is tagged again. What shows is own + (ai - removed).
// sig: the file's size and date when it was tagged: a changed file is tagged again, nothing else is.
const fs = require('fs');
const path = require('path');
const { tidy } = require('./aivocab');

const FILE = 'tags.json';

class Tags {
    constructor(settings) {
        this.settings = settings;
        this.cache = { file: '', mtime: -1, data: null };
    }

    get file() { return path.join(this.settings.get('libraryDir'), FILE); }

    // Looked at on disk at most once a second (a search asks for every file's tags).
    read() {
        const file = this.file;
        if (this.cache.file === file && this.cache.data && Date.now() - (this.cache.checked || 0) < 1000) return this.cache.data;
        this.cache.checked = Date.now();
        let mtime = -1;
        try { mtime = fs.statSync(file).mtimeMs; } catch { /* none yet */ }
        if (this.cache.file === file && this.cache.mtime === mtime && this.cache.data) return this.cache.data;
        let data;
        try { data = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { data = null; }
        if (!data || !data.items) data = { version: 1, items: {} };
        this.cache = { file, mtime, data, checked: Date.now() };
        return data;
    }

    // Read-modify-write, like the library index (a second running copy may write too).
    mutate(fn) {
        const file = this.file;
        fs.mkdirSync(path.dirname(file), { recursive: true });
        this.cache = { file: '', mtime: -2, data: null }; // read fresh
        const data = this.read();
        const out = fn(data);
        fs.writeFileSync(`${file}.tmp`, JSON.stringify(data));
        fs.renameSync(`${file}.tmp`, file);
        this.cache = { file, mtime: fs.statSync(file).mtimeMs, data, checked: Date.now() };
        return out;
    }

    entry(key) { return this.read().items[key] || null; }

    // [{ name, ai }] that show for this key.
    shown(key) { return shownOf(this.entry(key)); }

    // Tagged (or failed) with this file signature: nothing to do.
    done(key, sig) {
        const e = this.entry(key);
        return !!e && !!e.by && (!sig || !e.sig || e.sig === sig);
    }

    setAi(key, names, { by, sig = '', failed = '' } = {}) {
        return this.mutate(d => {
            const e = d.items[key] || (d.items[key] = { ai: [], own: [], removed: [] });
            if (!failed) e.ai = uniq(names.map(tidy).filter(Boolean));
            e.by = by;
            e.sig = sig;
            e.at = new Date().toISOString();
            if (failed) e.failed = failed; else delete e.failed;
            return shownOf(e);
        });
    }

    // Adds a tag by hand (also brings back an AI tag that was removed).
    add(key, name) {
        const t = tidy(name);
        if (!t) return this.shown(key);
        return this.mutate(d => {
            const e = d.items[key] || (d.items[key] = { ai: [], own: [], removed: [] });
            e.removed = (e.removed || []).filter(r => r !== t.toLowerCase());
            if (!has(e.ai, t) && !has(e.own, t)) e.own = [...(e.own || []), t];
            return shownOf(e);
        });
    }

    // Takes a tag off: an own tag is dropped, an AI tag is remembered as removed.
    remove(key, name) {
        const low = String(name).toLowerCase();
        return this.mutate(d => {
            const e = d.items[key];
            if (!e) return [];
            e.own = (e.own || []).filter(t => t.toLowerCase() !== low);
            if (has(e.ai, name) && !(e.removed || []).includes(low)) e.removed = [...(e.removed || []), low];
            return shownOf(e);
        });
    }

    // Tag these again on the next run (hand edits stay). keys: null = everything.
    // clear: also delete the AI's old tags (and the ones taken off by hand); your own tags stay.
    forget(keys = null, { clear = false } = {}) {
        return this.mutate(d => {
            for (const [k, e] of Object.entries(d.items)) {
                if (keys && !keys.includes(k)) continue;
                delete e.by; delete e.sig; delete e.failed;
                if (clear) { e.ai = []; e.removed = []; }
            }
        });
    }

    // { key: [{ name, ai }] } for the keys that have tags.
    forKeys(keys) {
        const items = this.read().items;
        const out = {};
        for (const k of keys) {
            const s = shownOf(items[k]);
            if (s.length) out[k] = s;
        }
        return out;
    }

    // [{ name, count, ai }] over everything, most used first: the Tag filter's list.
    counts() {
        const map = new Map();
        for (const e of Object.values(this.read().items)) {
            for (const t of shownOf(e)) {
                const k = t.name.toLowerCase();
                const c = map.get(k) || { name: t.name, count: 0, ai: true };
                c.count++;
                c.ai = c.ai && t.ai;
                map.set(k, c);
            }
        }
        return [...map.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    }

    // Does this key show this tag (case ignored)?
    hasTag(key, name) {
        const low = String(name).toLowerCase();
        return this.shown(key).some(t => t.name.toLowerCase() === low);
    }
}

function has(list, name) {
    const low = String(name).toLowerCase();
    return (list || []).some(t => t.toLowerCase() === low);
}

function uniq(list) {
    const seen = new Set();
    return list.filter(t => !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
}

function shownOf(e) {
    if (!e) return [];
    const removed = new Set(e.removed || []);
    const own = (e.own || []).map(name => ({ name, ai: false }));
    const ai = (e.ai || []).filter(t => !removed.has(t.toLowerCase()) && !has(e.own, t)).map(name => ({ name, ai: true }));
    return [...own, ...ai];
}

module.exports = { Tags, shownOf };
