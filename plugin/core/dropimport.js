// Files dragged in from File Explorer: decide where each one goes (planDrop) and copy it (runDrop).
// The original is never moved or changed; copies never overwrite (a clash gets a _N suffix).
const fs = require('node:fs');
const path = require('node:path');

const EXT_KIND = {
    video: /\.(mp4|mov|m4v|mkv|webm|avi|mxf)$/i,
    image: /\.(jpe?g|png|tiff?|webp|bmp|exr|psd)$/i,
    audio: /\.(wav|mp3|flac|aiff?|m4a|ogg|opus)$/i,
};
// Which organisation divisions a kind of file may be filed into (GIF folders hold video clips, like folders.js TYPE_KIND).
const FITS = { video: ['video', 'gif'], image: ['image', 'texture', 'illustration'], audio: ['music', 'sfx'] };
const FOLDER_TYPE = { sfx: 'sound' };

const kindOf = name => Object.keys(EXT_KIND).find(k => EXT_KIND[k].test(name)) || null;
const norm = p => path.resolve(p).toLowerCase();
const inside = (file, root) => { const r = path.relative(norm(root), norm(file)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

// The division a file lands in: its kind, with audio resolved by the target group or the active tab.
function divisionFor(kind, targetDivision, active) {
    if (kind === 'audio') return targetDivision || (active === 'music' ? 'music' : 'sfx');
    return targetDivision && FITS[kind].includes(targetDivision) ? targetDivision : kind;
}

// A typed library folder, else the first Auto one, else null: the Library folder itself is never scanned, so nothing lands there.
function destRoot(division, settings) {
    const roots = settings.localFolders || [], types = settings.folderTypes || {};
    const wanted = FOLDER_TYPE[division] || division;
    return roots.find(r => types[r] === wanted) || roots.find(r => !types[r] || types[r] === 'auto') || null;
}

async function planDrop(paths, { settings = {}, targetDivision = null, active = null } = {}) {
    const plan = { copy: [], file: [], refused: [] };
    const roots = settings.localFolders || [];
    const seen = new Set();
    for (const src of paths) {
        if (seen.has(norm(src))) continue;
        seen.add(norm(src));
        const name = path.basename(src);
        let stat;
        try { stat = await fs.promises.lstat(src); } catch { plan.refused.push({ name, reason: 'File not found.' }); continue; }
        if (!stat.isFile()) { plan.refused.push({ name, reason: 'Only files can be dropped, not folders.' }); continue; }
        const kind = kindOf(name);
        if (!kind) { plan.refused.push({ name, reason: 'Unsupported file type.' }); continue; }
        if (name.startsWith('.')) { plan.refused.push({ name, reason: 'Hidden files are not shown in the Library.' }); continue; }
        if (targetDivision && !FITS[kind].includes(targetDivision)) { plan.refused.push({ name, reason: `Does not fit this ${targetDivision} group.` }); continue; }
        const division = divisionFor(kind, targetDivision, active);
        if (roots.some(r => inside(src, r))) { plan.file.push({ src, division }); continue; }
        const root = destRoot(division, settings);
        if (!root) { plan.refused.push({ name, reason: `No library folder takes ${division === 'sfx' ? 'sound' : division} files. Add one in Settings.` }); continue; }
        plan.copy.push({ src, dest: path.join(root, name), division });
    }
    return plan;
}

// Copies each planned file. EEXIST (a clash, even a race) bumps the _N suffix; nothing is overwritten.
async function runDrop(plan) {
    const copied = [], failed = [];
    for (const item of plan.copy) {
        const { dir, name, ext } = { dir: path.dirname(item.dest), ...path.parse(item.dest) };
        try {
            await fs.promises.mkdir(dir, { recursive: true });
            for (let n = 0; ; n++) {
                const dest = n ? path.join(dir, `${name}_${n}${ext}`) : item.dest;
                try { await fs.promises.copyFile(item.src, dest, fs.constants.COPYFILE_EXCL); copied.push({ ...item, dest }); break; }
                catch (e) { if (e.code !== 'EEXIST' || n > 999) throw e; }
            }
        } catch (e) { failed.push({ name: path.basename(item.src), reason: e.message }); }
    }
    return { copied, failed };
}

// The whole drop (main.js stock:importDropped): plan, copy, index the copies, then file them into the target group.
// The copies are kept whatever the filing does; its error comes back as notFiled.
async function importDrop({ paths, targetGroupId = null, active = null }, { settings, organization, folderSource }) {
    const targetDivision = targetGroupId ? organization.group(organization.current().state, targetGroupId).division : null;
    const plan = await planDrop(paths, { settings: { localFolders: settings.get('localFolders') || [], folderTypes: settings.get('folderTypes') || {} }, targetDivision, active });
    const { copied, failed } = await runDrop(plan);
    // A grouped search indexes the copies and registers them with the organization (no Scan again needed).
    folderSource.rescan(); await folderSource.search({ query: '', kind: 'video', page: 1, perPage: 1, groups: true }, { settings });
    const keys = [...copied.map(c => c.dest), ...plan.file.map(f => f.src)].map(file => folderSource.fileKey({ path: file, kind: kindOf(file) }));
    let notFiled = '';
    // Registering moved the revision on, so the move uses the current one.
    if (targetGroupId && keys.length) {
        try { organization.edit({ action: 'move', keys, targetId: targetGroupId, expectedRevision: organization.current().revision }); }
        catch (err) { notFiled = err.message; }
    }
    return { added: copied.length, filed: targetGroupId && !notFiled ? keys.length : 0, notFiled, keys,
        folders: [...new Set(copied.map(c => path.dirname(c.dest)))], refused: [...plan.refused, ...failed] };
}

module.exports = { planDrop, runDrop, importDrop, kindOf };
