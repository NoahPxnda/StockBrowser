// Files dragged in from File Explorer: decide where each one goes (planDrop) and copy it (runDrop).
// The original is never moved or changed; copies never overwrite (a clash gets a _N suffix).
const fs = require('node:fs');
const path = require('node:path');

const EXT_KIND = {
    video: /\.(mp4|mov|m4v|mkv|webm|avi|mxf)$/i,
    image: /\.(jpe?g|png|tiff?|webp|bmp|exr|psd)$/i,
    audio: /\.(wav|mp3|flac|aiff?|m4a|ogg|opus)$/i,
};
// Which organisation divisions a kind of file may be filed into.
const FITS = { video: ['video'], image: ['image', 'texture', 'illustration', 'gif'], audio: ['music', 'sfx'] };
const FOLDER_TYPE = { video: 'video', image: 'image', music: 'music', sfx: 'sound' };
const LABEL = { video: 'Video', image: 'Image', music: 'Music', sfx: 'Sound' };

const kindOf = name => Object.keys(EXT_KIND).find(k => EXT_KIND[k].test(name)) || null;
const norm = p => path.resolve(p).toLowerCase();
const inside = (file, root) => { const r = path.relative(norm(root), norm(file)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

// The division a file lands in: its kind, with audio resolved by the target group or the active tab.
function divisionFor(kind, targetDivision, active) {
    if (kind === 'audio') return targetDivision || (active === 'music' ? 'music' : 'sfx');
    return targetDivision && FITS[kind].includes(targetDivision) ? targetDivision : kind;
}

function destRoot(division, settings, downloadDir) {
    const roots = settings.localFolders || [], types = settings.folderTypes || {};
    const wanted = FOLDER_TYPE[division] || division;
    const typed = roots.find(r => types[r] === wanted);
    if (typed) return typed;
    const auto = roots.find(r => !types[r]);
    return auto || path.join(downloadDir, 'Imported', LABEL[division] || 'Other');
}

async function planDrop(paths, { settings = {}, targetDivision = null, active = null, downloadDir = '' } = {}) {
    const plan = { copy: [], file: [], refused: [] };
    const roots = settings.localFolders || [];
    for (const src of paths) {
        const name = path.basename(src);
        let stat;
        try { stat = await fs.promises.lstat(src); } catch { plan.refused.push({ name, reason: 'File not found.' }); continue; }
        if (!stat.isFile()) { plan.refused.push({ name, reason: 'Only files can be dropped, not folders.' }); continue; }
        const kind = kindOf(name);
        if (!kind) { plan.refused.push({ name, reason: 'Unsupported file type.' }); continue; }
        if (targetDivision && !FITS[kind].includes(targetDivision)) { plan.refused.push({ name, reason: `Does not fit this ${targetDivision} group.` }); continue; }
        const division = divisionFor(kind, targetDivision, active);
        if (roots.some(r => inside(src, r))) { plan.file.push({ src, division }); continue; }
        plan.copy.push({ src, dest: path.join(destRoot(division, settings, downloadDir), name), division });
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

module.exports = { planDrop, runDrop, kindOf };
