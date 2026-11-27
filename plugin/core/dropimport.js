// Files and folders dragged in from File Explorer: decide what each one is (planDrop), then link it
// where it is and file it (importDrop). Nothing is copied, moved or changed on disk.
const fs = require('node:fs');
const path = require('node:path');
const { entfilter, makeExcluder } = require('./sources/folders');

const EXT_KIND = {
    video: /\.(mp4|mov|m4v|mkv|webm|avi|mxf)$/i,
    image: /\.(jpe?g|png|tiff?|webp|bmp|exr|psd)$/i,
    audio: /\.(wav|mp3|flac|aiff?|m4a|ogg|opus)$/i,
};
// Which organisation divisions a kind of file may be filed into (GIF folders hold video clips, like folders.js TYPE_KIND).
const FITS = { video: ['video', 'gif'], image: ['image', 'texture', 'illustration'], audio: ['music', 'sfx'] };
const FOLDER_TYPE = { sfx: 'sound' };
// Cover pictures do not decide a folder's type: an album stays Music.
const COVER = /^(cover|folder|front|albumart|poster)\.(jpe?g|png|webp)$/i;

const kindOf = name => Object.keys(EXT_KIND).find(k => EXT_KIND[k].test(name)) || null;
const norm = p => path.resolve(p).toLowerCase();
const inside = (file, root) => { const r = path.relative(norm(root), norm(file)); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };

// The division a file lands in: its kind, with audio resolved by the target group or the active tab.
function divisionFor(kind, targetDivision, active) {
    if (kind === 'audio') return targetDivision || (active === 'music' ? 'music' : 'sfx');
    return targetDivision && FITS[kind].includes(targetDivision) ? targetDivision : kind;
}

// listed: the files the Library already shows ({ path }); libraryEntries: downloads ({ key, localFile }).
// link entries: { path, type, files: new files under it, skip: duplicates under it }.
async function planDrop(paths, { settings = {}, listed = [], libraryEntries = [], targetDivision = null, active = null } = {}) {
    const plan = { link: [], file: [], duplicate: [], already: [], refused: [] };
    const library = settings.libraryDir || '';
    const excluded = makeExcluder(settings.scanExclude);
    const known = new Set(listed.map(f => norm(f.path)));
    const byName = new Map();
    for (const f of listed) {
        const name = path.basename(f.path).toLowerCase();
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push(f.path);
    }
    const downloads = new Map(libraryEntries.filter(e => e.localFile).map(e => [norm(e.localFile), e.key]));
    const refuse = (file, reason) => plan.refused.push({ name: path.basename(file) || file, reason });
    const sizeOf = async file => { try { return (await fs.promises.stat(file)).size; } catch { return null; } };

    // The folder index's own rules, so nothing is planned that it will not list.
    const walk = async (dir, depth, found) => {
        if (depth > 0 && (excluded(dir, path.basename(dir)) || (library && norm(dir) === norm(library)))) return;
        let entries;
        try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { if (!depth) refuse(dir, 'Folder cannot be read.'); return; }
        for (const e of entfilter(entries)) {
            const full = path.join(dir, e.name);
            if (e.isFile()) found.push(full);
            else if (e.isDirectory() && e.name.toLowerCase() !== 'youtube') await walk(full, depth + 1, found);
        }
    };

    const seen = new Set();
    for (const dropped of paths) {
        const top = path.resolve(dropped);
        if (path.parse(top).root === top) { refuse(top, 'Drop a folder, not a whole drive.'); continue; }
        let stat;
        try { stat = await fs.promises.stat(top); } catch { refuse(top, 'File not found.'); continue; }
        let found = [top];
        if (stat.isDirectory()) { found = []; await walk(top, 0, found); }

        const media = found.filter(f => kindOf(f));
        const main = media.filter(f => !COVER.test(path.basename(f)));
        const divisions = new Set((main.length ? main : media).map(kindOf)
            .filter((kind, i, all) => !targetDivision || FITS[all[i]].includes(targetDivision))
            .map(kind => divisionFor(kind, targetDivision, active)));
        const [only] = divisions;
        const type = divisions.size === 1 ? FOLDER_TYPE[only] || only : 'auto';
        const coversOnly = main.length && (type === 'music' || type === 'sound'); // left out without a message

        const files = [], skip = [];
        for (const file of found) {
            if (seen.has(norm(file))) continue;
            seen.add(norm(file));
            const name = path.basename(file), kind = kindOf(name);
            if (coversOnly && COVER.test(name)) continue;
            if (!kind) { refuse(file, 'Unsupported file type.'); continue; }
            if (name.startsWith('.')) { refuse(file, 'Hidden files are not shown in the Library.'); continue; }
            if (targetDivision && !FITS[kind].includes(targetDivision)) { refuse(file, `Does not fit this ${targetDivision} group.`); continue; }
            if (library && (norm(file) === norm(library) || inside(file, library))) {
                const key = downloads.get(norm(file));
                if (key) plan.file.push({ path: file, key }); else plan.already.push(name);
                continue;
            }
            if (known.has(norm(file))) { plan.file.push({ path: file }); continue; }
            const twins = byName.get(name.toLowerCase());
            if (twins) {
                const size = await sizeOf(file);
                if ((await Promise.all(twins.map(sizeOf))).includes(size)) { plan.duplicate.push(name); skip.push(norm(file)); continue; }
            }
            files.push(file);
        }
        if (files.length) plan.link.push({ path: top, type, files, skip: stat.isDirectory() ? skip : [] });
    }
    return plan;
}

// The whole drop (main.js stock:importDropped): plan, link, index, then file into the target group.
// The links are kept whatever the filing does; its error comes back as notFiled.
async function importDrop({ paths, targetGroupId = null, active = null }, { settings, organization, folderSource, libraryEntries = [] }) {
    const targetDivision = targetGroupId ? organization.group(organization.current().state, targetGroupId).division : null;
    const shown = async () => (await folderSource.libraryFiles(settings)).filter(folderSource.typeAllows(settings));
    const plan = await planDrop(paths, { settings: { libraryDir: settings.get('libraryDir'), scanExclude: settings.get('scanExclude') }, listed: await shown(), libraryEntries, targetDivision, active });
    if (plan.link.length) {
        // Read and written with no await in between, so two drops cannot lose each other's links.
        const old = settings.get('linkedPaths') || [];
        const have = new Set([...old, ...(settings.get('localFolders') || [])].map(norm));
        const added = plan.link.filter(l => !have.has(norm(l.path)));
        const folderTypes = { ...settings.get('folderTypes') };
        for (const l of added) { if (l.type === 'auto') delete folderTypes[l.path]; else folderTypes[l.path] = l.type; }
        const wanted = new Set(plan.link.flatMap(l => l.files).map(norm));
        const linkSkip = new Set((settings.get('linkSkip') || []).filter(s => !wanted.has(s)));
        for (const l of plan.link) for (const s of l.skip) linkSkip.add(s);
        settings.update({ linkedPaths: [...old, ...added.map(l => l.path)], folderTypes, linkSkip: [...linkSkip] });
        folderSource.rescan('links');
    }
    // A grouped search registers the new files with the organization (no Scan again needed).
    await folderSource.search({ query: '', kind: 'video', page: 1, perPage: 1, groups: true }, { settings });
    const registered = new Map((await shown()).map(f => [norm(f.path), f]));
    const refused = [...plan.refused];
    const keysOf = files => files.flatMap(file => {
        const hit = registered.get(norm(file));
        if (hit) return [folderSource.fileKey(hit)];
        refused.push({ name: path.basename(file), reason: 'Skipped by scan rules.' });
        return [];
    });
    const linkedKeys = keysOf(plan.link.flatMap(l => l.files));
    const filedKeys = [...plan.file.filter(f => f.key).map(f => f.key), ...keysOf(plan.file.filter(f => !f.key).map(f => f.path))];
    const keys = [...linkedKeys, ...filedKeys];
    let notFiled = '';
    // Registering moved the revision on, so the move uses the current one.
    if (targetGroupId && keys.length) {
        try { organization.edit({ action: 'move', keys, targetId: targetGroupId, expectedRevision: organization.current().revision }); }
        catch (err) { notFiled = err.message; }
    }
    return { added: linkedKeys.length, linked: linkedKeys.length, filed: notFiled ? 0 : filedKeys.length,
        duplicate: plan.duplicate.length, already: plan.already.length, refused, notFiled, keys };
}

module.exports = { planDrop, importDrop, kindOf };
