// Library health: read-only scan for missing files, offline roots and broken Media Pool links.
const fs = require('fs');
const path = require('path');

const under = (file, root) => {
    const rel = path.relative(root, file);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// items: library index items. roots: folder-source roots (and the library folder). exists(ref) = file present.
// A missing file whose absolute path lies under a root that itself is gone is "offline", not "missing".
function scanHealth({ items, roots = [], exists, poolPaths = [] }) {
    const missing = [];
    const offline = new Map();
    for (const [key, e] of Object.entries(items || {})) {
        const refs = Object.values(e.files || {}).map(f => f.file).filter(Boolean);
        if (!refs.length || refs.some(exists)) continue;
        const file = refs[0];
        const root = path.isAbsolute(file) ? roots.find(r => under(file, r) && !fs.existsSync(r)) : null;
        if (root) offline.set(root, [...(offline.get(root) || []), key]);
        else missing.push({ key, title: (e.asset && e.asset.title) || key, file });
    }
    const poolBroken = poolPaths.filter(p => !fs.existsSync(p)).map(p => ({ path: p, name: path.basename(p) }));
    return { missing, offline: [...offline].map(([root, keys]) => ({ root, keys })), poolBroken };
}

// First file under `root` with this name and byte size (depth-limited so a huge drive can't hang it).
function findMoved(root, name, size, depth = 6) {
    let entries;
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return null; }
    for (const e of entries) {
        const p = path.join(root, e.name);
        if (e.isFile() && e.name.toLowerCase() === name.toLowerCase()) {
            try { if (fs.statSync(p).size === size) return p; } catch { /* unreadable */ }
        }
    }
    if (depth <= 0) return null;
    for (const e of entries) {
        if (!e.isDirectory()) continue;
        const hit = findMoved(path.join(root, e.name), name, size, depth - 1);
        if (hit) return hit;
    }
    return null;
}

module.exports = { scanHealth, findMoved };
