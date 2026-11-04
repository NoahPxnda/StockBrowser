// AI tagging in the background: what to tag next, and what the model needs for it.
//
// Order: library downloads (newest first), then files in your folders (newest first). Each file is
// tagged once (tags.json remembers it by size / date); the panel asks for one job at a time while
// the user isn't doing anything, so it never slows searching or playback down.
//
// Two engines:
//   local    the panel's own models (CLIP for pictures and video frames, CLAP for sounds) run in
//            the panel page; this hands out the picture / sound and stores what comes back.
//   provider the AI connection (core/ai.js) does it here: a picture per request, sounds in batches
//            by name.
const fs = require('fs');
const { listFor, labelsFor, extraWords, detailOf, closeTags } = require('./aivocab');
const { isMusic } = require('./sources/common');
const { titleTags, mergeTags } = require('./titletags');

const CANDIDATES_MS = 60 * 1000;
const SOUND_BATCH = 20;

class Tagger {
    // deps: { settings, library, tags, localMedia, folderSource, makeClient() }
    constructor(deps) {
        Object.assign(this, deps);
        this.list = null;
        this.listAt = 0;
        this.inFlight = new Set();
        this.lastError = '';
    }

    engine() { return this.settings.get('aiEngine') === 'provider' ? 'provider' : 'local'; }

    // Rebuilt at most once a minute, or right away after refresh() (a download, a new folder).
    refresh() { this.list = null; }

    async candidates() {
        if (this.list && Date.now() - this.listAt < CANDIDATES_MS) return this.list;
        const out = [];
        const idx = this.library.readIndex();
        const overrides = idx.overrides || {};
        const lib = [];
        for (const [key, e] of Object.entries(idx.items)) {
            if (!e.asset) continue;
            const files = this.library.presentFiles(e);
            if (!files.length) continue;
            const at = Object.values(e.files || {}).map(f => f.downloadedAt || '').sort().pop() || '';
            const asset = overrides[key] ? { ...e.asset, category: overrides[key] } : e.asset;
            lib.push({ key, asset, file: files[0].path, sig: at, at });
        }
        lib.sort((a, b) => b.at.localeCompare(a.at));
        out.push(...lib);
        if (this.settings.get('aiTagFolders') !== false) {
            const own = await this.folderSource.allFiles(this.settings).catch(() => []);
            for (const { asset, mtime } of own) out.push({ key: asset.key, asset, file: asset.localFile, sig: String(Math.round(mtime)) });
        }
        this.list = out;
        this.listAt = Date.now();
        return out;
    }

    // { total, done } over everything there is to tag.
    async progress() {
        const list = await this.candidates();
        const done = list.filter(c => this.tags.done(c.key, c.sig)).length;
        return { total: list.length, done, engine: this.engine(), error: this.lastError };
    }

    async pending(n = 1, fits = () => true) {
        const out = [];
        for (const c of await this.candidates()) {
            if (this.inFlight.has(c.key) || this.tags.done(c.key, c.sig) || !fits(c)) continue;
            out.push(c);
            if (out.length >= n) break;
        }
        return out;
    }

    detail() { return detailOf(this.settings.get('aiTagDetail')); }

    // Every word the AI may use, for any kind of file (Tidy tags keeps these).
    vocabNames() {
        const extra = extraWords(this.settings.get('aiExtraTags'));
        return ['visual', 'sound', 'music'].flatMap(l => labelsFor(l, extra).map(x => x.name));
    }

    labels(asset) {
        return labelsFor(listFor(withCategory(asset)), extraWords(this.settings.get('aiExtraTags')));
    }

    // One step. Returns { idle } when everything is tagged, { job } for the panel's own model, or
    // { tagged: [{ key, tags }] } when the AI connection did it here.
    async step() {
        if (!this.settings.get('aiTagging')) return { off: true };
        const [next] = await this.pending(1);
        if (!next) return { idle: true, ...(await this.progress()) };
        return this.engine() === 'provider' ? this.stepProvider(next) : this.stepLocal(next);
    }

    async stepLocal(c) {
        this.inFlight.add(c.key);
        try {
            const list = listFor(withCategory(c.asset));
            const labels = this.labels(c.asset);
            if (list === 'visual') {
                const jpeg = await this.picture(c);
                if (!jpeg) { this.fail(c, 'no picture'); return { skipped: c.key }; }
                return { job: { key: c.key, list, labels, image: jpeg, pick: this.detail() } };
            }
            const music = list === 'music';
            const pcm = await this.localMedia.clip(c.file, { from: music ? 30 : 0 }).catch(() => null);
            if (!pcm) {
                // No ffmpeg: sounds wait (not marked as failed, so they're tagged once it's there).
                this.inFlight.delete(c.key);
                this.lastError = 'Sounds need ffmpeg (Settings → Sound).';
                return this.stepVisualOnly();
            }
            return { job: { key: c.key, list, labels, pcm, pick: this.detail() } };
        } catch (e) {
            this.fail(c, e.message);
            return { skipped: c.key };
        }
    }

    // Without ffmpeg: go on with the pictures and videos.
    async stepVisualOnly() {
        const [next] = await this.pending(1, c => listFor(withCategory(c.asset)) === 'visual');
        if (!next) return { idle: true, ...(await this.progress()) };
        return this.stepLocal(next);
    }

    async stepProvider(c) {
        const client = this.makeClient();
        const list = listFor(withCategory(c.asset));
        const batch = list === 'visual' ? [c] : [c, ...(await this.pending(SOUND_BATCH, x => x.key !== c.key && listFor(withCategory(x.asset)) === list))].slice(0, SOUND_BATCH);
        for (const b of batch) this.inFlight.add(b.key);
        try {
            if (list === 'visual') {
                const jpeg = await this.picture(c);
                if (!jpeg) { this.fail(c, 'no picture'); return { skipped: c.key }; }
                const names = await client.tagImage(jpeg, this.labels(c.asset), { title: c.asset.title, video: c.asset.kind === 'video', max: this.detail().max });
                this.save(c.key, names, `ai:${client.conn.id}`, c.sig);
            } else {
                // Music: what the file itself says (artist, album, year, genre from its tags) counts for more than its name.
                const items = await Promise.all(batch.map(async b => {
                    const t = list === 'music' && b.file ? await this.localMedia.tags(b.file).catch(() => null) : null;
                    return {
                        key: b.key, title: (t && t.title) || b.asset.title, folder: b.asset.source === 'folders' ? b.asset.tags : '', tags: b.asset.source === 'folders' ? '' : b.asset.tags,
                        duration: b.asset.duration, genre: (t && t.genre) || b.asset.genre,
                        artist: (t && (t.artist || t.album_artist)) || '', album: (t && t.album) || b.asset.album || '', year: String((t && (t.date || t.year)) || b.asset.year || '').slice(0, 4),
                    };
                }));
                const out = await client.tagSounds(items, this.labels(c.asset), list === 'music', this.detail().max);
                for (const b of batch) this.save(b.key, out[b.key] || [], `ai:${client.conn.id}`, b.sig);
            }
            this.lastError = '';
            return { tagged: batch.map(b => ({ key: b.key, tags: this.tags.shown(b.key) })) };
        } catch (e) {
            // A connection problem (bad key, server off) stops the run instead of failing every file.
            this.lastError = e.message || String(e);
            if (this.log) this.log.error('ai', `tagging failed (${this.engine()}): ${this.lastError}`, { files: batch.length });
            for (const b of batch) this.inFlight.delete(b.key);
            return { error: this.lastError };
        }
    }

    // A small JPEG of the file (a video's frame), or the library's thumbnail.
    async picture(c) {
        const p = await this.localMedia.thumb(c.file, c.asset.kind).catch(() => null) || this.library.thumbPath(c.key);
        return p && /\.jpe?g$/i.test(p) ? fs.readFileSync(p) : p ? this.toJpeg(p) : null;
    }

    toJpeg(p) {
        if (!this.nativeImage) return null;
        const img = this.nativeImage.createFromPath(p);
        return img.isEmpty() ? null : img.toJPEG(85);
    }

    // What the panel's model found (or why it couldn't).
    // The words in the title / file name / folder / genre are tagged first; the model adds to them.
    save(key, names, by, sig) {
        this.inFlight.delete(key);
        const c = (this.list || []).find(x => x.key === key);
        const labels = c ? this.labels(c.asset) : [...new Set(this.vocabNames())].map(name => ({ name }));
        const { max } = this.detail();
        const own = c ? titleTags(c.asset, labels, { max }) : [];
        // Only words from the vocabulary, the specific tag of a family, and a small cap.
        return this.tags.setAi(key, closeTags(mergeTags(own, names, 50), labels, max), { by, sig: sig ?? this.sigOf(key) });
    }

    fail(c, why) {
        this.inFlight.delete(c.key);
        this.tags.setAi(c.key, [], { by: this.engine(), sig: c.sig, failed: why });
    }

    sigOf(key) {
        const c = (this.list || []).find(x => x.key === key);
        return c ? c.sig : '';
    }

    // The panel's model gave up on this one (the model failed to load is not this: that stops the run).
    failKey(key, why) {
        const c = (this.list || []).find(x => x.key === key);
        if (c) this.fail(c, why); else this.inFlight.delete(key);
    }

    release(key) { this.inFlight.delete(key); }
}

// Sounds without a category count as sound effects, like everywhere else.
function withCategory(a) {
    return a.kind === 'audio' ? { ...a, category: isMusic(a) ? 'music' : 'sfx' } : a;
}

module.exports = { Tagger };
