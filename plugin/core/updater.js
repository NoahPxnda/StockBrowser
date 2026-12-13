// Updates: the panel looks at a small feed (latest.json, made by installer/build.ps1 and put next to
// the release) at most once a day:
//   { "version": "1.2.0", "zip": "https://.../StockBrowser-1.2.0.zip", "sha256": "...", "notes": "..." }
// "Update" downloads the zip, checks its sha256, unpacks it and copies it over the installed panel.
// The new version runs the next time the panel opens. WorkflowIntegration.node (Resolve's own file,
// locked while the panel is open) is never touched, and a development copy is never overwritten.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { once } = require('events');
const { finished } = require('stream/promises');
const { extractAll, MAX_ZIP_BYTES } = require('./unzip');

const DAY = 24 * 3600 * 1000;
const KEEP = new Set(['workflowintegration.node']);

// "1.10.0" > "1.9.2"
function newer(a, b) {
    const pa = String(a || '').split('.').map(Number);
    const pb = String(b || '').split('.').map(Number);
    for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const x = pa[i] || 0, y = pb[i] || 0;
        if (x !== y) return x > y;
    }
    return false;
}

class Updater {
    // opts: { current (version), pluginDir, feed (URL or ''), workDir (for downloads), fetchFn }
    constructor(settings, opts) {
        this.settings = settings;
        Object.assign(this, { fetchFn: fetch, ...opts });
    }

    // Only a copy installed into Resolve's plugin folder updates itself (not a linked source folder).
    canInstall() {
        try {
            const real = fs.realpathSync(this.pluginDir);
            return path.resolve(real).toLowerCase() === path.resolve(this.pluginDir).toLowerCase()
                && /workflow integration plugins/i.test(this.pluginDir);
        } catch { return false; }
    }

    // -> { available, version, notes, current } ; quiet checks run at most once a day.
    async check({ force = false } = {}) {
        const current = this.current;
        if (!this.feed) return { available: false, current, reason: 'Update checks are unavailable because no update feed is configured. Check GitHub Releases for updates.' };
        if (!force && this.settings.get('updateChecks') === false) return { available: false, current };
        const last = this.settings.get('updateCheckedAt') || 0;
        if (!force && Date.now() - last < DAY && this.latest === undefined) {
            const known = this.settings.get('updateLatest');
            return known && newer(known.version, current) ? { available: true, current, ...known } : { available: false, current };
        }
        if (new URL(this.feed).protocol !== 'https:') throw new Error('Update feed must use https.');
        const res = await this.fetchFn(this.feed, { signal: AbortSignal.timeout(15000), headers: { 'Cache-Control': 'no-cache' } });
        if (!res.ok) throw new Error(`Couldn't check for updates (HTTP ${res.status}).`);
        const feed = await res.json();
        if (!feed || !/^\d+(\.\d+){0,3}$/.test(String(feed.version)) || !/^https:\/\//.test(feed.zip || '') || !/^[0-9a-f]{64}$/i.test(feed.sha256 || '')) throw new Error('The update feed is broken.');
        const latest = { version: String(feed.version), zip: feed.zip, sha256: feed.sha256, notes: feed.notes || '' };
        this.latest = latest;
        this.settings.update({ updateCheckedAt: Date.now(), updateLatest: latest });
        return newer(latest.version, current) ? { available: true, current, ...latest } : { available: false, current, version: latest.version };
    }

    // A double click or a repeated request shares the running install: two would fight over one zip and staging folder.
    install(onProgress = () => {}) {
        return this.installing ||= this.doInstall(onProgress).finally(() => { this.installing = null; });
    }

    async doInstall(onProgress) {
        if (!this.canInstall()) throw new Error('This copy is linked to its source folder (development); update it there instead.');
        const info = await this.check({ force: true });
        if (!info.available) return { updated: false, version: info.current };
        fs.mkdirSync(this.workDir, { recursive: true });
        const zip = path.join(this.workDir, `StockBrowser-${info.version}.zip`);
        const staging = path.join(this.workDir, `staging-${info.version}`);
        fs.rmSync(staging, { recursive: true, force: true });
        try {
            const res = await this.fetchFn(info.zip, { redirect: 'follow', signal: AbortSignal.timeout(5 * 60_000) });
            if (!res.ok) throw new Error(`Downloading the update failed (HTTP ${res.status}).`);
            const total = Number(res.headers.get('content-length')) || 0;
            if (total > MAX_ZIP_BYTES) throw new Error('ZIP compressed size limit exceeded.');
            const hash = crypto.createHash('sha256');
            const out = fs.createWriteStream(zip);
            const complete = finished(out);
            complete.catch(() => {});
            let reader;
            let got = 0;
            try {
                reader = res.body.getReader();
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    got += value.length;
                    if (got > MAX_ZIP_BYTES) throw new Error('ZIP compressed size limit exceeded.');
                    hash.update(value);
                    if (!out.write(Buffer.from(value))) await Promise.race([once(out, 'drain'), complete]);
                    if (total) onProgress(got / total);
                }
                out.end();
                await complete;
            } catch (error) {
                reader?.cancel?.().catch(() => {});
                out.destroy();
                await complete.catch(() => {});
                throw error;
            }
            if (hash.digest('hex').toLowerCase() !== info.sha256.toLowerCase()) {
                throw new Error('The update download is damaged (checksum mismatch). Nothing was changed.');
            }
            // Unpacked next to the panel first, then copied over, so a broken archive changes nothing.
            const files = extractAll(zip, staging);
            if (!files.some(f => /[\\/]main\.js$/i.test(f)) || !files.some(f => /[\\/]manifest\.xml$/i.test(f))) {
                throw new Error('The update download doesn\'t look like DaVinci Stock Browser. Nothing was changed.');
            }
            // main.js and manifest.xml go last; if any copy fails, the files already replaced are put back.
            const last = f => /^(main\.js|manifest\.xml)$/i.test(path.relative(staging, f));
            const ordered = [...files.filter(f => !last(f)), ...files.filter(last)];
            const undo = [];
            try {
                for (const f of ordered) {
                    const rel = path.relative(staging, f);
                    if (KEEP.has(path.basename(rel).toLowerCase())) continue;
                    const dest = path.join(this.pluginDir, rel);
                    fs.mkdirSync(path.dirname(dest), { recursive: true });
                    undo.push([dest, fs.existsSync(dest) ? fs.readFileSync(dest) : null]);
                    fs.copyFileSync(f, dest);
                }
            } catch (e) {
                for (const [dest, old] of undo.reverse()) { try { if (old) fs.writeFileSync(dest, old); else fs.rmSync(dest, { force: true }); } catch { /* best effort */ } }
                throw new Error(`The update could not be copied (${e.message}). The old version was put back.`);
            }
            this.settings.update({ updateLatest: null });
            return { updated: true, version: info.version };
        } finally {
            fs.rmSync(staging, { recursive: true, force: true });
            fs.rmSync(zip, { force: true });
        }
    }
}

module.exports = { Updater, newer };
