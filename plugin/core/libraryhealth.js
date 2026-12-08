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
        if (root) { if (!offline.has(root)) offline.set(root, []); offline.get(root).push(key); }
        else missing.push({ key, title: (e.asset && e.asset.title) || key, file });
    }
    const poolBroken = poolPaths.filter(p => !fs.existsSync(p)).map(p => ({ path: p, name: path.basename(p) }));
    return { missing, offline: [...offline].map(([root, keys]) => ({ root, keys })), poolBroken };
}

// First file per wanted { name, size } under `root`, in one walk (depth-limited so a huge drive can't hang it).
// Returns Map of `${lowercase name}|${size}` -> path; a directory's files come before its sub-directories.
function findMovedMany(root, wanted, depth = 6) {
    const want = new Map();
    for (const w of wanted) want.set(`${w.name.toLowerCase()}|${w.size}`, true);
    const names = new Set(wanted.map(w => w.name.toLowerCase()));
    const found = new Map();
    const walk = (dir, left) => {
        if (found.size === want.size) return;
        let entries;
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const e of entries) {
            if (!e.isFile() || !names.has(e.name.toLowerCase())) continue;
            const p = path.join(dir, e.name);
            try {
                const id = `${e.name.toLowerCase()}|${fs.statSync(p).size}`;
                if (want.has(id) && !found.has(id)) found.set(id, p);
            } catch { /* unreadable */ }
        }
        if (left <= 0) return;
        for (const e of entries) if (e.isDirectory()) walk(path.join(dir, e.name), left - 1);
    };
    walk(root, depth);
    return found;
}
const findMoved = (root, name, size, depth = 6) => findMovedMany(root, [{ name, size }], depth).get(`${name.toLowerCase()}|${size}`) || null;

module.exports = { scanHealth, findMoved, findMovedMany };
