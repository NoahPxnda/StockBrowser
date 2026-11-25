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
const { randomUUID } = require('node:crypto');
const { digest } = require('./organizationjobs');
const { listFor, labelsFor, extraWords, detailOf, closeTags, MOODS } = require('./aivocab');
const { isMusic } = require('./sources/common');
const { titleTags, mergeTags } = require('./titletags');
const { moodsFromTags, judgeTitleMoods, contradicts } = require('./moodmap');
const { Spend, budgetNote, estimate, costLine, usdLabel, IMAGE_BATCH, SOUND_BATCH } = require('./aispend');
const { poolOptions } = require('./settings');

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
        this.leases = new Map();
        this.setupScope = null;
        this.setupOwner = null;
        this.advanced = null;
        this.setupWaiting = null;
        this.unsure = new Map();  // local first: key -> the local model's words, waiting for a cloud batch
    }

    claimSetup(owner) {
        if (this.setupOwner === owner) return;
        if (this.inFlight.size || this.stepping || this.saving || this.advanced || this.setupOwner) throw new Error('Tagging is already running.');
        this.setupOwner = owner;
        this.unsure.clear();
    }

    allowAdvanced(keys) {
        if (this.setupOwner || this.stepping || this.saving || this.inFlight.size) throw new Error('Tagging is already running.');
        this.advanced = { keys: keys ? new Set(keys) : null };
        this.refresh();
    }
    cancelAdvanced() { if (this.advanced) { this.advanced = null; this.endSetup(); } }
    releaseSetup(owner) { if (this.setupOwner === owner) { this.endSetup(); this.setupOwner = null; } }
    beginSetup(ctx, changed) {
        this.endSetup();
        this.setupScope = { ...ctx, keys: new Set(ctx.inventory.map(i => i.key)), changed };
        this.setupWaiting = 'waiting-for-idle';
        this.refresh();
    }
    endSetup() {
        this.setupScope = null; this.setupRequest = false; this.setupWaiting = null;
        this.inFlight.clear(); this.leases.clear(); this.unsure.clear(); this.web.clear();
    }
    permitted() {
        return this.setupScope ? !this.setupScope.signal.aborted && this.setupScope.authorized()
            : !this.setupOwner && (!!this.advanced || !this.settings.get('librarySetupChoices'));
    }
    changed(reason) { this.setupScope?.changed(reason); }
    division(c) {
        const a = withCategory(c.asset);
        return this.library.organization?.index().assets.get(c.key)?.division || a.division
            || (a.kind === 'audio' ? a.category : a.category === 'texture' ? 'texture' : a.kind);
    }
    async scopedCandidates(keys = this.setupScope?.keys || this.advanced?.keys, divisions = this.setupScope?.divisions) {
        const list = await this.candidates(!!keys);
        this.setupCandidates = list;
        return list.filter(c => (!keys || keys.has(c.key)) && (!divisions || divisions.includes(this.division(c))));
    }

    fingerprint(c) {
        let facts = null;
        try { const s = fs.statSync(c.file); facts = [s.size, s.mtimeMs]; } catch { /* unavailable file */ }
        return digest([c.sig, facts, c.asset, this.tags.entry(c.key)]);
    }
    leaseFor(c, worker = false) {
        const token = randomUUID();
        this.leases.set(c.key, { token, fingerprint: this.fingerprint(c), at: Date.now(), worker });
        return token;
    }
    rendererLost() {
        for (const [key, lease] of this.leases) if (lease.worker) this.discardLease(key, lease.token);
        this.setupWaiting = 'waiting-for-renderer'; this.changed();
    }
    discardLease(key, token) {
        if (this.leases.get(key)?.token !== token) return;
        this.leases.delete(key); this.inFlight.delete(key); this.unsure.delete(key); this.changed();
    }
    validLease(key, token) {
        if (!this.permitted()) return false;
        if (!this.setupScope && !this.advanced && !token) return true;
        const lease = this.leases.get(key), c = (this.list || []).find(c => c.key === key) || this.setupCandidates?.find(c => c.key === key);
        return !!lease && lease.token === token && Date.now() - lease.at < 10 * 60 * 1000
            && (!this.setupScope || this.setupScope.keys.has(key)) && (!this.advanced?.keys || this.advanced.keys.has(key)) && !!c && lease.fingerprint === this.fingerprint(c);
    }
    setupInfo(selected = {}) {
        const music = !selected.divisions || selected.divisions.includes('music');
        const engine = this.engine(), cloud = engine !== 'local';
        return { engine, policy: 'scoped-tags-v2', minFiles: this.settings.get('aiTagMinFiles'), sent: (cloud
            ? 'The selected AI connection receives downscaled pictures/video frames (256 px), titles, folder/site tags and music metadata. Hybrid sends unsure pictures.'
            : 'CLIP/CLAP process pictures, frames and sound on this computer. Model files may download from Hugging Face.')
            + (music ? ' Music mood lookup can send artist, title and album to Last.fm, MusicBrainz and TheAudioDB.' : ''),
        localAlternative: 'Select the Local engine for visual/audio inference without AI media uploads.' + (music ? ' Music mood lookup still uses online catalogs.' : ''),
        detail: detailOf(this.settings.get('aiTagDetail')), extraTags: ['visual', 'sound', 'music'].flatMap(l => labelsFor(l, extraWords(this.settings.get('aiExtraTags'))).map(x => x.name)), folders: this.settings.get('aiTagFolders') !== false,
        ...(selected.pools ? { pools: Object.fromEntries(Object.entries(selected.pools).filter(([, p]) => p.jobs.includes('tags')).map(([d, p]) => [d, poolOptions(this.settings, d, p).tagging])) } : {}),
        recipients: cloud ? ['selected-ai', ...(music ? ['music-catalogs'] : []), ...(engine === 'hybrid' ? ['hugging-face'] : [])] : ['hugging-face', ...(music ? ['music-catalogs'] : [])] };
    }

    option(key) {
        const names = { aiTagDetail: 'detail', aiExtraTags: 'extraTags', aiTagMinFiles: 'minFiles', aiTagFolders: 'folders' };
        return this.setupScope?.options?.tagging?.[names[key]] ?? this.settings.get(key);
    }

    engine() {
        const e = this.settings.get('aiEngine');
        return e === 'provider' || e === 'hybrid' ? e : 'local';
    }

    // Rebuilt at most once a minute, or right away after refresh() (a download, a new folder).
    refresh() { this.list = null; }

    async candidates(includeFolders = false) {
        if (this.list && this.listFolders === includeFolders && Date.now() - this.listAt < CANDIDATES_MS) return this.list;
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
        if (includeFolders || this.option('aiTagFolders') !== false) {
            const own = await this.folderSource.allFiles(this.settings).catch(() => []);
            for (const { asset, mtime } of own) out.push({ key: asset.key, asset, file: asset.localFile, sig: String(Math.round(mtime)) });
        }
        this.list = [...new Map(out.map(c => [c.key, { ...c, asset: this.library.organization?.asset(c.asset) || c.asset }])).values()];
        this.listFolders = includeFolders;
        this.listAt = Date.now();
        return this.list;
    }

    // { total, done } over everything there is to tag.
    async progress() {
        const list = await this.scopedCandidates();
        const missing = this.setupScope ? this.setupScope.keys.size - list.length : 0;
        const done = list.filter(c => this.tags.done(c.key, c.sig)).length;
        return { total: list.length + missing, done: done + missing, exceptions: missing + list.filter(c => this.tags.done(c.key, c.sig) && this.tags.entry(c.key)?.failed).length, advanced: !!this.advanced, engine: this.engine(), error: this.lastError, waiting: this.setupWaiting };
    }

    async pending(n = 1, fits = () => true) {
        const out = [];
        for (const c of await this.scopedCandidates()) {
            if (this.inFlight.has(c.key) || this.tags.done(c.key, c.sig) || !fits(c)) continue;
            out.push(c);
            if (out.length >= n) break;
        }
        return out;
    }

    detail() { return detailOf(this.option('aiTagDetail')); }

    // Every word the AI may use, for any kind of file (Tidy tags keeps these).
    vocabNames() {
        const extra = extraWords(this.option('aiExtraTags'));
        return ['visual', 'sound', 'music'].flatMap(l => labelsFor(l, extra).map(x => x.name));
    }

    labels(asset) {
        return labelsFor(listFor(withCategory(asset)), extraWords(this.option('aiExtraTags')));
    }

    // One step. Returns { idle } when everything is tagged, { job } for the panel's own model, or
    // { tagged: [{ key, tags }] } when the AI connection did it here.
    async step() {
        if (this.stepping || this.saving) return { waiting: 'tag-request' };
        this.stepping = true;
        try { return await this.nextStep(); } finally { this.stepping = false; this.changed(); }
    }

    async nextStep() {
        if (!this.permitted()) return this.setupOwner ? { waiting: 'setup' } : { off: true };
        if (!this.setupScope && !this.advanced && !this.settings.get('aiTagging')) return { off: true };
        for (const [key, lease] of this.leases) if (Date.now() - lease.at >= 10 * 60 * 1000) { this.leases.delete(key); this.inFlight.delete(key); }
        const scope = this.setupScope;
        const [next] = await this.pending(1);
        if (scope !== this.setupScope || !this.permitted()) return { waiting: 'setup' };
        if (next && scope) scope.progressTo({ total: scope.keys.size, processed: (await this.progress()).done, exceptions: 0, phase: 'tags', key: next.key });
        if (!next) {
            this.changed();
            if (this.unsure.size) return this.flushUnsure();
            const progress = await this.progress();
            if (progress.done === progress.total) this.advanced = null;
            return { idle: true, ...progress, advanced: !!this.advanced };
        }
        if (this.engine() !== 'provider') {
            await this.lookupMood(next);
            if (scope !== this.setupScope || !this.permitted()) return { waiting: 'setup' };
            return this.stepLocal(next);
        }
        if (this.spend.over()) { this.changed('budget'); return { error: this.budgetNote(), budget: true }; }
        if (!this.approved && !this.setupScope) {
            const plan = await this.plan();
            if (plan.pictures + plan.sounds > CONFIRM_FILES) return { confirm: plan };
        }
        return this.stepProvider(next);
    }

    requestBegin() {
        if (!this.permitted()) throw new Error('Tagging authorization changed');
        if (this.spend.over()) { this.changed('budget'); throw new Error(this.budgetNote()); }
        if (this.setupScope) { this.lastError = ''; this.setupScope.checkpointTo('tags:request'); this.setupRequest = true; }
    }
    requestEnd() {
        if (this.setupRequest && this.permitted() && !this.lastError) this.setupScope.checkpointTo('tags:ready');
        this.setupRequest = false; this.changed();
    }

    budgetNote() { return budgetNote(this.spend); }

    // What is still to tag with the AI connection and what it would cost: { pictures, sounds, tokens, usd, line }.
    async plan(keys, divisions, options = {}) {
        let pictures = 0;
        let sounds = 0;
        for (const c of await this.scopedCandidates(keys, divisions)) {
            if (this.tags.done(c.key, c.sig)) continue;
            if (listFor(withCategory(c.asset)) === 'visual') pictures += 1; else sounds += 1;
        }
        const model = (this.settings.get('aiModels') || {})[this.settings.get('aiProvider')] || '';
        const words = options.extraTags === undefined ? this.vocabNames() : ['visual', 'sound', 'music'].flatMap(l => labelsFor(l, extraWords(options.extraTags)));
        const est = estimate({ pictures, sounds }, { model, vocabWords: words.length, max: options.detail ? detailOf(options.detail).max : this.detail().max });
        return { pictures, sounds, tokens: est.tokens, usd: est.usd, price: usdLabel(est.usd), model, line: costLine({ pictures, sounds }, est), used: this.spend.used(), budget: this.spend.budget() };
    }

    // "Start" on the cost line.
    approve() { this.approved = true; return true; }

    async stepLocal(c) {
        if (!this.permitted()) return { waiting: 'setup' };
        this.inFlight.add(c.key);
        const lease = this.leaseFor(c, true);
        this.setupWaiting = 'waiting-for-model';
        try {
            const list = listFor(withCategory(c.asset));
            const labels = this.labels(c.asset);
            if (list === 'visual') {
                const jpeg = await this.picture(c);
                if (!jpeg) { this.fail(c, 'no picture', lease); return { skipped: c.key }; }
                return { job: { key: c.key, lease, list, labels, image: jpeg, pick: this.detail() } };
            }
            const music = list === 'music';
            const pcm = await this.localMedia.clip(c.file, { from: music ? 30 : 0 }).catch(() => null);
            if (!pcm) {
                // No ffmpeg: sounds wait (not marked as failed, so they're tagged once it's there).
                this.inFlight.delete(c.key);
                this.lastError = 'Sounds need ffmpeg (Settings → Downloads).';
                return this.stepVisualOnly();
            }
            return { job: { key: c.key, lease, list, labels, pcm, pick: this.detail() } };
        } catch (e) {
            this.fail(c, e.message, lease);
            return { skipped: c.key };
        }
    }

    // Without ffmpeg: go on with the pictures and videos.
    async stepVisualOnly() {
        const [next] = await this.pending(1, c => listFor(withCategory(c.asset)) === 'visual');
        if (!next) { this.setupWaiting = 'waiting-for-ffmpeg'; return { idle: true, ...(await this.progress()) }; }
        return this.stepLocal(next);
    }

    async stepProvider(c) {
        const scope = this.setupScope;
        let client;
        try { client = this.makeClient(); } catch (e) { this.changed('provider'); return { error: e.message }; }
        client.onUsage = u => this.spend.record(u);
        const list = listFor(withCategory(c.asset));
        const same = x => x.key !== c.key && listFor(withCategory(x.asset)) === list;
        const size = list === 'visual' ? IMAGE_BATCH : SOUND_BATCH;
        const batch = [c, ...(await this.pending(size - 1, same))];
        if (scope !== this.setupScope || !this.permitted()) return { waiting: 'setup' };
        const finish = this.log?.begin?.('ai', 'tagger.batch', { provider: client.conn.id, model: client.conn.model, batchCount: batch.length, kind: list });
        const leases = new Map(batch.map(b => { this.inFlight.add(b.key); return [b.key, this.leaseFor(b)]; }));
        // Leaving without sending: free the batch now instead of leaving it stuck until its lease expires.
        const release = () => { for (const [key, token] of leases) this.discardLease(key, token); return { waiting: 'setup' }; };
        try {
            if (list === 'music') for (const b of batch) await this.lookupMood(b);
            if (list === 'visual') {
                // Several small pictures per request; the word list goes once. Pictures that can't be read are marked failed.
                const items = [];
                for (const b of batch) {
                    const jpeg = await this.picture(b, SMALL_PX);
                    if (jpeg) items.push({ key: b.key, jpeg, title: b.asset.title, video: b.asset.kind === 'video' });
                    else this.fail(b, 'no picture', leases.get(b.key));
                }
                const got = this.usageSince(client);
                if (scope !== this.setupScope || !this.permitted()) return release();
                if (items.length) this.requestBegin();
                const out = items.length ? await client.tagImages(items, this.labels(c.asset), this.detail().max) : {};
                this.checkTokens(items.length, got);
                for (const it of items) this.save(it.key, out[it.key] || [], `ai:${client.conn.id}`, this.sigOf(it.key), leases.get(it.key));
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
                if (scope !== this.setupScope || !this.permitted()) return release();
                this.requestBegin();
                const out = await client.tagSounds(items, this.labels(c.asset), list === 'music', this.detail().max);
                for (const b of batch) this.save(b.key, out[b.key] || [], `ai:${client.conn.id}`, b.sig, leases.get(b.key));
            }
            this.lastError = '';
            return { tagged: batch.map(b => ({ key: b.key, tags: this.tags.shown(b.key) })) };
        } catch (e) {
            // A connection problem (bad key, server off) stops the run instead of failing every file.
            this.lastError = e.message || String(e);
            finish?.(e, { files: batch.length });
            for (const b of batch) this.inFlight.delete(b.key);
            if (scope === this.setupScope && this.setupScope) this.changed(this.setupRequest ? 'request-unknown' : 'provider');
            return { error: this.lastError };
        } finally { finish?.(); if (scope === this.setupScope) this.requestEnd(); }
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
    save(key, names, by, sig, lease) {
        if (!this.validLease(key, lease)) return this.tags.shown(key);
        this.inFlight.delete(key);
        this.leases.delete(key);
        const c = (this.list || this.setupCandidates || []).find(x => x.key === key);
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
        const result = this.tags.setAi(key, final, { by, sig: sig ?? this.sigOf(key) });
        this.changed(); return result;
    }

    // Music: ask the sites about the song (once per track, cached) and keep the moods they name for save().
    async lookupMood(c) {
        const scope = this.setupScope;
        if (!this.permitted() || !this.musicInfo || listFor(withCategory(c.asset)) !== 'music') return;
        try {
            const t = c.file ? await this.localMedia.tags(c.file).catch(() => null) : null;
            if (scope !== this.setupScope || !this.permitted()) return;
            const info = await this.musicInfo.lookup({
                artist: (t && (t.artist || t.album_artist)) || c.asset.artist || '',
                title: (t && t.title) || c.asset.title,
                album: (t && t.album) || c.asset.album || '',
            });
            const vocab = new Set(this.labels(c.asset).map(l => l.name.toLowerCase()));
            this.web.set(c.key, info ? moodsFromTags(info.tags, { max: 3, vocab }).moods : []);
        } catch { this.web.set(c.key, []); }
    }

    fail(c, why, lease) {
        if (!this.validLease(c.key, lease)) return;
        this.inFlight.delete(c.key);
        this.leases.delete(c.key);
        this.tags.setAi(c.key, [], { by: this.engine(), sig: c.sig, failed: why });
        this.changed();
    }

    sigOf(key) {
        const c = (this.list || this.setupCandidates || []).find(x => x.key === key);
        return c ? c.sig : '';
    }

    // The panel's model found these words with confidence p (0..1). With "Local first", an unsure
    // picture waits for a batch of IMAGE_BATCH and then goes to the AI connection; the rest is stored now.
    async saveLocal(key, names, p, lease) {
        if (this.saving) return { stale: true };
        this.saving = true;
        try { return await this.commitLocal(key, names, p, lease); } finally { this.saving = false; this.changed(); }
    }

    async commitLocal(key, names, p, lease) {
        if (!this.validLease(key, lease)) { this.discardLease(key, lease); return { stale: true }; }
        if (!Array.isArray(names) || names.length > 100 || names.some(n => typeof n !== 'string' || n.length > 200)) throw new Error('Invalid tag results');
        const c = (this.list || this.setupCandidates || []).find(x => x.key === key);
        const visual = c && listFor(withCategory(c.asset)) === 'visual';
        if (this.engine() !== 'hybrid' || !visual || typeof p !== 'number' || p >= SURE_P || this.spend.over()) {
            return { shown: this.save(key, names, 'local', undefined, lease) };
        }
        this.unsure.set(key, { names, lease });
        if (this.unsure.size >= IMAGE_BATCH) return this.flushUnsure();
        return { held: true };
    }

    // The unsure pictures go to the AI connection in one request. If it fails, the local words are kept.
    async flushUnsure() {
        const scope = this.setupScope;
        if (!this.permitted()) return { waiting: 'setup' };
        if (this.spend.over()) { this.changed('budget'); return { budget: true, error: this.budgetNote() }; }
        const held = [...this.unsure.entries()].filter(([key, result]) => this.validLease(key, result.lease));
        this.unsure.clear();
        let client;
        try { client = this.makeClient(); } catch (e) {
            if (this.setupScope) { this.changed('provider'); return { error: e.message }; }
            for (const [key, result] of held) this.save(key, result.names, 'local', undefined, result.lease);
            return { error: e.message };
        }
        const got = this.usageSince(client);
        const items = [];
        for (const [key] of held) {
            const c = (this.list || this.setupCandidates || []).find(x => x.key === key);
            const jpeg = c ? await this.picture(c, SMALL_PX).catch(() => null) : null;
            if (jpeg) items.push({ key, jpeg, title: c.asset.title, video: c.asset.kind === 'video', labels: this.labels(c.asset) });
        }
        let out = {};
        let error = '';
        const finish = this.log?.begin?.('ai', 'tagger.hybrid', { provider: client.conn.id, model: client.conn.model, batchCount: items.length });
        try {
            if (scope !== this.setupScope || !this.permitted()) return { waiting: 'setup' };
            if (items.length) {
                for (const [key] of held) if (this.leases.has(key)) this.leases.get(key).worker = false;
                this.requestBegin();
                out = await client.tagImages(items, items[0].labels, this.detail().max);
            }
            this.checkTokens(items.length, got);
            this.lastError = '';
        } catch (e) {
            error = this.lastError = e.message || String(e);
            if (scope === this.setupScope && this.setupScope) this.changed(this.setupRequest ? 'request-unknown' : 'provider');
            finish?.(e, { files: items.length });
        } finally { finish?.(); }
        const tagged = held.map(([key, { names: local, lease }]) => {
            const cloud = out[key] && out[key].length ? out[key] : null;
            if (!error || !this.setupScope) this.save(key, cloud || local, cloud ? `ai:${client.conn.id}` : 'local', undefined, lease);
            return { key, tags: this.tags.shown(key) };
        });
        if (scope === this.setupScope) this.requestEnd();
        return { tagged, ...(error ? { error } : {}) };
    }

    // The panel's model gave up on this one (the model failed to load is not this: that stops the run).
    failKey(key, why, lease) {
        if (!this.validLease(key, lease)) { this.discardLease(key, lease); return { stale: true }; }
        const c = (this.list || this.setupCandidates || []).find(x => x.key === key);
        if (c) this.fail(c, why, lease); else this.inFlight.delete(key);
    }

    release(key, lease) {
        if (!this.validLease(key, lease)) { this.discardLease(key, lease); return { stale: true }; }
        this.inFlight.delete(key); this.leases.delete(key);
        this.setupWaiting = 'waiting-for-model'; this.changed();
    }
}

// Sounds without a category count as sound effects, like everywhere else.
function withCategory(a) {
    return a.kind === 'audio' ? { ...a, category: isMusic(a) ? 'music' : 'sfx' } : a;
}

module.exports = { Tagger };
