// The Folders scope (chunk 218): your disk as it is, read-only. Pure functions over the folder index's
// directory facts (Map: dir -> { files: [{ path, name, kind, mtime? }] }); the scan itself is folders.js.
const path = require('node:path');

const norm = p => path.resolve(p).toLowerCase();
const within = (dir, root) => { const r = path.relative(root, dir); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); };

// Files below a folder, all depths (what the tree shows next to it).
function countUnder(dirs, dir) {
    const base = norm(dir);
    let n = 0;
    for (const [d, c] of dirs) if (within(norm(d), base)) n += c.files.length;
    return n;
}

// Direct subfolders of a folder, A-Z (empty ones included: they are on the disk).
function subfolders(dirs, dir) {
    const base = norm(dir), out = [];
    for (const d of dirs.keys()) if (norm(path.dirname(d)) === base && norm(d) !== base) out.push(d);
    return out.sort((a, b) => path.basename(a).localeCompare(path.basename(b), undefined, { numeric: true, sensitivity: 'base' }));
}

// roots: [{ path, name }] (the library first). A root that lies inside another root (or repeats one) is not a root of its own:
// it is listed once, under its parent. Returns { roots: the top-level ones, added: Set of the normalised paths merged away }.
function mergeRoots(roots) {
    const top = [], added = new Set();
    roots.forEach((r, i) => {
        const n = norm(r.path);
        const inside = roots.some((o, j) => j !== i && within(n, norm(o.path)) && (norm(o.path) !== n || j < i));
        if (!inside) top.push(r);
        else if (roots.some(o => norm(o.path) !== n && within(n, norm(o.path)))) added.add(n); // a repeat of the same path is just dropped
    });
    return { roots: top, added };
}

// Every folder under the roots once, in tree order: { path, name, depth, count, on, parent, kids, empty, added }. Which
// branches are open is the panel's business; counts are every file below (one pass, not one scan per row).
function treeRows(dirs, roots, open, added = new Set()) {
    const o = open ? norm(open) : '', rootSet = new Set(roots.map(r => norm(r.path)));
    const count = new Map(), kids = new Map();
    for (const [d, c] of dirs) {
        const n = c.files.length;
        for (let p = d; ; p = path.dirname(p)) {
            const k = norm(p);
            count.set(k, (count.get(k) || 0) + n);
            if (rootSet.has(k) || path.dirname(p) === p) break;
        }
        const up = norm(path.dirname(d));
        if (up !== norm(d)) (kids.get(up) || kids.set(up, []).get(up)).push(d);
    }
    const byName = (a, b) => path.basename(a).localeCompare(path.basename(b), undefined, { numeric: true, sensitivity: 'base' });
    const rows = [];
    const label = r => (r.name === r.path && path.basename(r.path)) || r.name; // a root named by its path shows its folder name
    const add =(p, name, depth, parent) => {
        const k = norm(p), sub = (kids.get(k) || []).sort(byName), n = count.get(k) || 0;
        rows.push({ path: p, name, depth, count: n, on: k === o, parent, kids: sub.length, empty: n === 0, added: added.has(k) });
        for (const s of sub) add(s, path.basename(s), depth + 1, p);
    };
    // Two or more roots in the same parent folder (Music\JoJo, Music\Sounds) sit under one group named after that
    // parent, so only what was added shows, not the rest of the parent. A group is not a real folder: it has `group`.
    const shared = new Map();
    for (const r of roots) { const k = norm(path.dirname(r.path)); (shared.get(k) || shared.set(k, []).get(k)).push(r); }
    const done = new Set();
    for (const r of roots) {
        const up = path.dirname(r.path), mates = shared.get(norm(up));
        if (mates.length < 2 || path.dirname(up) === up) { add(r.path, label(r), 0, null); continue; }
        if (done.has(norm(up))) continue;
        done.add(norm(up));
        const at = rows.length;
        rows.push({ path: up, name: path.basename(up), depth: 0, count: 0, on: false, parent: null, kids: mates.length, empty: false, added: false, group: true });
        for (const m of [...mates].sort((a, b) => byName(a.path, b.path))) add(m.path, path.basename(m.path), 1, up);
        rows[at].count = rows.slice(at + 1).filter(x => x.depth === 1).reduce((n, x) => n + x.count, 0);
        rows[at].empty = rows[at].count === 0;
    }
    return rows;
}

// Breadcrumb parts from the root that holds `dir` down to it: [{ path, name }]. The root shows its own path.
function crumb(roots, dir) {
    const root = roots.filter(r => within(norm(dir), norm(r.path))).sort((a, b) => b.path.length - a.path.length)[0];
    if (!root) return [];
    // A root named by its own path (D:\Projects) reads as D: › Projects; every part opens that folder (the ones above the root too).
    const parts = [];
    if (root.name === root.path) parts.push(...outsideCrumb(root.path));
    else parts.push({ path: root.path, name: root.name });
    let cur = root.path;
    for (const seg of path.relative(root.path, dir).split(/[\\/]/).filter(Boolean)) { cur = path.join(cur, seg); parts.push({ path: cur, name: seg }); }
    return parts;
}

// Where "up" goes: the parent folder (above a root too, so you can walk out of your library), or null at a drive root.
function parentOf(roots, dir) {
    const up = path.dirname(dir);
    return up === dir ? null : up;
}

// A folder that is not under any root (you walked out of one): its crumb from the drive down, every part opens it.
function outsideCrumb(dir) {
    const parts = [];
    for (let p = dir; ; p = path.dirname(p)) { parts.unshift({ path: p, name: path.basename(p) || p.replace(/[\\/]+$/, '') || p }); if (path.dirname(p) === p) break; }
    return parts;
}

// One folder (total = every file below it, what the tree counts): its subfolder tiles, its files (by name, A-Z, optionally of one kind) and what the tree and crumb need.
// With a query (chunk 225) the files are every match below the folder, at any depth, and no folder tiles; `searched` is true.
const SEARCH_CAP = 500; // matches returned for a query; `matches` is the full count
const byFileName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });

// One pass over the directory facts: normalised path -> entry, direct subfolders, and files below (every depth).
function indexDirs(dirs) {
    const entry = new Map(), kids = new Map(), below = new Map();
    for (const [d, c] of dirs) {
        const k = norm(d), up = norm(path.dirname(d));
        entry.set(k, c);
        if (up !== k) (kids.get(up) || kids.set(up, []).get(up)).push(d);
        for (let p = k; ; p = path.dirname(p)) {
            below.set(p, (below.get(p) || 0) + c.files.length);
            if (path.dirname(p) === p) break;
        }
    }
    return { entry, kids, below };
}

function view(dirs, allRoots, dir, { kind = '', query = '' } = {}) {
    const { roots, added } = mergeRoots(allRoots);
    const ix = indexDirs(dirs);
    // A folder above the roots opens only when the caller read it into `dirs` (diskView does); anything else opens the first root.
    const open = dir && (roots.some(r => within(norm(dir), norm(r.path))) || ix.entry.has(norm(dir))) ? dir : (roots[0] && roots[0].path) || '';
    const words = String(query).toLowerCase().split(/\s+/).filter(Boolean), base = norm(open);
    let files;
    if (words.length) {
        files = [];
        for (const [d, c] of dirs) if (within(norm(d), base)) files.push(...c.files);
        // Folder names count from the open folder down: the ones above it would match every file.
        files = files.filter(f => words.every(w => `${f.name} ${path.relative(open, path.dirname(f.path))}`.toLowerCase().includes(w)));
    } else files = ix.entry.get(base)?.files || [];
    files = files.filter(f => !kind || f.kind === kind).sort(byFileName);
    const matches = files.length;
    if (words.length) files = files.slice(0, SEARCH_CAP);
    const subOf = d => (ix.kids.get(norm(d)) || []).sort((a, b) => path.basename(a).localeCompare(path.basename(b), undefined, { numeric: true, sensitivity: 'base' }));
    // files: null for a subfolder seen but not scanned (outside the roots): its count is unknown, not 0.
    const subs = words.length ? [] : subOf(open).map(s => ({ path: s, name: path.basename(s), files: ix.entry.get(norm(s))?.unknown ? null : ix.below.get(norm(s)) || 0, folders: (ix.kids.get(norm(s)) || []).length }));
    const parts = crumb(roots, open);
    return { path: open, up: open ? parentOf(roots, open) : null, crumb: parts.length || !open ? parts : outsideCrumb(open), tree: treeRows(dirs, roots, open, added), subs, files, total: ix.below.get(base) || 0, searched: words.length > 0, matches };
}

module.exports = { within, outsideCrumb, view, treeRows, mergeRoots, subfolders, countUnder, crumb, parentOf };
