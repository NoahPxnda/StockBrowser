// Which project uses which converted copy (<library>/Converted), and when the panel last saw that project open.
// Resolve's API can't say afterwards, so this is the only record. Old copies of files that still exist can then be
// deleted, and a project opened again can have them made again ("Restore N files").
//
//   <library data folder>/conversions.json (appdirs.js):
//     { files: { <converted path>: { source, key, profile, options?, beside?, removed?, projects: { <project id>: { name, lastSeen } } } } }
// beside: the copy sits next to its original instead of in <library>/Converted; the clean-up never deletes those.
const fs = require('fs');
const path = require('path');
const { readJson, writeJsonAtomic } = require('./jsonfile');
const { withLock } = require('./reviewlock');
const Opts = require('./convertopts');

const DAY = 24 * 60 * 60 * 1000;
const SEEN_EVERY = 60 * 60 * 1000; // a project's "last seen" is written at most this often

class Conversions {
    // dir: () => the folder holding conversions.json (the library's data folder)
    constructor(dir) {
        this.dir = dir;
    }

    get file() { return path.join(this.dir(), 'conversions.json'); }

    // Parsed once, so the Resolve poll doesn't re-read it every 4 s; change() reads it again before it writes.
    read() {
        if (this.cached && this.cached.file === this.file) return this.cached.data;
        const d = readJson(this.file, null);
        const data = d && d.files ? d : { version: 1, files: {} };
        this.cached = { file: this.file, data };
        return data;
    }

    // Every change: locked and on the file as it is now, so two open panels keep each other's records.
    // fn(data) returns false when there is nothing to save.
    change(fn) {
        return withLock(`${this.file}.lock`, () => {
            this.cached = null; this.absent = null;
            const data = this.read();
            try { if (fn(data) !== false) writeJsonAtomic(this.file, data); }
            catch (error) { this.cached = null; throw error; }
        });
    }

    // out (a converted file) was made from `source` for `project` ({ id, name }; none = no project open, never cleaned up).
    record(out, { source, key = '', profile, options, beside }, project, now = Date.now()) {
        this.change(d => {
            const e = d.files[out] || { projects: {} };
            Object.assign(e, { source, key, profile });
            if (options) e.options = options; else delete e.options;
            if (beside) e.beside = true;
            delete e.removed;
            if (project && project.id) e.projects[project.id] = { name: project.name || '', lastSeen: now };
            else e.keep = true;
            d.files[out] = e;
        });
    }

    // The converter made `out` from `source` (no project yet): remembers what it is, so the same conversion is found
    // again and a different one never takes its name. A record that exists is left as it is.
    claim(out, { source, profile, options, beside }) {
        this.change(d => {
            if (d.files[out] && d.files[out].source === source && d.files[out].profile === profile) return false;
            d.files[out] = { source, key: '', profile, ...(options ? { options } : {}), ...(beside ? { beside: true } : {}), projects: {} };
        });
    }

    // The copy made from this source with this profile and these options (in `dir` when given), or null.
    find(source, profile, options, dir = null) {
        const same = JSON.stringify(Opts.normalize(profile, options));
        const where = dir && path.resolve(dir).toLowerCase();
        for (const [out, e] of Object.entries(this.read().files)) {
            if (e.profile !== profile || !e.source || path.resolve(e.source).toLowerCase() !== path.resolve(source).toLowerCase()) continue;
            if (JSON.stringify(Opts.normalize(profile, e.options)) !== same) continue;
            if (where && path.dirname(path.resolve(out)).toLowerCase() !== where) continue;
            return out;
        }
        return null;
    }

    // This project is open now. Cheap to call often.
    seen(project, now = Date.now()) {
        if (!project || !project.id) return;
        const due = d => Object.values(d.files).map(e => e.projects[project.id])
            .filter(p => p && (now - p.lastSeen > SEEN_EVERY || (project.name && p.name !== project.name)));
        if (!due(this.read()).length) return;
        this.change(d => {
            const list = due(d);
            for (const p of list) { p.lastSeen = now; if (project.name) p.name = project.name; }
            return list.length > 0;
        });
    }

    // Deletes converted copies no project has had open for `days` days, but only when the file they were made
    // from is still there to make them again. Returns the paths removed.
    sweep(days = 30, now = Date.now()) {
        const gone = [];
        this.change(d => {
            for (const [out, e] of Object.entries(d.files)) {
                const used = Object.values(e.projects);
                if (e.keep || e.beside || e.removed || !used.length) continue;
                if (used.some(p => now - p.lastSeen < days * DAY)) continue;
                if (!e.source || !fs.existsSync(e.source)) continue;
                try { fs.rmSync(out, { force: true }); } catch { continue; }
                e.removed = true;
                gone.push(out);
            }
            return gone.length > 0;
        });
        return gone;
    }

    // Converted files this project uses that are no longer there.
    // The same list, re-checked only when the project or the record changes (the 4 s Resolve poll uses this one).
    missingCached(projectId) {
        if (!projectId) return [];
        if (this.absent && this.absent.id === projectId) return this.absent.list;
        const list = this.missing(projectId);
        this.absent = { id: projectId, list };
        return list;
    }

    missing(projectId) {
        if (!projectId) return [];
        return Object.entries(this.read().files)
            .filter(([out, e]) => e.projects[projectId] && !fs.existsSync(out))
            .map(([out, e]) => ({ out, source: e.source, key: e.key, profile: e.profile, options: e.options }));
    }

    restored(out) {
        this.change(d => {
            if (!d.files[out]) return false;
            delete d.files[out].removed;
        });
    }
}

module.exports = { Conversions, DAY };
