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
const { listFor, labelsFor, extraWords, detailOf, closeTags, MOODS } = require('./aivocab');
const { isMusic } = require('./sources/common');
const { titleTags, mergeTags } = require('./titletags');
const { moodsFromTags, judgeTitleMoods, contradicts } = require('./moodmap');
const { Spend, estimate, costLine, usdLabel, IMAGE_BATCH, SOUND_BATCH } = require('./aispend');

const CANDIDATES_MS = 60 * 1000;
const SMALL_PX = 256;        // pictures go to the AI connection at this width
const SURE_P = 0.35;         // local first: below this share for the best word a picture counts as unsure
const CONFIRM_FILES = 50;    // a run with more files than this asks first (cost line)

class Tagger {
    // deps: { settings, library, tags, localMedia, folderSource, makeClient() }
    constructor(deps) {
        Object.assign(this, deps);
        this.list = null;
        this.listAt = 0;
        this.inFlight = new Set();
        this.lastError = '';
        this.spend = this.spend || new Spend(this.settings);
        this.approved = false;
        this.web = new Map();      // music: key -> moods the sites named, until the tags are saved
        this.unsure = new Map();  // local first: key -> the local model's words, waiting for a cloud batch
    }

    engine() {
        const e = this.settings.get('aiEngine');
        return e === 'provider' || e === 'hybrid' ? e : 'local';
    }

    // Rebuilt at most once a minute, or right away after refresh() (a download, a new folder).
    refresh() { this.list = null; }

    async candidates() {
        if (this.list && Date.now() - this.listAt < CANDIDATES_MS) return this.list;
        const out = [];
        const idx = this.library.readIndex();
        const overrides = idx.overrides || {};
        const lib = [];
        for (const [key, e] of Object.entries(idx.items)) {
            if (!e.asset || e.asset.kind === 'image') continue;   // images and textures get no AI tags for now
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
            for (const { asset, mtime } of own) if (asset.kind !== 'image') out.push({ key: asset.key, asset, file: asset.localFile, sig: String(Math.round(mtime)) });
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
        if (!next) {
            if (this.unsure.size) return this.flushUnsure();
            return { idle: true, ...(await this.progress()) };
        }
        if (this.engine() !== 'provider') {
            await this.lookupMood(next);
            return this.stepLocal(next);
        }
        if (this.spend.over()) return { error: this.budgetNote(), budget: true };
        if (!this.approved) {
            const plan = await this.plan();
            if (plan.pictures + plan.sounds > CONFIRM_FILES) return { confirm: plan };
        }
        return this.stepProvider(next);
    }

    budgetNote() {
        const b = this.spend.budget();
        return `The monthly AI budget (${Math.round(b / 1000).toLocaleString('en-US')},000 tokens) is used up. Tagging goes on next month, or raise it under Settings → AI.`;
    }

    // What is still to tag with the AI connection and what it would cost: { pictures, sounds, tokens, usd, line }.
    async plan() {
        let pictures = 0;
        let sounds = 0;
        for (const c of await this.candidates()) {
            if (this.tags.done(c.key, c.sig)) continue;
            if (listFor(withCategory(c.asset)) === 'visual') pictures += 1; else sounds += 1;
        }
        const model = (this.settings.get('aiModels') || {})[this.settings.get('aiProvider')] || '';
        const est = estimate({ pictures, sounds }, { model, vocabWords: this.vocabNames().length, max: this.detail().max });
        return { pictures, sounds, tokens: est.tokens, usd: est.usd, price: usdLabel(est.usd), model, line: costLine({ pictures, sounds }, est), used: this.spend.used(), budget: this.spend.budget() };
    }

    // "Start" on the cost line.
    approve() { this.approved = true; return true; }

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
        client.onUsage = u => this.spend.record(u);
        const list = listFor(withCategory(c.asset));
        const same = x => x.key !== c.key && listFor(withCategory(x.asset)) === list;
        const size = list === 'visual' ? IMAGE_BATCH : SOUND_BATCH;
        const batch = [c, ...(await this.pending(size - 1, same))];
        const finish = this.log?.begin?.('ai', 'tagger.batch', { provider: client.conn.id, model: client.conn.model, batchCount: batch.length, kind: list });
        for (const b of batch) this.inFlight.add(b.key);
        try {
            if (list === 'music') for (const b of batch) await this.lookupMood(b);
            if (list === 'visual') {
                // Several small pictures per request; the word list goes once. Pictures that can't be read are marked failed.
                const items = [];
                for (const b of batch) {
                    const jpeg = await this.picture(b, SMALL_PX);
                    if (jpeg) items.push({ key: b.key, jpeg, title: b.asset.title, video: b.asset.kind === 'video' });
                    else this.fail(b, 'no picture');
                }
                const got = this.usageSince(client);
                const out = items.length ? await client.tagImages(items, this.labels(c.asset), this.detail().max) : {};
                this.checkTokens(items.length, got);
                for (const it of items) this.save(it.key, out[it.key] || [], `ai:${client.conn.id}`, this.sigOf(it.key));
                this.lastError = '';
                const done = batch.filter(b => items.some(i => i.key === b.key));
                return done.length ? { tagged: done.map(b => ({ key: b.key, tags: this.tags.shown(b.key) })) } : { skipped: c.key };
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
            finish?.(e, { files: batch.length });
            for (const b of batch) this.inFlight.delete(b.key);
            return { error: this.lastError };
        } finally { finish?.(); }
    }

    // Records the connection's real token use (and returns the running total) so it can be compared with the estimate.
    usageSince(client) {
        const got = { input: 0, output: 0 };
        client.onUsage = u => { this.spend.record(u); got.input += u.input || 0; got.output += u.output || 0; };
        return got;
    }

    // Dev check: the cost line's estimate for these pictures against what the connection really billed.
    checkTokens(pictures, got) {
        if (!this.log || !pictures || !got.input) return;
        const est = estimate({ pictures }, { vocabWords: this.vocabNames().length, max: this.detail().max });
        this.log.info?.('ai', 'estimate', { event: 'ai.estimate', outcome: 'success', pictures, estIn: est.input, actIn: got.input, estOut: est.output, actOut: got.output });
        this.log.check('tokens', { pictures, estIn: est.input, actIn: got.input, estOut: est.output, actOut: got.output });
    }

    // A small JPEG of the file (a video's frame), or the library's thumbnail. width: shrink to this many pixels first.
    async picture(c, width = 0) {
        const p = await this.localMedia.thumb(c.file, c.asset.kind).catch(() => null) || this.library.thumbPath(c.key);
        if (!p) return null;
        if (width && this.nativeImage) {
            const img = this.nativeImage.createFromPath(p);
            if (img.isEmpty()) return null;
            return (img.getSize().width > width ? img.resize({ width, quality: 'good' }) : img).toJPEG(75);
        }
        return /\.jpe?g$/i.test(p) ? fs.readFileSync(p) : this.toJpeg(p);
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
        let own = c ? titleTags(c.asset, labels, { max }) : [];
        let moodCheck = null;
        if (c && listFor(withCategory(c.asset)) === 'music') {
            // Music mood comes from data: what other sites say about the song (Last.fm, MusicBrainz, TheAudioDB) and,
            // with the panel's own model, what the song sounds like. A name-only AI guess and the title never make a mood
            // alone: a title mood word counts only when the data agrees ("Happy days" that is sad is not Happy).
            const web = this.web.get(key) || [];
            const webSet = new Set(web.map(m => m.toLowerCase()));
            const heard = by === 'local' ? names.filter(n => MOODS.has(n.toLowerCase()) && !contradicts(n, webSet)) : [];
            const supported = new Set([...webSet, ...heard.map(n => n.toLowerCase())]);
            const isMood = n => MOODS.has(String(n).toLowerCase());
            const titleMoods = own.filter(isMood);
            own = [...judgeTitleMoods(titleMoods, supported), ...own.filter(n => !isMood(n))];
            moodCheck = { web: web.length, heard: heard.length, titleDropped: titleMoods.length - own.filter(isMood).length };
            names = [...web, ...names.filter(n => !isMood(n) || heard.includes(n))];
            this.web.delete(key);
        }
        // Only words from the vocabulary, the specific tag of a family, and a small cap.
        const final = closeTags(mergeTags(own, names, 50), labels, max);
        if (this.log) {
            this.log.check('tags', { n: final.length, by: String(by).split(':')[0] });
            if (moodCheck) this.log.check('mood', { ...moodCheck, kept: final.filter(n => MOODS.has(String(n).toLowerCase())).length });
        }
        return this.tags.setAi(key, final, { by, sig: sig ?? this.sigOf(key) });
    }

    // Music: ask the sites about the song (once per track, cached) and keep the moods they name for save().
    async lookupMood(c) {
        if (!this.musicInfo || listFor(withCategory(c.asset)) !== 'music') return;
        try {
            const t = c.file ? await this.localMedia.tags(c.file).catch(() => null) : null;
            const info = await this.musicInfo.lookup({
                artist: (t && (t.artist || t.album_artist)) || c.asset.artist || '',
                title: (t && t.title) || c.asset.title,
                album: (t && t.album) || c.asset.album || '',
            });
            const vocab = new Set(this.labels(c.asset).map(l => l.name.toLowerCase()));
            this.web.set(c.key, info ? moodsFromTags(info.tags, { max: 3, vocab }).moods : []);
        } catch { this.web.set(c.key, []); }
    }

    fail(c, why) {
        this.inFlight.delete(c.key);
        this.tags.setAi(c.key, [], { by: this.engine(), sig: c.sig, failed: why });
    }

    sigOf(key) {
        const c = (this.list || []).find(x => x.key === key);
        return c ? c.sig : '';
    }

    // The panel's model found these words with confidence p (0..1). With "Local first", an unsure
    // picture waits for a batch of IMAGE_BATCH and then goes to the AI connection; the rest is stored now.
    async saveLocal(key, names, p) {
        const c = (this.list || []).find(x => x.key === key);
        const visual = c && listFor(withCategory(c.asset)) === 'visual';
        if (this.engine() !== 'hybrid' || !visual || typeof p !== 'number' || p >= SURE_P || this.spend.over()) {
            return { shown: this.save(key, names, 'local') };
        }
        this.unsure.set(key, names);
        if (this.unsure.size >= IMAGE_BATCH) return this.flushUnsure();
        return { held: true };
    }

    // The unsure pictures go to the AI connection in one request. If it fails, the local words are kept.
    async flushUnsure() {
        const held = [...this.unsure.entries()];
        this.unsure.clear();
        const client = this.makeClient();
        const got = this.usageSince(client);
        const items = [];
        for (const [key] of held) {
            const c = (this.list || []).find(x => x.key === key);
            const jpeg = c ? await this.picture(c, SMALL_PX).catch(() => null) : null;
            if (jpeg) items.push({ key, jpeg, title: c.asset.title, video: c.asset.kind === 'video', labels: this.labels(c.asset) });
        }
        let out = {};
        let error = '';
        const finish = this.log?.begin?.('ai', 'tagger.hybrid', { provider: client.conn.id, model: client.conn.model, batchCount: items.length });
        try {
            if (items.length) out = await client.tagImages(items, items[0].labels, this.detail().max);
            this.checkTokens(items.length, got);
            this.lastError = '';
        } catch (e) {
            error = this.lastError = e.message || String(e);
            finish?.(e, { files: items.length });
        } finally { finish?.(); }
        const tagged = held.map(([key, local]) => {
            const cloud = out[key] && out[key].length ? out[key] : null;
            this.save(key, cloud || local, cloud ? `ai:${client.conn.id}` : 'local');
            return { key, tags: this.tags.shown(key) };
        });
        return { tagged, ...(error ? { error } : {}) };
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
