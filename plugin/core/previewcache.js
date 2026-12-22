// Site previews (sounds, music, small videos) kept on disk so every result of a search can be
// fetched ahead and played at once, also after restarting the panel. Nothing here is part of the
// library: files are deleted when the panel closes or starts, and in any case 24 hours after they were fetched, and the oldest go first once the
// folder passes its size cap.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { siteHeaders } = require('./sources/common');

const DAY_MS = 24 * 60 * 60 * 1000;

class PreviewCache {
    // dir: the cache folder. maxFileBytes: bigger previews aren't fetched (they play straight from the site).
    constructor(dir, { maxAgeMs = DAY_MS, maxBytes = 2 * 1024 ** 3, maxFileBytes = 30 * 1024 ** 2, fetchFn = fetch, stallMs = 10000 } = {}) {
        this.stallMs = stallMs;
        this.dir = dir;
        this.maxAgeMs = maxAgeMs;
        this.maxBytes = maxBytes;
        this.maxFileBytes = maxFileBytes;
        this.fetchFn = fetchFn;
        this.jobs = new Map(); // id -> Promise<path|null>
    }

    pathFor(id) {
        return path.join(this.dir, `${crypto.createHash('sha1').update(String(id)).digest('hex').slice(0, 24)}.bin`);
    }

    // The cached file for `id` (fetched from `url` when missing or older than a day), or null.
    // id names the preview (result key + which), since some sites' links change between lookups.
    file(id, url) {
        const file = this.pathFor(id);
        try {
            if (Date.now() - fs.statSync(file).mtimeMs < this.maxAgeMs) return Promise.resolve(file);
        } catch { /* not cached yet */ }
        if (!/^https:\/\//i.test(url || '')) return Promise.resolve(null);
        if (this.jobs.has(id)) return this.jobs.get(id);
        const p = this.download(url, file).catch(() => null).finally(() => this.jobs.delete(id));
        this.jobs.set(id, p);
        return p;
    }

    async bytes(id, url) {
        const file = await this.file(id, url);
        return file ? fs.promises.readFile(file).catch(() => null) : null;
    }

    async download(url, file) {
        // YouTube slows down plain downloads of its streams to playback speed; one ranged request isn't.
        const headers = /googlevideo\.com\//.test(url) ? { Range: 'bytes=0-' } : siteHeaders(url);
        // The 60 s cap stays, but a download that stops sending gives up after stallMs.
        const controller = new AbortController();
        let stall;
        const arm = () => { clearTimeout(stall); stall = setTimeout(() => controller.abort(), this.stallMs); };
        // Written beside the cache file as it arrives (not collected in memory); only a whole,
        // in-limit download takes the real name.
        const tmp = `${file}.${process.pid}.part`;
        let reader, out, total = 0, kept = false;
        try {
            arm();
            const res = await this.fetchFn(url, { headers, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]) });
            if (!res.ok) return null;
            if (Number(res.headers.get('content-length')) > this.maxFileBytes) return null;
            reader = res.body.getReader();
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                clearTimeout(stall); // a slow disk is not a stalled site
                total += value.length;
                if (total > this.maxFileBytes) return null;
                if (!out) {
                    fs.mkdirSync(this.dir, { recursive: true });
                    out = await fs.promises.open(tmp, 'w');
                }
                await out.writeFile(value); // reads wait for the disk
                arm();
            }
            if (!total) return null;
            await out.close();
            await fs.promises.rename(tmp, file);
            kept = true;
            return file;
        } finally {
            clearTimeout(stall);
            if (!kept) {
                reader?.cancel().catch(() => {});
                await out?.close().catch(() => {});
                if (out) await fs.promises.unlink(tmp).catch(() => {});
            }
        }
    }

    // Deletes every preview and half-written download (when the panel closes or starts). Other files
    // in the folder (YouTube link lists) stay. Returns how many files went.
    clear() {
        let removed = 0;
        let list;
        try { list = fs.readdirSync(this.dir); } catch { return 0; }
        for (const name of list) {
            if (!/\.(bin|part)$/.test(name)) continue;
            try { fs.unlinkSync(path.join(this.dir, name)); removed++; } catch { /* in use: next start */ }
        }
        return removed;
    }

    // Deletes previews older than a day (and leftovers of interrupted downloads), then the oldest
    // until the folder is under its size cap. Returns how many files went.
    sweep(now = Date.now()) {
        let list;
        try { list = fs.readdirSync(this.dir); } catch { return 0; }
        let removed = 0;
        const kept = [];
        for (const name of list) {
            const file = path.join(this.dir, name);
            let st;
            try { st = fs.statSync(file); } catch { continue; }
            if (!st.isFile()) continue;
            if (now - st.mtimeMs >= this.maxAgeMs || (name.endsWith('.part') && now - st.mtimeMs > 10 * 60 * 1000)) {
                try { fs.unlinkSync(file); removed++; } catch { /* in use: next sweep */ }
            } else if (!name.endsWith('.part')) {
                kept.push({ file, size: st.size, at: st.mtimeMs });
            }
        }
        let total = kept.reduce((n, f) => n + f.size, 0);
        for (const f of kept.sort((a, b) => a.at - b.at)) {
            if (total <= this.maxBytes) break;
            try { fs.unlinkSync(f.file); total -= f.size; removed++; } catch { /* in use: next sweep */ }
        }
        return removed;
    }
}

module.exports = { PreviewCache, DAY_MS };
