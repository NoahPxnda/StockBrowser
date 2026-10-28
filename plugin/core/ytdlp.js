// Runs yt-dlp for YouTube downloads. Formats are picked for Resolve: H.264 video and
// AAC audio in MP4 where YouTube has them, so clips open without converting.
const { execFile, spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// Video height limits from the "Video quality" setting. -S res: uses the smaller side, so
// vertical Shorts count the same way as everywhere else in the panel.
const RES = { sd: 480, '720p': 720, '1080p': 1080, '1440p': 1440, '4k': 2160, best: 99999 };

function candidates(custom) {
    const list = [];
    if (custom) list.push(custom);
    list.push('yt-dlp');
    if (process.env.LOCALAPPDATA) list.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'yt-dlp.exe'));
    return list;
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

// A label for the library: which version of the clip this file is (av-1080p, audio-mp3, ... plus the section).
function qualityLabel(opts) {
    const base = opts.mode === 'audio' ? `audio-${opts.audioFormat === 'wav' ? 'wav' : 'mp3'}` : `${opts.mode}-${opts.quality || '1080p'}`;
    return opts.section ? `${base}@${Math.round(opts.section.start)}-${Math.round(opts.section.end)}` : base;
}

// YouTube changed something on their side; a newer yt-dlp usually fixes it.
function explain(stderr) {
    const s = String(stderr);
    // yt-dlp names the site in its errors: "ERROR: [soundcloud] 293: ..."
    const ex = (/ERROR:\s*\[([\w:]+)\]/.exec(s) || [])[1] || 'youtube';
    const site = /^youtube/i.test(ex) ? 'YouTube' : ex.charAt(0).toUpperCase() + ex.slice(1);
    if (/confirm you.re not a bot|sign in to confirm/i.test(s)) return { message: `${site} asked for a sign-in check (bot protection). Try again later, or update yt-dlp.`, update: true };
    if (site !== 'YouTube' && /Requested format is not available/i.test(s)) return { message: `${site} doesn't offer this one for download.`, update: false };
    if (/HTTP Error 403|nsig|signature|Unable to extract|Requested format is not available|precondition/i.test(s)) return { message: `${site} changed something and yt-dlp can't download right now. Updating yt-dlp usually fixes it.`, update: true };
    if (/Private video|Video unavailable|removed/i.test(s)) return { message: 'This video is private or no longer available.', update: false };
    if (/only works when logged-in|login required|--cookies|account credentials/i.test(s)) return { message: 'This site only lets signed-in users download, which the panel can\'t do.', update: false };
    if (/ffmpeg/i.test(s) && /not found|not installed/i.test(s)) return { message: 'This download needs ffmpeg (for joining video and audio). Install it with: winget install ffmpeg', update: false };
    const last = s.trim().split('\n').filter(l => /ERROR/.test(l)).pop() || s.trim().split('\n').pop() || 'yt-dlp failed.';
    return { message: last.replace(/^ERROR:\s*/, ''), update: false };
}

class YtDlp {
    constructor(settings, ffmpegPath = async () => null) {
        this.settings = settings;
        this.ffmpegPath = ffmpegPath;
        this.bin = null;
    }

    async find() {
        if (this.bin) return this.bin;
        for (const c of candidates(this.settings.get('ytdlpPath'))) {
            if (path.isAbsolute(c) && !fs.existsSync(c)) continue;
            const v = await new Promise(res => execFile(c, ['--version'], { windowsHide: true }, (e, out) => res(e ? null : String(out).trim())));
            if (v) { this.bin = c; this.version = v; return c; }
        }
        throw new Error('yt-dlp not found. Install it with: winget install yt-dlp');
    }

    async status() {
        try { await this.find(); return { ok: true, message: `yt-dlp found (version ${this.version})` }; } catch (e) { return { ok: false, message: e.message }; }
    }

    // Downloads to `<stem>.<ext>` and returns the final path. onProgress(fraction|null).
    // videoId: a YouTube video ID or a page URL.
    async download(videoId, stem, opts, onProgress) {
        const bin = await this.find();
        const args = ['--no-playlist', '--newline', '--no-mtime', '--no-simulate', '--progress',
            '--print', 'after_move:filepath',
            '--progress-template', 'download:[sb]%(progress.downloaded_bytes)s/%(progress.total_bytes,progress.total_bytes_estimate)s',
            ...formatArgs(opts), '-o', `${stem}.%(ext)s`];
        const ff = await this.ffmpegPath();
        if (ff && path.isAbsolute(ff)) args.push('--ffmpeg-location', ff);
        args.push(linkFor(videoId));
        return new Promise((resolve, reject) => {
            const p = spawn(bin, args, { windowsHide: true });
            let out = '';
            let err = '';
            let finalPath = '';
            p.stdout.on('data', d => {
                out += d;
                const lines = out.split(/\r?\n/);
                out = lines.pop();
                for (const line of lines) {
                    const m = /^\[sb\](\d+)\/(\d+|NA|None)/.exec(line.trim());
                    if (m) onProgress && onProgress(Number(m[2]) ? Number(m[1]) / Number(m[2]) : null);
                    else if (line.trim() && fs.existsSync(line.trim())) finalPath = line.trim();
                }
            });
            p.stderr.on('data', d => { err += d; });
            p.on('error', e => reject(e));
            p.on('close', code => {
                if (out.trim() && fs.existsSync(out.trim())) finalPath = out.trim();
                if (code === 0 && finalPath) return resolve(finalPath);
                const why = explain(err || out);
                reject(Object.assign(new Error(why.message), { updateYtdlp: why.update }));
            });
        });
    }

    // A direct link to the audio of a video, for hover previews: { url, expires (ms) }.
    // Two lookups at a time (each is a yt-dlp run of a few seconds); the same one asked twice shares the run.
    streamUrl(idOrUrl) {
        this.streams = this.streams || new Map();
        const id = linkFor(idOrUrl);
        const known = this.streams.get(id);
        if (known && (known.then || known.expires > Date.now() + 5 * 60 * 1000)) return Promise.resolve(known);
        const p = this.turn(async () => {
            const bin = await this.find();
            const out = await new Promise((resolve, reject) => execFile(bin, ['-g', '-f', 'ba[ext=m4a]/ba/b', '--no-playlist', '--no-warnings', id],
                { windowsHide: true, timeout: 60000 }, (e, so, se) => (e ? reject(new Error(explain(se || e.message).message)) : resolve(String(so)))));
            const url = out.trim().split(/\r?\n/)[0];
            if (!/^https?:\/\//.test(url)) throw new Error('No audio found for this one.');
            // YouTube's links say when they stop working ("expire=<seconds>"); others: a few hours.
            const exp = Number((/[?&]expire=(\d+)/.exec(url) || [])[1]) * 1000 || Date.now() + 3 * 3600 * 1000;
            return { url, expires: exp };
        });
        this.streams.set(id, p);
        p.then(v => this.streams.set(id, v), () => this.streams.delete(id));
        return p;
    }

    turn(fn) {
        this.running = this.running || 0;
        this.waiting = this.waiting || [];
        return new Promise((resolve, reject) => {
            const go = () => {
                this.running++;
                fn().then(resolve, reject).finally(() => { this.running--; const next = this.waiting.shift(); if (next) next(); });
            };
            if (this.running < 2) go(); else this.waiting.push(go);
        });
    }

    // What's behind a link, without downloading: yt-dlp's JSON. Playlists come back flat
    // (their entries listed, not looked up one by one). Throws in plain words.
    async info(url, { playlist = false } = {}) {
        const bin = await this.find();
        const args = ['-J', '--no-warnings', playlist ? '--flat-playlist' : '--no-playlist', url];
        return new Promise((resolve, reject) => {
            execFile(bin, args, { windowsHide: true, maxBuffer: 64 * 1024 * 1024, timeout: 90000 }, (e, out, errOut) => {
                if (!e) {
                    try { return resolve(JSON.parse(String(out))); } catch { /* fall through */ }
                }
                if (/Unsupported URL/i.test(String(errOut))) return reject(new Error('Nothing that can be downloaded was found at this link.'));
                const why = explain(errOut || (e && e.message) || '');
                reject(Object.assign(new Error(why.message), { updateYtdlp: why.update }));
            });
        });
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
        return new Promise(resolve => execFile(bin, ['-U'], { windowsHide: true }, (e, out, errOut) => {
            const text = `${out}\n${errOut}`;
            this.bin = null;
            if (/winget/i.test(text)) return resolve({ ok: false, message: 'yt-dlp was installed with winget. Update it with: winget upgrade yt-dlp' });
            if (/up to date|Updated yt-dlp/i.test(text)) return resolve({ ok: true, message: text.trim().split('\n').pop() });
            resolve({ ok: !e, message: text.trim().split('\n').pop() || (e ? 'Update failed.' : 'Updated.') });
        }));
    }
}

// The 11-character YouTube video ID in a file name, as yt-dlp writes it ("Title [ID].mp4")
// or as a saved link ("...watch_v=ID", "youtu.be_ID"). Nothing looser: plenty of sound files
// are simply named with 11 characters ("Explosion05.wav").
function videoIdFromName(name) {
    const base = name.replace(/\.[^.]+$/, '');
    const m = /\[([A-Za-z0-9_-]{11})\]/.exec(base) || /(?:watch[_ ]?v=|v=|youtu\.be[_ /]|shorts[_ /])([A-Za-z0-9_-]{11})(?![A-Za-z0-9_-])/.exec(base);
    return m ? m[1] : null;
}

module.exports = { YtDlp, formatArgs, qualityLabel, explain, videoIdFromName, linkFor, RES };
