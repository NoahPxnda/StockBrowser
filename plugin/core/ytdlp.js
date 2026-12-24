// Runs yt-dlp for YouTube downloads. Formats are picked for Resolve: H.264 video and
// AAC audio in MP4 where YouTube has them, so clips open without converting.
const { execFile, spawn } = require('child_process');
const timers = require('node:timers/promises');
const fs = require('fs');
const path = require('path');
const { cancelledError, throwIfCancelled } = require('./cancel');
const { readJson, writeFileAtomic, writeJsonAtomic } = require('./jsonfile');
const { appDir, denoBin } = require('./ytdlpinstall');
const { safeName } = require('./playlist');

// Hover previews: the sound, or a small MP4 the panel can play directly (format 18 = 360p with sound;
// otherwise a small video-only one, hover previews are muted anyway). Never a streaming playlist.
const STREAM_FORMAT = {
    // 250/249: Opus at about 70/50 kbps, plenty for a preview, half the download of the usual M4A,
    // so even hour-long mixes stay under the preview size cap.
    audio: '250[protocol=https]/249[protocol=https]/ba[ext=m4a][protocol=https]/ba[protocol=https]/b[protocol=https]',
    video: '18/bv*[height<=360][ext=mp4][protocol=https]/wv*[ext=mp4][protocol=https]',
};
const STREAM_BATCH = 3; // per yt-dlp run (it looks them up one after another)
const STREAM_RUNS = 3; // yt-dlp runs at a time
// After YouTube's "confirm you're not a bot" reply, YouTube yt-dlp runs stop for a while (each one
// more would only make it worse). Downloads still try, until one of them gets that reply too.
// A new reply soon after a pause ends makes the next pause longer.
const BOT_PAUSES_MS = [5, 15, 30, 60].map(m => m * 60000);
const QUIET_MS = 60 * 60000; // this long without a bot reply starts over at the shortest pause
// Lookups fetched ahead (not hovers or downloads) wait when this many YouTube extractions ran in the window.
const AHEAD_BUDGET = 15;
const BUDGET_WINDOW_MS = 10 * 60000;
const MISS_MS = 15 * 60000; // a lookup that found nothing isn't repeated for this long
// yt-dlp got no answer (network down, server error, killed for time): not a miss.
const NO_ANSWER = /timed? ?out|getaddrinfo|urlopen error|TransportError|Failed to resolve|Temporary failure in name|ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|Remote end closed|Connection (?:reset|refused|aborted)|Network is unreachable|HTTP Error (?:429|5\d\d)|^spawn /im;
// A download with no output for this long is stuck: killed, so it can't hold a slot forever.
const STALL_MS = 3 * 60 * 1000;
const BOT_CHECK = /confirm you(?:.re| are) not a bot/i;
function pausedMessage(until) {
    const at = new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return `Paused: YouTube asked for a bot check. Try again after ${at}.`;
}

// A bare 11-character video ID, or a youtube.com / youtu.be link.
function isYouTubeLink(link) {
    return /^[\w-]{11}$/.test(link) || /^https?:\/\/(?:[\w-]+\.)*(?:youtube\.com|youtu\.be)(?:[/:?#]|$)/i.test(link);
}

// Video height limits from the "Video quality" setting. -S res: uses the smaller side, so
// vertical Shorts count the same way as everywhere else in the panel.
const RES = { sd: 480, '720p': 720, '1080p': 1080, '1440p': 1440, '4k': 2160, best: 99999 };

// yt-dlp.exe starts helpers (its own unpacked copy, ffmpeg) that keep downloading and hold the pipes
// open when only the parent is killed, so Cancel would seem to do nothing. Windows: kill the whole tree.
function killTree(p) {
    try {
        if (process.platform === 'win32' && p.pid) spawn('taskkill', ['/pid', String(p.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }).on('error', () => {});
        p.kill('SIGKILL');
    } catch { /* gone */ }
}

// execFile's own timeout kills only the parent, which leaves the helpers holding the pipes: time out by killing the tree.
function execTree(bin, args, { timeout, ...options }, done) {
    let timer;
    const child = execFile(bin, args, { ...options, killSignal: 'SIGKILL' }, (...result) => { clearTimeout(timer); done(...result); });
    if (timeout) timer = setTimeout(() => { child.timedOut = true; killTree(child); }, timeout);
    return child;
}

function candidates(custom) {
    const list = [];
    if (custom) list.push(custom);
    list.push('yt-dlp');
    if (process.env.LOCALAPPDATA) list.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe'));
    list.push(path.join(appDir(), 'yt-dlp', 'yt-dlp.exe')); // the folder build installed from the app (starts faster)
    list.push(path.join(appDir(), 'yt-dlp.exe')); // older single-file copy
    return list;
}

// The imported cookies.txt, kept beside the app's tools. Never exported, logged or backed up.
const cookiesFile = () => path.join(path.dirname(appDir()), 'cookies.txt');

// Copies a cookies.txt the user picked. Only the Netscape format yt-dlp reads, at most 5 MB.
function saveCookies(from) {
    if (fs.statSync(from).size > 5 * 1024 * 1024) throw new Error('That file is too large to be a cookies.txt.');
    const text = fs.readFileSync(from, 'utf8').replace(/^\uFEFF/, '');
    if (!/^# (?:Netscape )?HTTP Cookie File/.test(text)) throw new Error('That is not a cookies.txt file in Netscape format.');
    fs.mkdirSync(path.dirname(cookiesFile()), { recursive: true });
    writeFileAtomic(cookiesFile(), text);
}

// The Deno yt-dlp should use: a copy it wouldn't find by itself (the app's, or winget's before a new sign-in
// updates PATH), 'path' when `deno` runs as is, or null.
async function findRuntime() {
    const own = [denoBin(appDir()), process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'deno.exe')]
        .find(p => p && fs.existsSync(p));
    if (own) return own;
    return new Promise(res => execTree('deno', ['--version'], { windowsHide: true, timeout: 20000 }, e => res(e ? null : 'path')));
}

// What a download should be: { mode: 'av' | 'video' | 'audio', quality, audioFormat, section: { start, end } | null,
// cover: embed the thumbnail as the file's cover/thumbnail (MP3, M4A, MP4; WAV can't hold one) }
// -> the yt-dlp arguments (without the URL and output).
function formatArgs({ mode, quality, audioFormat, section, cover = false }) {
    const args = [];
    if (mode === 'audio') {
        args.push('-f', 'ba/b', '-x', '--audio-format', audioFormat === 'wav' ? 'wav' : 'mp3', '--audio-quality', '0');
    } else {
        const res = RES[quality] || 1080;
        args.push('-f', mode === 'video' ? 'bv*/b' : 'bv*+ba/b', '-S', `res:${res},vcodec:h264,acodec:aac,ext:mp4:m4a`);
        args.push(mode === 'video' ? '--remux-video' : '--merge-output-format', 'mp4');
    }
    if (section) args.push('--download-sections', `*${section.start}-${section.end}`, '--force-keyframes-at-cuts');
    // Title/artist too. In MP4 the cover is stored as metadata, not as an extra video track.
    // No chapters: in an MP4 they'd be an extra (subtitle-like) track in Resolve.
    if (cover && !(mode === 'audio' && audioFormat === 'wav')) args.push('--embed-thumbnail', '--convert-thumbnails', 'jpg', '--embed-metadata', '--no-embed-chapters', '--no-embed-info-json');
    return args;
}

// A link yt-dlp should fetch: a YouTube video ID, or any page URL it knows (Vimeo, TikTok, ...).
function linkFor(idOrUrl) {
    return /^https?:\/\//i.test(idOrUrl) ? idOrUrl : `https://www.youtube.com/watch?v=${idOrUrl}`;
}

// Hundredths: a mark moved by less than a second is still another cut.
const cutTime = n => Math.round(n * 100) / 100;

// A label for the library: which version of the clip this file is (av-1080p, audio-mp3, ... plus the section).
function qualityLabel(opts) {
    const base = opts.mode === 'audio' ? `audio-${opts.audioFormat === 'wav' ? 'wav' : 'mp3'}` : `${opts.mode}-${opts.quality || '1080p'}`;
    return opts.section ? `${base}@${cutTime(opts.section.start)}-${cutTime(opts.section.end)}` : base;
}

// YouTube changed something on their side; a newer yt-dlp usually fixes it.
// cookies: whether Site cookies are on; left out for runs that never send them.
function explain(stderr, { cookies } = {}) {
    const s = String(stderr);
    const signIn = cookies
        ? "Your site cookies didn't work. They may be out of date: import fresh ones in Settings > Downloads."
        : 'This one needs a signed-in browser. Turn on Site cookies in Settings > Downloads.';
    // yt-dlp names the site in its errors: "ERROR: [soundcloud] 293: ..."
    const ex = (/ERROR:\s*\[([\w:]+)\]/.exec(s) || [])[1] || 'youtube';
    const site = /^youtube/i.test(ex) ? 'YouTube' : ex.charAt(0).toUpperCase() + ex.slice(1);
    if (BOT_CHECK.test(s)) {
        const advice = cookies === undefined ? 'Try again later.' : cookies
            ? 'Try again later or check Site cookies in Settings > Downloads.'
            : 'Try again later or use Site cookies in Settings > Downloads to sign in.';
        return { message: `${site} requested a bot check. ${advice}`, update: false };
    }
    if (site !== 'YouTube' && /Requested format is not available/i.test(s)) return { message: `${site} doesn't offer this one for download.`, update: false };
    if (/HTTP Error 403|nsig|signature|Unable to extract|Requested format is not available|precondition/i.test(s)) return { message: `${site} changed something and yt-dlp can't download right now. Updating yt-dlp usually fixes it.`, update: true };
    if (/Private video|Video unavailable|removed/i.test(s)) return { message: 'This video is private or no longer available.', update: false };
    if (/could not find firefox cookies database|failed to load cookies|cookies file/i.test(s)) return { message: "Couldn't read the site cookies. Check Settings > Downloads.", update: false };
    if (/sign in to confirm your age|only works when logged-in|only available for (?:logged-in|registered) users|login required|--cookies|account credentials/i.test(s)) return { message: signIn, update: false };
    if (/ffmpeg/i.test(s) && /not found|not installed/i.test(s)) return { message: 'This download needs ffmpeg (for joining video and audio). Install it with: winget install ffmpeg', update: false };
    const last = s.trim().split('\n').filter(l => /ERROR/.test(l)).pop() || s.trim().split('\n').pop() || 'yt-dlp failed.';
    return { message: last.replace(/^ERROR:\s*/, ''), update: false };
}

function toolFailure(text) {
    const value = String(text || '').slice(0, 16000);
    return /unauthorized|forbidden|sign.?in|authentication|login required/i.test(value) ? 'authentication'
        : /429|rate.limit|too many requests/i.test(value) ? 'rate-limit'
        : /timed? ?out|network|connection|ENOTFOUND|ECONN/i.test(value) ? 'network'
        : /decode|invalid data|invalid.+codec|unsupported codec/i.test(value) ? 'decode' : 'tool-failure';
}

function exitDetail(error, text, cancelled = false) {
    return { ...(typeof error?.code === 'number' ? { exitCode: error.code } : {}),
        ...(/^SIG(?:ABRT|ALRM|BUS|FPE|HUP|ILL|INT|KILL|PIPE|QUIT|SEGV|TERM|TRAP|XCPU|XFSZ)$/.test(error?.signal) ? { signal: error.signal } : {}),
        timeout: !!error?.killed && error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && !cancelled, cancelled,
        ...(error ? { errorExcerpt: toolFailure(text || error.message) } : {}) };
}

function versionDetail(version) {
    return typeof version === 'string' && /^\d{4}\.\d{2}\.\d{2}(?:\.\d+)?$/.test(version) ? { version } : {};
}

class YtDlp {
    constructor(settings, ffmpegPath = async () => null, log = null) {
        this.settings = settings;
        this.log = log;
        this.ffmpegPath = ffmpegPath;
        this.bin = null;
        // yt-dlp runs this session, by what for: { lookup, download, info, other }.
        this.calls = { lookup: 0, download: 0, info: 0, other: 0 };
        this.children = new Set(); // yt-dlp processes running now
        this.cancelledChildren = new WeakSet();
        this.pausedUntil = 0;
        this.pauseLevel = 0;
        this.downloadsPausedUntil = 0; // set when a download itself got the bot check
        this.recent = []; // times of YouTube extractions, for the budget
        this.misses = new Map(); // "kind|link" -> { until, message }
        this.now = () => Date.now(); // the tests move this
        this.onBotCheck = null; // (until ms) => void, once per pause
    }

    // Runs yt-dlp to the end: [stdout, stderr]. Never rejects; a timeout kills it.
    run(bin, args, { what = 'other', timeout = 120000, maxBuffer = 16 * 1024 * 1024, queueMs, batchCount, onLine } = {}) {
        this.calls[what] = (this.calls[what] || 0) + 1;
        const phase = ['lookup', 'download', 'info', 'other'].includes(what) ? what : 'other';
        const finish = this.log?.begin?.('tool', 'ytdlp.run', { tool: 'ytdlp', phase, ...versionDetail(this.version),
            ...(Number.isFinite(queueMs) && queueMs >= 0 ? { queueMs } : {}),
            ...(Number.isSafeInteger(batchCount) && batchCount > 0 ? { batchCount } : {}) });
        return new Promise(res => {
            try {
                const child = execTree(bin, args, { windowsHide: true, timeout, maxBuffer }, (e, so, se) => {
                    this.children.delete(child);
                    finish?.(e, { ...exitDetail(e, se, this.cancelledChildren.has(child)), ...(!e ? { exitCode: 0 } : {}) });
                    res([String(so || ''), `${child.timedOut ? 'yt-dlp timed out\n' : ''}${se || (e && e.message) || ''}`]);
                });
                this.children.add(child);
                if (onLine && child.stdout) {
                    let buf = '';
                    child.stdout.on('data', d => {
                        buf += d;
                        const lines = buf.split(/\r?\n/);
                        buf = lines.pop();
                        for (const l of lines) { try { onLine(l); } catch { /* the full output is still parsed at the end */ } }
                    });
                }
            } catch (error) { finish?.(error, exitDetail(error)); throw error; }
        });
    }

    // How busy yt-dlp is right now (for the long-run check).
    activity() {
        return { calls: { ...this.calls }, running: this.children.size, waiting: (this.pending || []).length, lookupsRunning: this.running || 0, paused: this.paused(), pausedUntil: this.pausedUntil, pauseLevel: this.pauseLevel, windowCount: this.windowCount() };
    }

    killAll() {
        for (const c of this.children) { this.cancelledChildren.add(c); killTree(c); }
        this.children.clear();
    }

    paused() { return this.now() < this.pausedUntil; }

    // Kept across restarts, so quitting the panel doesn't end a pause.
    usePauseFile(file) {
        this.pauseFile = file;
        let v = null;
        try { v = readJson(file, null); } catch { /* unreadable pause file: start unpaused */ }
        if (v && Number.isFinite(v.until)) {
            this.pausedUntil = v.until;
            this.pauseLevel = Math.max(0, Math.min(BOT_PAUSES_MS.length - 1, Number(v.level) || 0));
        }
    }

    savePause() {
        if (!this.pauseFile) return;
        try {
            fs.mkdirSync(path.dirname(this.pauseFile), { recursive: true });
            writeJsonAtomic(this.pauseFile, { until: this.pausedUntil, level: this.pauseLevel });
        } catch { /* only a safeguard */ }
    }

    // YouTube extractions in the budget window (also drops the old ones).
    windowCount() {
        const from = this.now() - BUDGET_WINDOW_MS;
        this.recent = this.recent.filter(t => t > from);
        return this.recent.length;
    }

    spend(n) { for (let i = 0; i < n; i++) this.recent.push(this.now()); }

    // YouTube answered with its bot check (from any run): pause YouTube runs, tell the panel.
    // A reply while already paused changes nothing.
    noteBotCheck(text) {
        if (!BOT_CHECK.test(String(text || ''))) return false;
        if (this.paused()) return true;
        const now = this.now();
        const again = this.pausedUntil > 0 && now - this.pausedUntil <= QUIET_MS;
        this.pauseLevel = again ? Math.min(this.pauseLevel + 1, BOT_PAUSES_MS.length - 1) : 0;
        this.pausedUntil = now + BOT_PAUSES_MS[this.pauseLevel];
        this.savePause();
        this.dropQueuedStreams(pausedMessage(this.pausedUntil), true);
        if (this.onBotCheck) this.onBotCheck(this.pausedUntil);
        return true;
    }

    // Check before discovery and again after waiting, in case another run hit a challenge.
    guardYouTube(link, download = false) {
        if (!isYouTubeLink(link)) return;
        if (download ? this.now() < this.downloadsPausedUntil : this.paused()) throw Object.assign(new Error(pausedMessage(this.pausedUntil)), { botCheck: true });
    }

    // Separate yt-dlp processes cannot share its built-in sleep between videos.
    async paceYouTube(link, signal, download = false) {
        if (!isYouTubeLink(link)) return;
        for (;;) {
            throwIfCancelled(signal);
            this.guardYouTube(link, download);
            const remaining = (this.nextYouTubeStart || 0) - this.now();
            if (remaining <= 0) break;
            try { await timers.setTimeout(remaining, undefined, { signal: signal || undefined }); }
            catch (err) { throwIfCancelled(signal); throw err; }
        }
        this.nextYouTubeStart = this.now() + 5000;
        this.spend(1);
    }

    // Callers arriving together share one discovery run.
    find() {
        if (this.bin) return Promise.resolve(this.bin);
        return this.finding ||= this.discover().finally(() => { this.finding = null; });
    }

    async discover() {
        for (const c of candidates(this.settings.get('ytdlpPath'))) {
            if (path.isAbsolute(c) && !fs.existsSync(c)) continue;
            const finish = this.log?.begin?.('tool', 'ytdlp.discovery', { tool: 'ytdlp', phase: 'discovery' });
            const v = await new Promise(res => {
                try {
                    execTree(c, ['--version'], { windowsHide: true, timeout: 20000 }, (e, out, stderr) => {
                        const version = !e && String(out).trim();
                        finish?.(e, { ...exitDetail(e, stderr), available: !!version, ...versionDetail(version) });
                        res(version || null);
                    });
                } catch (error) { finish?.(error, { ...exitDetail(error), available: false }); throw error; }
            });
            // The runtime is set first: a second caller returns as soon as `bin` is set.
            if (v) { this.runtime = await findRuntime(); this.bin = c; this.version = v; return c; }
        }
        throw new Error('yt-dlp not found. Install it with: winget install yt-dlp');
    }

    async status() {
        try { await this.find(); } catch (e) { return { ok: false, message: e.message }; }
        const needsDeno = !this.runtime;
        return { ok: true, version: this.version, needsDeno, message: `yt-dlp found (version ${this.version})${needsDeno ? ', but YouTube also needs Deno' : ''}` };
    }

    // Arguments every run gets. auth: this run may use the user's site cookies (downloads and link info, never lookups).
    baseArgs({ auth = false } = {}) {
        const args = this.runtime && this.runtime !== 'path' ? ['--js-runtimes', `deno:${this.runtime}`] : [];
        const cookies = auth && this.settings.get('ytdlpCookies');
        if (cookies === 'firefox') args.push('--cookies-from-browser', 'firefox');
        else if (cookies === 'file' && fs.existsSync(cookiesFile())) args.push('--cookies', cookiesFile());
        return args;
    }

    // Downloads to `<stem>.<ext>` and returns the final path. onProgress(fraction|null).
    // videoId: a YouTube video ID or a page URL. signal (AbortSignal): kills yt-dlp and removes the
    // files this run left behind (.part, .ytdl, the separate video/audio streams).
    async download(videoId, stem, opts, onProgress, signal) {
        throwIfCancelled(signal);
        this.guardYouTube(linkFor(videoId), true);
        const bin = await this.find();
        const args = [...this.baseArgs({ auth: true }), '--no-playlist', '--newline', '--no-mtime', '--no-simulate', '--progress',
            '--encoding', 'utf-8', '--print', 'after_move:filepath', // else Windows' code page drops accents and emoji from the printed path
            '--progress-template', 'download:[sb]%(progress.downloaded_bytes)s/%(progress.total_bytes,progress.total_bytes_estimate)s',
            ...formatArgs(opts), '-o', `${stem.replace(/%/g, '%%')}.%(ext)s`];
        const ff = await this.ffmpegPath();
        await this.paceYouTube(linkFor(videoId), signal, true);
        throwIfCancelled(signal); // a cancel during the awaits above has no listener yet
        if (ff && path.isAbsolute(ff)) args.push('--ffmpeg-location', ff);
        args.push('--', linkFor(videoId));
        this.calls.download++;
        const before = new Set(stemFiles(stem));
        const finish = this.log?.begin?.('tool', 'ytdlp.download', { tool: 'ytdlp', phase: 'download', ...versionDetail(this.version) });
        return new Promise((resolve, reject) => {
            let p;
            try { p = spawn(bin, args, { windowsHide: true }); }
            catch (error) { finish?.(error, exitDetail(error)); reject(error); return; }
            this.children.add(p);
            p.stdout.setEncoding?.('utf8'); // a letter can be split over two chunks
            let cancelled = false;
            const onAbort = () => { cancelled = true; killTree(p); };
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            let out = '';
            let err = '';
            let finalPath = '';
            let stalled = false;
            let watchdog;
            const alive = () => {
                clearTimeout(watchdog);
                watchdog = setTimeout(() => { stalled = true; killTree(p); }, STALL_MS);
            };
            alive();
            p.stderr.on('data', alive);
            p.stdout.on('data', d => {
                alive();
                out += d;
                const lines = out.split(/\r?\n/);
                out = lines.pop();
                for (const line of lines) {
                    const m = /^\[sb\](\d+)\/(\d+|NA|None)/.exec(line.trim());
                    if (m) onProgress && onProgress(Number(m[2]) ? Number(m[1]) / Number(m[2]) : null);
                    else if (line.trim() && fs.existsSync(line.trim())) finalPath = line.trim();
                }
            });
            p.stderr.on('data', d => { err = (err + d).slice(-8192); }); // the end of stderr holds the reason
            p.on('error', e => { clearTimeout(watchdog); this.children.delete(p); if (signal) signal.removeEventListener('abort', onAbort); finish?.(e, exitDetail(e, err, cancelled)); reject(e); });
            p.on('close', (code, signalName) => {
                clearTimeout(watchdog);
                this.children.delete(p);
                if (signal) signal.removeEventListener('abort', onAbort);
                if (cancelled) {
                    removeLeftovers(stem, before);
                    const error = cancelledError();
                    finish?.(error, { ...exitDetail({ code, signal: signalName }, err, true), timeout: false });
                    return reject(error);
                }
                if (out.trim() && fs.existsSync(out.trim())) finalPath = out.trim();
                // Finished, but the printed path was unreadable: the one whole new file is the download, never a leftover.
                if (code === 0 && !finalPath) {
                    const whole = stemFiles(stem).filter(f => !before.has(f) && !/\.(?:part|ytdl|temp)\b|\.f\d+(?:-\d+)?\.\w+$/i.test(f.slice(stem.length)));
                    if (whole.length === 1) finalPath = whole[0];
                }
                if (code === 0 && finalPath) { finish?.(null, { exitCode: 0, timeout: false, cancelled: false }); return resolve(finalPath); }
                if (stalled) {
                    removeLeftovers(stem, before);
                    const error = new Error('The download stopped making progress and was stopped. Try again.');
                    finish?.(error, { ...exitDetail({ code, signal: signalName }, err), timeout: true });
                    return reject(error);
                }
                removeLeftovers(stem, before); // a failed run leaves .part/.ytdl files behind
                if (this.noteBotCheck(err)) this.downloadsPausedUntil = this.pausedUntil;
                const why = explain(err || out, { cookies: !!this.settings.get('ytdlpCookies') });
                const error = Object.assign(new Error(why.message), { updateYtdlp: why.update });
                finish?.(error, { ...exitDetail({ code, signal: signalName }, err || out, this.cancelledChildren.has(p)), timeout: false });
                reject(error);
            });
        });
    }

    // A direct link for hover previews: { url, expires (ms) }. kind 'audio': the sound (sound and music
    // results); 'video': a small MP4 (360p) for hovering a YouTube video.
    // Lookups asked close together run as one yt-dlp call (starting yt-dlp is most of the wait), a few
    // calls at a time; the same one asked twice shares the run. Links are kept on disk until they
    // expire (see useStreamFile). `urgent` (a hover or the player) goes before everything waiting, so
    // it never waits behind a whole page of lookups fetched ahead.
    streamUrl(idOrUrl, kind = 'audio', { urgent = false } = {}) {
        this.streams = this.streams || new Map();
        const link = linkFor(idOrUrl);
        const id = `${kind}|${link}`;
        const known = this.streams.get(id);
        if (known && known.then) {
            if (urgent) this.hurryStream(kind, link);
            return known;
        }
        if (known && known.expires > Date.now() + 5 * 60 * 1000) return Promise.resolve(known);
        if (known && !known.then) this.streams.delete(id); // expired: dropped on read, not only when saving
        const refused = this.refusal(kind, link, urgent);
        if (refused) return Promise.reject(refused);
        const p = new Promise((resolve, reject) => this.queueStream(kind, link, resolve, reject, urgent));
        this.streams.set(id, p);
        p.then(v => { this.streams.set(id, v); this.saveStreams(); }, () => this.streams.delete(id));
        return p;
    }

    // Why a lookup must not start now (an Error), or null. Nothing here starts a yt-dlp run.
    refusal(kind, link, urgent) {
        const key = `${kind}|${link}`;
        const miss = this.misses.get(key);
        if (miss) {
            if (miss.until > this.now()) return new Error(miss.message);
            this.misses.delete(key);
        }
        if (!isYouTubeLink(link)) return null;
        if (this.paused()) return Object.assign(new Error(pausedMessage(this.pausedUntil)), { botCheck: true });
        if (!urgent && this.windowCount() + (this.pending || []).length >= AHEAD_BUDGET) {
            return Object.assign(new Error('Too many YouTube lookups just now; hover the card to load it.'), { deferred: true });
        }
        return null;
    }

    queueStream(kind, link, resolve, reject, urgent) {
        this.pending = this.pending || [];
        this.pending.push({ kind, link, resolve, reject, urgent, queuedAt: Date.now() });
        this.schedulePump(urgent);
    }

    // A lookup that's still waiting becomes urgent (hovered while it was only fetched ahead).
    hurryStream(kind, link) {
        const x = (this.pending || []).find(p => p.kind === kind && p.link === link);
        if (x) { x.urgent = true; this.schedulePump(true); }
    }

    // Lookups not started yet are dropped (a new search: the old results' links aren't needed now).
    // Urgent ones stay. Their promises reject, so asking again later starts a fresh lookup.
    dropQueuedStreams(why = 'Dropped by a new search.', all = false) {
        const keep = [];
        for (const x of this.pending || []) {
            if (x.urgent && !all) keep.push(x);
            else x.reject(Object.assign(new Error(why), { dropped: true }));
        }
        this.pending = keep;
    }

    // Waits a moment so lookups asked together share a run; urgent ones start at once if a run is free.
    schedulePump(now) {
        if (now) { clearTimeout(this.pumpTimer); this.pumpTimer = null; this.pumpStreams(); return; }
        if (!this.pumpTimer) this.pumpTimer = setTimeout(() => { this.pumpTimer = null; this.pumpStreams(); }, 40);
    }

    pumpStreams() {
        this.running = this.running || 0;
        const pending = this.pending || [];
        while (this.running < STREAM_RUNS && pending.length) {
            // Urgent first; a run holds one kind of link, and urgent ones run apart so they stay quick.
            const first = pending.find(x => x.urgent) || pending[0];
            const list = [];
            for (let i = 0; i < pending.length && list.length < (first.urgent ? 1 : STREAM_BATCH);) {
                const x = pending[i];
                if (x.kind === first.kind && x.urgent === first.urgent) list.push(...pending.splice(i, 1));
                else i++;
            }
            this.running++;
            this.lookUpStreams(first.kind, list).catch(() => {}).finally(() => { this.running--; this.pumpStreams(); });
        }
    }

    // One yt-dlp run for several links; each one's promise gets its link or an error.
    async lookUpStreams(kind, list) {
        let out = '';
        let err = '';
        let ran = false;
        const started = Date.now();
        const queued = list.map(x => x.queuedAt).filter(value => Number.isFinite(value) && value >= 0 && value <= started);
        const queueMs = queued.length ? Math.max(...queued.map(value => started - value)) : undefined;
        // A link is handed back the moment yt-dlp prints it, not when the whole run ends.
        const settled = new Set();
        const settle = (x, url) => {
            if (settled.has(x)) return;
            settled.add(x);
            // YouTube's links say when they stop working ("expire=<seconds>"); others: a few hours.
            const exp = Number((/[?&]expire=(\d+)/.exec(url) || [])[1]) * 1000 || Date.now() + 3 * 3600 * 1000;
            x.resolve({ url, expires: exp });
        };
        const onLine = line => {
            const [from, url] = line.trim().split('\t');
            if (from && /^https?:\/\//.test(url || '')) for (const x of list) if (x.link === from) settle(x, url);
        };
        try {
            const bin = await this.find();
            this.spend(list.filter(x => isYouTubeLink(x.link)).length);
            const args = [...this.baseArgs(), '--print','%(original_url)s\t%(url)s', '-f', STREAM_FORMAT[kind], '--no-playlist', '--no-warnings', '--ignore-errors', '--', ...list.map(x => x.link)];
            [out, err] = await this.run(bin, args, { what: 'lookup', timeout: 30000 + 15000 * list.length, queueMs, batchCount: list.length, onLine });
            ran = true;
        } catch (e) {
            err = e.message;
        }
        const bot = this.noteBotCheck(err);
        for (const line of out.split(/\r?\n/)) onLine(line);
        for (const [key, miss] of this.misses) if (miss.until <= this.now()) this.misses.delete(key);
        const answered = ran && !bot && !NO_ANSWER.test(err);
        for (const x of list) {
            if (settled.has(x)) continue;
            const message = bot || (list.length === 1 && err) ? explain(err).message : kind === 'video' ? 'No preview found for this one.' : 'No audio found for this one.';
            if (answered) this.misses.set(`${kind}|${x.link}`, { until: this.now() + MISS_MS, message });
            x.reject(new Error(message));
        }
    }

    // Keeps looked-up links in a file, so they're there at once after restarting the panel.
    useStreamFile(file) {
        this.streamFile = file;
        this.streams = this.streams || new Map();
        try {
            for (const [id, v] of Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))) {
                if (v && v.url && v.expires > Date.now() + 5 * 60 * 1000) this.streams.set(id, v);
            }
        } catch { /* none yet */ }
    }

    saveStreams() {
        if (!this.streamFile) return;
        clearTimeout(this.streamSave);
        this.streamSave = setTimeout(() => {
            const keep = {};
            for (const [id, v] of this.streams) {
                if (v && v.url && v.expires > Date.now()) keep[id] = v;
                else if (v && !v.then) this.streams.delete(id); // expired: not kept in memory either
            }
            try {
                fs.mkdirSync(path.dirname(this.streamFile), { recursive: true });
                writeJsonAtomic(this.streamFile, keep);
            } catch { /* only a speed-up */ }
        }, 500);
    }

    // What's behind a link, without downloading: yt-dlp's JSON. Playlists come back flat
    // (their entries listed, not looked up one by one). Throws in plain words.
    async info(url, { playlist = false } = {}) {
        this.guardYouTube(linkFor(url));
        const bin = await this.find();
        await this.paceYouTube(linkFor(url));
        const args = [...this.baseArgs({ auth: true }), '-J','--no-warnings', playlist ? '--flat-playlist' : '--no-playlist', '--', url];
        const [out, errOut] = await this.run(bin, args, { what: 'info', maxBuffer: 64 * 1024 * 1024, timeout: 90000 });
        try { return JSON.parse(out); } catch { /* an error instead */ }
        if (/Unsupported URL/i.test(errOut)) throw new Error('Nothing that can be downloaded was found at this link.');
        this.noteBotCheck(errOut);
        const why = explain(errOut, { cookies: !!this.settings.get('ytdlpCookies') });
        throw Object.assign(new Error(why.message), { updateYtdlp: why.update });
    }

    // A playlist's tracks: { title, author, thumb, entries: [{ id, title, duration, url }] }.
    async playlist(url) {
        const d = await this.info(url, { playlist: true });
        const entries = (d.entries || []).filter(e => e && e.id && !/\[(private|deleted) video\]/i.test(e.title || ''))
            .map(e => ({ id: e.id, title: e.title || e.id, duration: Number(e.duration) || 0, url: e.url || linkFor(e.id), author: e.channel || e.uploader || '' }));
        const thumbs = d.thumbnails || [];
        return { id: d.id, title: d.title || 'Playlist', author: d.uploader || d.channel || '', thumb: (thumbs[thumbs.length - 1] || {}).url || '', entries };
    }

    // Tries yt-dlp's own updater. Installs from winget can't self-update, so that case
    // returns the command to run instead.
    async update() {
        const bin = await this.find();
        const finish = this.log?.begin?.('tool', 'ytdlp.update', { tool: 'ytdlp', phase: 'update', ...versionDetail(this.version) });
        return new Promise(resolve => {
            try {
                execTree(bin, ['-U'], { windowsHide: true, timeout: 180000 }, (e, out, errOut) => {
                    finish?.(e, { ...exitDetail(e, errOut), ...(!e ? { exitCode: 0 } : {}) });
                    const text = `${out}\n${errOut}`;
                    this.bin = null;
                    if (/winget/i.test(text)) return resolve({ ok: false, message: 'yt-dlp was installed with winget. Update it with: winget upgrade yt-dlp' });
                    if (/up to date|Updated yt-dlp/i.test(text)) return resolve({ ok: true, message: text.trim().split('\n').pop() });
                    resolve({ ok: !e, message: text.trim().split('\n').pop() || (e ? 'Update failed.' : 'Updated.') });
                });
            } catch (error) { finish?.(error, exitDetail(error)); throw error; }
        });
    }
}

// The 11-character YouTube video ID in a file name, as yt-dlp and the panel write it
// ("Title [ID].mp4", "Title [ID] av-1080p.mp4"), as older panel versions did ("title_ID_av-1080p.mp4"),
// or as a saved link ("...watch_v=ID", "youtu.be_ID"). Nothing looser: plenty of sound files
// are simply named with 11 characters ("Explosion05.wav"). Clips (a section) never count.
function videoIdFromName(name) {
    const base = name.replace(/\.[^.]+$/, '');
    const m = /\[([A-Za-z0-9_-]{11})\]/.exec(base)
        || /_([A-Za-z0-9_-]{11})_(?:(?:av|video)-(?:sd|720p|1080p|1440p|4k|best)|audio-(?:mp3|wav))$/.exec(base)
        || /(?:watch[_ ]?v=|v=|youtu\.be[_ /]|shorts[_ /])([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/.exec(base);
    return m ? m[1] : null;
}

// Where the panel saves a YouTube download, without the extension: "Title [ID] 1080p", like
// yt-dlp's own names, so the files are recognised again after a reinstall (see videoIdFromName).
// Video without sound: "Title [ID] 1080p video only"; audio: "Title [ID]" (the extension says mp3/wav).
// Clips get "Title (ID clip 10-20s)" so they're never taken for the whole video.
// Files named `<stem>.*` (yt-dlp's output and its temporary files).
function stemFiles(stem) {
    const dir = path.dirname(stem);
    const base = path.basename(stem) + '.';
    try {
        return fs.readdirSync(dir).filter(n => n.startsWith(base)).map(n => path.join(dir, n));
    } catch {
        return [];
    }
}

// After a cancel: every `<stem>.*` file that wasn't there before this run. A killed process can hold
// its file a moment longer on Windows, so each delete is retried briefly.
function removeLeftovers(stem, before) {
    for (const f of stemFiles(stem)) {
        if (before.has(f)) continue;
        try { fs.rmSync(f, { force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* still locked: harmless */ }
    }
}

function youtubeStem(dir, asset, opts) {
    const title = safeName(asset.title, 100);
    if (opts.section) return path.join(dir, `${title} (${asset.id} clip ${cutTime(opts.section.start)}-${cutTime(opts.section.end)}s)`);
    const res = opts.quality === 'sd' ? '480p' : opts.quality || '1080p';
    const what = opts.mode === 'audio' ? '' : opts.mode === 'video' ? ` ${res} video only` : ` ${res}`;
    return path.join(dir, `${title} [${asset.id}]${what}`);
}

// A video file without sound, going by its name ("... video only.mp4", or older "..._video-1080p.mp4").
// Also yt-dlp's leftovers from a merge that didn't finish ("Title [ID].f137.mp4"): one stream only.
function isVideoOnlyName(name) {
    return /\bvideo only\b|_video-(?:sd|720p|1080p|1440p|4k|best)\.\w+$|\.f\d+(?:-\d+)?\.\w+$/i.test(name);
}

module.exports = { YtDlp, cookiesFile, saveCookies, stemFiles, removeLeftovers, formatArgs, qualityLabel, explain, videoIdFromName, youtubeStem, isVideoOnlyName, linkFor, RES };
