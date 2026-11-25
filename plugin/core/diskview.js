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

// roots: [{ path, name }] (the library first). Rows of the tree: every root, plus the subfolders of
// each root and of each folder above `open` (`open` itself stays closed: its folders are the tiles). { path, name, depth, count, on }.
function treeRows(dirs, roots, open) {
    const rows = [], o = open ? norm(open) : '';
    const add = (p, name, depth) => {
        rows.push({ path: p, name, depth, count: countUnder(dirs, p), on: norm(p) === o });
        if (!depth || (o && o !== norm(p) && within(o, norm(p)))) for (const s of subfolders(dirs, p)) add(s, path.basename(s), depth + 1);
    };
    for (const r of roots) add(r.path, r.name, 0);
    return rows;
}

// Breadcrumb parts from the root that holds `dir` down to it: [{ path, name }]. The root shows its own path.
function crumb(roots, dir) {
    const root = roots.filter(r => within(norm(dir), norm(r.path))).sort((a, b) => b.path.length - a.path.length)[0];
    if (!root) return [];
    // A root named by its own path (D:\Projects) reads as D: › Projects; each part opens the root.
    const parts = (root.name === root.path ? root.path.split(/[\\/]+/).filter(Boolean) : [root.name]).map(name => ({ path: root.path, name }));
    let cur = root.path;
    for (const seg of path.relative(root.path, dir).split(/[\\/]/).filter(Boolean)) { cur = path.join(cur, seg); parts.push({ path: cur, name: seg }); }
    return parts;
}

// Where "up" goes: the parent folder, or null at a root.
function parentOf(roots, dir) {
    if (roots.some(r => norm(r.path) === norm(dir))) return null;
    const up = path.dirname(dir);
    return roots.some(r => within(norm(up), norm(r.path))) ? up : null;
}

// One folder (total = every file below it, what the tree counts): its subfolder tiles, its files (by name, A-Z, optionally of one kind) and what the tree and crumb need.
// With a query (chunk 225) the files are every match below the folder, at any depth, and no folder tiles; `searched` is true.
function view(dirs, roots, dir, { kind = '', query = '' } = {}) {
    const open = dir && roots.some(r => within(norm(dir), norm(r.path))) ? dir : (roots[0] && roots[0].path) || '';
    const words = String(query).toLowerCase().split(/\s+/).filter(Boolean), base = norm(open);
    let files;
    if (words.length) {
        files = [];
        for (const [d, c] of dirs) if (within(norm(d), base)) files.push(...c.files);
        files = files.filter(f => words.every(w => `${f.name} ${path.dirname(f.path)}`.toLowerCase().includes(w)));
    } else {
        const cache = [...dirs].find(([d]) => norm(d) === base);
        files = (cache && cache[1].files) || [];
    }
    files = files.filter(f => !kind || f.kind === kind)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    const subs = words.length ? [] : subfolders(dirs, open).map(s => ({ path: s, name: path.basename(s), files: countUnder(dirs, s), folders: subfolders(dirs, s).length }));
    return { path: open, up: open ? parentOf(roots, open) : null, crumb: crumb(roots, open), tree: treeRows(dirs, roots, open), subs, files, total: countUnder(dirs, open), searched: words.length > 0 };
}

module.exports = { view, treeRows, subfolders, countUnder, crumb, parentOf };
