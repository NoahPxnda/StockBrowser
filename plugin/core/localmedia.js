// Waveforms, loudness and thumbnails for files on disk (your folders, downloads), made outside
// the panel so scrolling stays smooth. Results are cached by path + size + date, in memory and
// in <cache>/local (appdirs.js), so each file is only looked at once.
const fs = require('fs');
const { writeFileAtomic, writeJsonAtomic } = require('./jsonfile');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');
const Loudness = require('../js/loudness');
const { peaksFromPng } = require('./pngwave');

const WAVE_BARS = 160;
const RATE = 8000;          // decoded at 8 kHz mono: plenty for a picture and a loudness guess
const MAX_SECONDS = 3600;   // longer files: the first hour (previews are at most 30 MB, about half an hour)

function fileSig(p) {
    const st = fs.statSync(p);
    return crypto.createHash('sha1').update(`${p.toLowerCase()}|${st.size}|${st.mtimeMs}`).digest('hex').slice(0, 20);
}

const MAX_BLOCKS = 1 << 21; // 8 MB: up to 4.4 minutes of sound is kept sample by sample

// Waveform and loudness of raw f32le mono sound, taken in as ffmpeg writes it.
function waveMeter() {
    const blocks = new Float32Array(MAX_BLOCKS); // loudest value of each run of `size` samples
    const loudness = Loudness.meter(RATE);
    let size = 1, count = 0, rest = null;
    return {
        push(data) {
            const buf = rest ? Buffer.concat([rest, data]) : data;
            const whole = buf.length - (buf.length % 4);
            rest = whole < buf.length ? Buffer.from(buf.subarray(whole)) : null; // a sample split across two chunks
            for (let at = 0; at < whole; at += 4) {
                const v = buf.readFloatLE(at);
                loudness.push(v);
                if (count === MAX_BLOCKS * size) { // full: join neighbours, each block now covers twice as much
                    for (let i = 0; i < MAX_BLOCKS / 2; i++) blocks[i] = Math.max(blocks[2 * i], blocks[2 * i + 1]);
                    blocks.fill(0, MAX_BLOCKS / 2);
                    size *= 2;
                }
                const i = Math.floor(count++ / size);
                const a = v < 0 ? -v : v;
                if (a > blocks[i]) blocks[i] = a;
            }
        },
        result: () => ({ count, peaks: peaksOf(blocks, size, count), gainDb: Loudness.gainFor(loudness.result()) }),
    };
}

// { count, peaks, gainDb } from ffmpeg's 8 kHz mono decode, without holding the file or the sound.
// input: a file path, or a Buffer (a site's preview) fed through stdin.
function decodeSmall(ffmpeg, input) {
    return new Promise((resolve, reject) => {
        const piped = Buffer.isBuffer(input);
        const p = track(spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-t', String(MAX_SECONDS), '-i', piped ? 'pipe:0' : input,
            '-vn', '-ac', '1', '-ar', String(RATE), '-f', 'f32le', '-'], { windowsHide: true }));
        const meter = waveMeter();
        let bytes = 0;
        p.stdout.on('data', d => {
            bytes += d.length;
            meter.push(d);
            p.stdout.pause(); // one turn for the rest of the app: chunks can arrive back to back for a second
            setImmediate(() => p.stdout.resume());
        });
        if (piped) { p.stdin.on('error', () => {}); p.stdin.end(input); }
        // Up to an hour of sound: a generous limit, but a hung decode must not hold its slot forever.
        exited(p, 120000).then(({ code, ok }) => {
            if (!ok || (code !== 0 && !bytes)) return reject(new Error('ffmpeg could not read the file'));
            resolve(meter.result());
        });
    });
}

// The 160 bars of a sound `count` samples long, from the loudest value of each block of `size` samples.
function peaksOf(blocks, size, count) {
    const out = new Array(WAVE_BARS).fill(0);
    if (!count) return out;
    const step = Math.max(1, Math.floor(count / WAVE_BARS));
    let max = 0;
    for (let b = 0; b < WAVE_BARS; b++) {
        let peak = 0;
        const end = Math.ceil(Math.min(count, (b + 1) * step) / size);
        for (let i = Math.floor(b * step / size); i < end; i++) if (blocks[i] > peak) peak = blocks[i];
        out[b] = peak;
        if (peak > max) max = peak;
    }
    return out.map(v => (max ? Math.round((v / max) * 255) : 0));
}

// A Map that forgets its oldest entries past its limit, so a long session over a big folder stays small.
class CappedMap extends Map {
    constructor(limit = 5000) {
        super();
        this.limit = limit;
    }

    set(key, value) {
        super.delete(key);
        super.set(key, value);
        while (this.size > this.limit) this.delete(this.keys().next().value);
        return this;
    }
}

class LocalMedia {
    constructor(settings, ffmpegPath, nativeImage = null) {
        this.settings = settings;
        this.ffmpegPath = ffmpegPath; // async () => path or throws
        this.nativeImage = nativeImage;
        this.waves = new CappedMap();
        this.jobs = new Map();
        // Every pass over your folders asks for every file, so these two must hold a whole library.
        this.sigMemo = new CappedMap(50000); // path -> file signature (cachedTags)
        this.tagMemo = new CappedMap(50000); // file signature -> tags read earlier (or null)
        this.audioHeaders = new CappedMap(); // measured input durations, keyed by the current file signature
        this.videoDurations = new CappedMap(); // any-stream durations (video), kept apart: they prove no audio stream
        this.fpsMemo = new CappedMap(50000); // file signature -> frame rate (0: read, has none)
    }

    cacheDir() {
        const d = path.join(require('./appdirs').cacheDir(this.settings), 'local');
        if (this.madeDir !== d) { fs.mkdirSync(d, { recursive: true }); this.madeDir = d; }
        return d;
    }

    // Same job asked twice (scrolling back and forth) shares one run; at most 3 run at once per pool.
    // Thumbnails have their own pool: they are quick and should never wait behind sound decoding.
    once(id, fn, pool = 'decode') {
        if (this.jobs.has(id)) return this.jobs.get(id);
        const p = this.slot(pool).then(release => fn().finally(release)).finally(() => this.jobs.delete(id));
        this.jobs.set(id, p);
        return p;
    }

    slot(pool = 'decode') {
        this.pools = this.pools || {};
        const q = this.pools[pool] ||= { running: 0, waiting: [] };
        return new Promise(res => {
            const go = () => { q.running++; res(() => { q.running--; const next = q.waiting.shift(); if (next) next(); }); };
            if (q.running < 3) go(); else q.waiting.push(go);
        });
    }

    // { peaks, gainDb } for an audio (or video) file, or null without ffmpeg.
    async wave(file) {
        const sig = fileSig(file);
        if (this.waves.has(sig)) return this.waves.get(sig);
        const disk = path.join(this.cacheDir(), `${sig}.wave.json`);
        try {
            const w = JSON.parse(fs.readFileSync(disk, 'utf8'));
            this.waves.set(sig, w);
            return w;
        } catch { /* not made yet */ }
        return this.once(`w${sig}`, async () => {
            let ff;
            try { ff = await this.ffmpegPath(); } catch { return null; }
            const { peaks, gainDb } = await decodeSmall(ff, file);
            const w = { peaks, gainDb };
            this.waves.set(sig, w);
            writeJsonAtomic(disk, w);
            return w;
        });
    }

    cached(sig) {
        if (this.waves.has(sig)) return this.waves.get(sig);
        try {
            const w = JSON.parse(fs.readFileSync(path.join(this.cacheDir(), `${sig}.wave.json`), 'utf8'));
            this.waves.set(sig, w);
            return w;
        } catch { return null; } // not made yet
    }

    keep(sig, w) {
        if (!w) return w;
        this.waves.set(sig, w);
        writeJsonAtomic(path.join(this.cacheDir(), `${sig}.wave.json`), w);
        return w;
    }

    // Same for a site's preview: getBytes() fetches it (only when not cached). Cached by key.
    // The download runs outside the 3-at-a-time limit; only the decoding waits for a turn.
    previewSig(key) {
        return crypto.createHash('sha1').update(`preview|${key}`).digest('hex').slice(0, 20);
    }

    async previewWave(key, getBytes) {
        const sig = this.previewSig(key);
        const have = this.cached(sig);
        if (have) return have;
        if (this.jobs.has(sig)) return this.jobs.get(sig);
        const p = (async () => {
            let ff;
            try { ff = await this.ffmpegPath(); } catch { return null; }
            const bytes = await getBytes();
            if (!bytes) return null;
            const { count, peaks, gainDb } = await this.slot().then(release => decodeSmall(ff, bytes).finally(release));
            if (!count) return null;
            return this.keep(sig, { peaks, gainDb });
        })().finally(() => this.jobs.delete(sig));
        this.jobs.set(sig, p);
        return p;
    }

    // A card's preview level: a measurement of the site's preview that already exists is reused
    // (it is the same sound the player uses); only without one does a file already on disk read
    // its own waveform, and only without either is the preview fetched.
    cardWave(key, localFile, getBytes) {
        const have = this.cached(this.previewSig(key));
        if (have) return have;
        if (localFile && fs.existsSync(localFile)) return this.wave(localFile);
        return this.previewWave(key, getBytes);
    }

    // Only the picture, from the site's own waveform image (a few KB): { peaks, gainDb: null }.
    // The loudness is measured from the audio when the sound is actually played.
    async imageWave(key, getPng) {
        const sig = crypto.createHash('sha1').update(`image|${key}`).digest('hex').slice(0, 20);
        const have = this.cached(sig);
        if (have) return have;
        const png = await getPng();
        const peaks = png && peaksFromPng(png, WAVE_BARS);
        return peaks ? this.keep(sig, { peaks, gainDb: null }) : null;
    }

    // The picture thumb() or embeddedCover() saved earlier, without making one: a path, null (known to have none)
    // or undefined (not looked at yet).
    saved(file, cover = false) {
        let out;
        try { out = path.join(this.cacheDir(), `${fileSig(file)}${cover ? '.cover' : ''}.jpg`); } catch { return null; }
        return fs.existsSync(out) ? out : cover && fs.existsSync(`${out}.none`) ? null : undefined;
    }

    // A small JPEG for an image or video, or null. Uses Windows' thumbnail maker first
    // (fast, also knows video frames), ffmpeg as a fallback.
    async thumb(file, kind, { spawnFn = spawn } = {}) {
        const sig = fileSig(file);
        const out = path.join(this.cacheDir(), `${sig}.jpg`);
        if (fs.existsSync(out)) return out;
        return this.once(`t${sig}`, async () => {
            if (this.nativeImage && this.nativeImage.createThumbnailFromPath) {
                try {
                    let timer;
                    // Windows' thumbnail maker can hang on a broken file; ffmpeg gets its turn instead.
                    const img = await Promise.race([this.nativeImage.createThumbnailFromPath(file, { width: 480, height: 480 }),
                        new Promise((_, no) => { timer = setTimeout(() => no(new Error('timeout')), 10000); })]).finally(() => clearTimeout(timer));
                    if (img && !img.isEmpty()) { writeFileAtomic(out, img.toJPEG(82)); return out; }
                } catch { /* fall back to ffmpeg */ }
            }
            let ff;
            try { ff = await this.ffmpegPath(); } catch { return null; }
            const args = ['-hide_banner', '-loglevel', 'error', '-y'];
            if (kind === 'video') args.push('-ss', '1');
            const part = `${out}.part.jpg`;
            args.push('-i', file, '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', part);
            const r = await exited(track(spawnFn(ff, args, { windowsHide: true })), 20000);
            return keepPart(part, out, r) ? out : null;
        }, 'thumb');
    }

    // One small picture of a video at `at` seconds, as a data: URL that is never saved; null when it can't be made.
    async frame(file, at) {
        let ff;
        try { ff = await this.ffmpegPath(); } catch { return null; }
        const release = await this.slot('thumb');
        try {
            const p = track(spawn(ff, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', String(Math.max(0, at)), '-i', file, '-frames:v', '1', '-vf', 'scale=320:-2', '-q:v', '5', '-f', 'mjpeg', '-'], { windowsHide: true }));
            const chunks = [];
            p.stdout.on('data', c => chunks.push(c));
            p.stderr.resume();
            const r = await exited(p, 15000);
            return r.ok && r.code === 0 && chunks.length ? `data:image/jpeg;base64,${Buffer.concat(chunks).toString('base64')}` : null;
        } finally { release(); }
    }

    // Cached header length for the file as it is now, or 0; never probes.
    measuredDuration(file) {
        try { return this.audioHeaders.get(fileSig(file))?.duration || 0; } catch { return 0; }
    }

    // Length of any media file (a video needs no audio stream), in seconds or null.
    async probeDuration(file) {
        return (await this.inspectAudio(file, { anyStream: true })).duration || null;
    }

    // Input-header evidence only; a failed read is unavailable evidence, not a corrupt-file verdict.
    async inspectAudio(file, { signal, spawnFn = spawn, anyStream = false } = {}) {
        if (signal?.aborted) return { state: 'unavailable', reason: 'cancelled' };
        let sig;
        try {
            sig = fileSig(file);
            if (this.audioHeaders.has(sig)) return { ...this.audioHeaders.get(sig) };
            if (anyStream && this.videoDurations.has(sig)) return { ...this.videoDurations.get(sig) };
        } catch { return { state: 'unavailable', reason: 'unavailable' }; }
        if (signal?.aborted) return { state: 'unavailable', reason: 'cancelled' };
        const result = await new Promise(resolve => {
            let child;
            const chunks = [];
            let bytes = 0, finished = false;
            const finish = (result, kill = false) => {
                if (finished) return;
                finished = true;
                clearTimeout(timer);
                signal?.removeEventListener('abort', abort);
                if (kill) { try { child?.kill(); } catch { /* already exited */ } }
                resolve(result);
            };
            const abort = () => finish({ state: 'unavailable', reason: 'cancelled' }, true);
            const timer = setTimeout(() => finish({ state: 'unavailable', reason: 'timeout' }, true), 10000);
            signal?.addEventListener('abort', abort, { once: true });
            Promise.resolve().then(() => this.ffmpegPath()).then(ff => {
                if (finished) return;
                child = track(spawnFn(ff, ['-hide_banner', '-nostdin', '-i', file, ...(anyStream ? [] : ['-map', '0:a:0']), '-t', '0', '-f', 'null', '-'], { windowsHide: true }));
                child.stdout.resume();
                child.stderr.on('data', chunk => {
                    if (finished) return;
                    bytes += chunk.length;
                    if (bytes > 64 * 1024) finish({ state: 'unavailable', reason: 'too-large' }, true);
                    else chunks.push(Buffer.from(chunk));
                });
                child.on('error', () => finish({ state: 'unavailable', reason: 'process' }, true));
                child.on('close', code => {
                    const text = Buffer.concat(chunks).toString('utf8').split(/\r?\n(?:Output #|Stream mapping:)/)[0];
                    const match = /(?:^|\n)Input #0,[\s\S]*?\n {2}Duration: (\d{1,6}):([0-5]\d):([0-5]\d(?:\.\d+)?),/.exec(text);
                    const duration = match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : 0;
                    finish(code === 0 && duration > 0 && Number.isFinite(duration)
                        ? { state: 'measured', duration } : { state: 'unavailable', reason: 'header' });
                });
            }).catch(() => finish({ state: 'unavailable', reason: 'process' }, true));
            if (signal?.aborted) abort();
        });
        if (result.state === 'measured') {
            try { if (fileSig(file) !== sig) return { state: 'unavailable', reason: 'changed' }; }
            catch { return { state: 'unavailable', reason: 'changed' }; }
            if (!anyStream) this.audioHeaders.set(sig, result); // the cache is evidence of an audio stream
            else if (!/^(\\\\|\/\/)/.test(file)) this.videoDurations.set(sig, result); // shortcut: a network path may change without its size or date moving, so it is probed every time
        }
        return { ...result };
    }

    // A file's tags ({ title, artist, album, album_artist, track, disc, ... }, lower-case names),
    // or null without ffmpeg.
    async tags(file) {
        const sig = fileSig(file);
        this.loadTagIndex();
        if (this.tagMemo.get(sig)) return this.tagMemo.get(sig);
        const legacy = this.readLegacyTags(sig);
        if (legacy) return legacy;
        return this.once(`g${sig}`, async () => {
            let ff;
            try { ff = await this.ffmpegPath(); } catch { return null; }
            const chunks = [];
            const p = track(spawn(ff, ['-hide_banner', '-loglevel', 'error', '-i', file, '-f', 'ffmetadata', '-'], { windowsHide: true }));
            p.stdout.on('data', d => chunks.push(d));
            const r = await exited(p, 20000);
            if (r.timedOut || r.stopped) return null; // half-read tags are not remembered; asked again later
            const t = parseMetadata(r.error ? '' : Buffer.concat(chunks).toString('utf8'));
            this.learnTags(sig, t);
            return t;
        });
    }

    // All read tags live in one file (tags-index.json), loaded once: one read per start, not one per sound.
    loadTagIndex() {
        if (this.tagIndexLoaded) return;
        this.tagIndexLoaded = true;
        try {
            for (const [sig, t] of Object.entries(JSON.parse(fs.readFileSync(path.join(this.cacheDir(), 'tags-index.json'), 'utf8')))) {
                if (t && !this.tagMemo.get(sig)) this.tagMemo.set(sig, t);
            }
        } catch { /* none yet, or unreadable: start empty */ }
    }

    // Older caches kept one <sig>.tags.json per sound; a hit moves into the combined file.
    readLegacyTags(sig) {
        let t = null;
        try { t = JSON.parse(fs.readFileSync(path.join(this.cacheDir(), `${sig}.tags.json`), 'utf8')); } catch { /* not read yet */ }
        if (t) this.learnTags(sig, t);
        return t;
    }

    learnTags(sig, t) {
        this.tagMemo.set(sig, t);
        if (!t) return;
        this.tagsDirty = true;
        clearTimeout(this.tagTimer);
        this.tagTimer = setTimeout(() => this.flushTags(), 2000);
        this.tagTimer.unref?.();
    }

    // Writes the combined tags file now (also called when the app quits).
    flushTags() {
        clearTimeout(this.tagTimer);
        if (!this.tagsDirty) return;
        this.tagsDirty = false;
        const all = {};
        for (const [sig, t] of this.tagMemo) if (t) all[sig] = t;
        const file = path.join(this.cacheDir(), 'tags-index.json');
        try { writeJsonAtomic(file, all); } catch { this.tagsDirty = true; }
    }

    // The tags if they were read before (no ffmpeg run, no waiting), else null.
    cachedTags(file) {
        let sig;
        // shortcut: one stat per path per session; an edited file keeps its tags until restart
        sig = this.sigMemo.get(file);
        if (!sig) { try { sig = fileSig(file); } catch { return null; } this.sigMemo.set(file, sig); }
        this.loadTagIndex();
        if (this.tagMemo.has(sig)) return this.tagMemo.get(sig);
        const t = this.readLegacyTags(sig);
        if (!t) this.tagMemo.set(sig, null);
        return t;
    }

    // Frame rates, one file for all (fps-index.json), so each video is read once.
    loadFpsIndex() {
        if (this.fpsLoaded) return;
        this.fpsLoaded = true;
        try {
            for (const [sig, fps] of Object.entries(JSON.parse(fs.readFileSync(path.join(this.cacheDir(), 'fps-index.json'), 'utf8')))) {
                if (typeof fps === 'number') this.fpsMemo.set(sig, fps);
            }
        } catch { /* none yet, or unreadable: start empty */ }
    }

    // The stored rate (0 = read, has none), or null when not read yet.
    cachedFps(file, useMemo = false) {
        // Only bulk rendering reuses signatures. Each background pass checks for replacements.
        let sig = useMemo && this.sigMemo.get(file);
        if (!sig) {
            try { sig = fileSig(file); }
            catch { this.sigMemo.delete(file); return null; }
            this.sigMemo.set(file, sig);
        }
        this.loadFpsIndex();
        return this.fpsMemo.get(sig) ?? null;
    }

    // Asks ffmpeg for one file's rate and stores it; null (stored nothing) when it could not look.
    async readFps(file, { spawnFn = spawn } = {}) {
        let sig, ff;
        try { sig = fileSig(file); ff = await this.ffmpegPath(); } catch { return null; }
        const chunks = [];
        let size = 0;
        // No output file is given, so ffmpeg ends with code 1: it only prints what the file holds.
        const p = track(spawnFn(ff, ['-hide_banner', '-nostdin', '-i', file], { windowsHide: true }));
        try { os.setPriority(p.pid, os.constants.priority.PRIORITY_LOW); } catch { /* normal priority then */ }
        p.stderr.on('data', d => { if (size < 65536) { chunks.push(d); size += d.length; } });
        const r = await exited(p, 10000);
        const text = Buffer.concat(chunks).toString('utf8');
        if (!r.ok || !/Input #0|Invalid data/.test(text)) return null;
        const fps = parseFps(text);
        try { if (fileSig(file) !== sig) return null; } catch { return null; }
        this.loadFpsIndex();
        this.sigMemo.set(file, sig);
        this.fpsMemo.set(sig, fps);
        this.fpsDirty = true;
        // Not restarted by later reads: a long pass would otherwise never save.
        this.fpsTimer ||= setTimeout(() => this.flushFps(), 2000);
        this.fpsTimer.unref?.();
        return fps;
    }

    flushFps() {
        clearTimeout(this.fpsTimer);
        this.fpsTimer = null;
        if (!this.fpsDirty) return;
        this.fpsDirty = false;
        try { writeJsonAtomic(path.join(this.cacheDir(), 'fps-index.json'), Object.fromEntries(this.fpsMemo)); } catch { this.fpsDirty = true; }
    }

    // The picture inside a music file (album cover) as a small JPEG, or null.
    async embeddedCover(file, { spawnFn = spawn } = {}) {
        const sig = fileSig(file);
        const out = path.join(this.cacheDir(), `${sig}.cover.jpg`);
        const none = `${out}.none`;
        if (fs.existsSync(out)) return out;
        if (fs.existsSync(none)) return null;
        return this.once(`c${sig}`, async () => {
            let ff;
            try { ff = await this.ffmpegPath(); } catch { return null; }
            const part = `${out}.part.jpg`;
            const args = ['-hide_banner', '-loglevel', 'error', '-y', '-i', file, '-map', '0:v:0', '-frames:v', '1', '-vf', 'scale=480:-2', '-q:v', '4', part];
            const r = await exited(track(spawnFn(ff, args, { windowsHide: true })), 20000);
            if (keepPart(part, out, r)) return out;
            // Only an ffmpeg that ran to its end may say "no cover"; a killed or stuck one tries again next time.
            if (r.ok) fs.writeFileSync(none, '');
            return null;
        });
    }
}

// The frame rate in ffmpeg's listing of a file, or 0. ffmpeg rounds to two decimals and marks count
// in frames, so NTSC rates get their exact value back (23.98 -> 24000/1001).
function parseFps(text) {
    const line = String(text).split('\n').find(l => /Stream #.*Video:/.test(l) && !l.includes('(attached pic)'));
    const rate = Number(line?.match(/, ([\d.]+) fps\b/)?.[1]) || 0;
    const ntsc = Math.round(rate) * 1000 / 1001;
    return rate >= 23 && Math.abs(rate - ntsc) < 0.006 ? ntsc : rate;
}

// ffmpeg's ";FFMETADATA1" text: key=value lines, \ escapes "=", ";", "#", "\" and line ends.
function parseMetadata(text) {
    const out = {};
    const lines = String(text).replace(/\\\r?\n/g, '\u0000').split(/\r?\n/);
    for (const line of lines) {
        if (!line || line[0] === ';' || line[0] === '#' || line[0] === '[') continue;
        const m = /^((?:\\.|[^=\\])+)=(.*)$/.exec(line);
        if (!m) continue;
        const un = s => s.replace(/\\(.)/g, '$1').replace(/\u0000/g, '\n').trim();
        const key = un(m[1]).toLowerCase();
        if (!(key in out)) out[key] = un(m[2]);
    }
    return out;
}

// Running ffmpeg children, killed on quit.
const running = new Set();
function track(p) { running.add(p); p.on('close', () => running.delete(p)); return p; }
function killAll() { for (const p of running) { p.stopped = true; p.kill(); } running.clear(); }

// Waits for a child to end, killing it after `ms` so a hung file cannot hold a pool slot forever.
// ok: it ran to its own end (not timed out, not stopped by killAll, started fine).
function exited(p, ms) {
    return new Promise(resolve => {
        let error = false;
        const timer = setTimeout(() => { p.timedOut = true; try { p.kill(); } catch { /* already gone */ } }, ms);
        const done = code => {
            clearTimeout(timer);
            const timedOut = !!p.timedOut, stopped = !!p.stopped;
            resolve({ code, timedOut, stopped, error, ok: !error && !timedOut && !stopped && code !== null });
        };
        p.on('error', () => { error = true; done(null); });
        p.on('close', done);
    });
}

// ffmpeg writes beside the cache file; only a clean exit with a non-empty picture takes the real name.
function keepPart(part, out, r) {
    try { if (r.ok && r.code === 0 && fs.statSync(part).size > 0) { fs.renameSync(part, out); return true; } } catch { /* nothing written */ }
    try { fs.unlinkSync(part); } catch { /* nothing to remove */ }
    return false;
}

module.exports = { killAll, LocalMedia, waveMeter, parseMetadata, parseFps, WAVE_BARS };
