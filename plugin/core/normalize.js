// Sound normalizing with ffmpeg. Works on the file already in the library and writes
// a normalized WAV next to it, so turning the setting on never downloads anything again.
//
//   peak      -> loudest sample at -1 dBFS (good for short hits, clicks, whooshes)
//   loudness  -> -16 LUFS integrated, true peak -1.5 dBTP (two-pass loudnorm, linear)
// The numbers can be changed in Settings → Browsing and Downloads (settings.soundAdvanced).
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const path = require('path');
const execFileAsync = promisify(execFile);

const PEAK_TARGET = -1;
const LUFS_TARGET = -16;
const TP_TARGET = -1.5;

// Settings → Browsing and Downloads. The skip-silence ones only change what you hear (js/loudness.js).
const SOUND_DEFAULTS = { lufs: LUFS_TARGET, truePeak: TP_TARGET, lra: 11, peak: PEAK_TARGET, silenceDb: -24, silenceMin: 0 };
const SOUND_LIMITS = { lufs: [-40, -5], truePeak: [-9, 0], lra: [1, 20], peak: [-20, 0], silenceDb: [-60, -6], silenceMin: [0, 10] };

// Fills in defaults and keeps every number in the range ffmpeg (and the panel) accepts.
function soundSettings(raw) {
    const out = {};
    for (const [k, def] of Object.entries(SOUND_DEFAULTS)) {
        const v = Number(raw && raw[k]);
        const [lo, hi] = SOUND_LIMITS[k];
        out[k] = raw && raw[k] !== '' && raw[k] != null && Number.isFinite(v) ? Math.round(Math.min(hi, Math.max(lo, v)) * 10) / 10 : def;
    }
    return out;
}

// The name a normalized copy is stored under. With the default numbers it's just the mode, so copies made
// before these settings existed stay valid; other numbers get their own copy ("loudness_i-23_tp-1.5_lra11").
function modeKey(mode, raw) {
    const s = soundSettings(raw);
    if (mode === 'loudness' && (s.lufs !== LUFS_TARGET || s.truePeak !== TP_TARGET || s.lra !== SOUND_DEFAULTS.lra)) return `loudness_i${s.lufs}_tp${s.truePeak}_lra${s.lra}`;
    if (mode === 'peak' && s.peak !== PEAK_TARGET) return `peak_${s.peak}`;
    return mode;
}

function candidates(custom) {
    const list = [];
    if (custom) list.push(custom);
    list.push('ffmpeg');
    if (process.env.LOCALAPPDATA) list.push(path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'));
    list.push('C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe');
    return list;
}

// Running ffmpeg children, so quitting the panel doesn't leave them behind.
const running = new Set();
function killAll() { for (const c of running) c.kill(); running.clear(); }

function run(bin, args, signal) {
    return new Promise((resolve, reject) => {
        const child = execFile(bin, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024, signal }, (err, stdout, stderr) => {
            running.delete(child);
            if (err && err.name === 'AbortError') return reject(Object.assign(new Error('Cancelled'), { code: 'ABORT_ERR', cancelled: true }));
            if (err && err.code === 'ENOENT') return reject(Object.assign(new Error('ffmpeg not found'), { code: 'ENOENT' }));
            if (err) return reject(Object.assign(new Error(`ffmpeg failed: ${String(stderr).trim().split('\n').pop()}`), {
                code: err.code, signal: err.signal, killed: err.killed, errorExcerpt: toolFailure(stderr),
            }));
            resolve({ stdout: String(stdout), stderr: String(stderr) });
        });
        running.add(child);
    });
}

function toolFailure(text) {
    const value = String(text || '').slice(0, 16000);
    return /unauthorized|forbidden|sign.?in|authentication|login required/i.test(value) ? 'authentication'
        : /429|rate.limit|too many requests/i.test(value) ? 'rate-limit'
        : /timed? ?out|network|connection|ENOTFOUND|ECONN/i.test(value) ? 'network'
        : /decode|invalid data|invalid.+codec|unsupported codec/i.test(value) ? 'decode' : 'tool-failure';
}

class Normalizer {
    constructor(settings, runFn = run, log = null) {
        this.settings = settings;
        this.run = !log?.begin ? runFn : async (bin, args, signal) => {
            const discovery = args.includes('-version');
            const finish = log.begin('tool', 'ffmpeg.run', { tool: 'ffmpeg', phase: discovery ? 'discovery' : 'execute',
                ...(!discovery && this.version ? { version: this.version } : {}) });
            try {
                const result = await runFn(bin, args, signal);
                const version = discovery && /^ffmpeg version n?(\d+(?:\.\d+){1,3})(?:[-+\s]|$)/.exec(String(result.stdout));
                if (discovery) this.version = version ? version[1] : null;
                finish(null, { exitCode: 0, ...(discovery ? { available: true, ...(version ? { version: version[1] } : {}) } : {}) });
                return result;
            } catch (error) {
                finish(error, { ...(typeof error?.code === 'number' ? { exitCode: error.code } : {}),
                    ...(/^SIG(?:ABRT|ALRM|BUS|FPE|HUP|ILL|INT|KILL|PIPE|QUIT|SEGV|TERM|TRAP|XCPU|XFSZ)$/.test(error?.signal) ? { signal: error.signal } : {}),
                    timeout: error?.code === 'ETIMEDOUT', cancelled: error?.cancelled === true || error?.name === 'AbortError' || ['CANCELLED', 'ABORT_ERR'].includes(error?.code),
                    errorExcerpt: ['authentication', 'rate-limit', 'network', 'decode', 'tool-failure'].includes(error?.errorExcerpt) ? error.errorExcerpt : toolFailure(error?.stderr || error?.message),
                    ...(discovery ? { available: false } : {}) });
                throw error;
            }
        };
        this.bin = null;
    }

    async ffmpeg() {
        if (this.bin) return this.bin;
        for (const c of candidates(this.settings.get('ffmpegPath'))) {
            if (path.isAbsolute(c) && !fs.existsSync(c)) continue;
            try {
                await this.run(c, ['-hide_banner', '-version']);
                this.bin = c;
                return c;
            } catch { /* try the next one */ }
        }
        throw new Error('Normalizing sounds needs ffmpeg. Install it (winget install ffmpeg) or set its path in Settings.');
    }

    async status() {
        try {
            const p = await this.ffmpeg();
            return { ok: true, path: p, message: 'ffmpeg found' };
        } catch {
            return { ok: false, message: 'ffmpeg not found. Install it with: winget install ffmpeg (then reopen the panel), or set its path below.' };
        }
    }

    async installFfmpeg(install = execFileAsync) {
        this.bin = null;
        if ((await this.status()).ok) return;
        try {
            await install('winget.exe', [
                'install', '--id', 'Gyan.FFmpeg', '--exact', '--source', 'winget', '--scope', 'user',
                '--silent', '--no-upgrade', '--disable-interactivity', '--accept-source-agreements', '--accept-package-agreements',
            ], { windowsHide: true, timeout: 10 * 60 * 1000 });
        } catch (error) {
            const message = error.code === 'ENOENT' || error.code === 'EACCES'
                ? 'WinGet is unavailable. Install or enable Windows App Installer and try again.'
                : 'WinGet could not install ffmpeg. Check your connection and try again, or set a custom tool path.';
            throw new Error(message, { cause: error });
        }
        if (!(await this.status()).ok) throw new Error('Stock Browser could not find ffmpeg after installation. Reopen the panel or set a custom tool path.');
    }

    // Whether a file has a sound track: true / false, or null when ffmpeg can't tell (not installed).
    // Most stock-site videos (Pexels, Pixabay, Mixkit...) are silent by design.
    async hasAudio(file) {
        try {
            const { stderr } = await this.run(await this.ffmpeg(), ['-hide_banner', '-i', file, '-t', '0', '-f', 'null', '-'], AbortSignal.timeout(30000));
            return /Stream #\d+:\d+[^\n]*: Audio:/.test(stderr);
        } catch {
            return null;
        }
    }

    async maxVolume(bin, input, signal) {
        const { stderr } = await this.run(bin, ['-hide_banner', '-nostats', '-i', input, '-af', 'volumedetect', '-f', 'null', '-'], signal);
        const m = /max_volume:\s*(-?[\d.]+|-inf) dB/.exec(stderr);
        return m && m[1] !== '-inf' ? Number(m[1]) : null;
    }

    sound() { return soundSettings(this.settings.get('soundAdvanced')); }

    async loudness(bin, input, signal) {
        const s = this.sound();
        const { stderr } = await this.run(bin, ['-hide_banner', '-nostats', '-i', input,
            '-af', `loudnorm=I=${s.lufs}:TP=${s.truePeak}:LRA=${s.lra}:print_format=json`, '-f', 'null', '-'], signal);
        const json = stderr.slice(stderr.lastIndexOf('{'), stderr.lastIndexOf('}') + 1);
        try {
            const m = JSON.parse(json);
            if (!Number.isFinite(Number(m.input_i)) || Number(m.input_i) < -70) return null;
            return m;
        } catch {
            return null;
        }
    }

    // Writes `output` (WAV). Returns { gainDb } or { gainDb: 0, silent: true } for silent files.
    async normalize(input, output, mode, signal) {
        const bin = await this.ffmpeg();
        const s = this.sound();
        let filter;
        let gainDb = 0;
        const m = mode === 'loudness' ? await this.loudness(bin, input, signal) : null;
        if (m) {
            filter = `loudnorm=I=${s.lufs}:TP=${s.truePeak}:LRA=${s.lra}:measured_I=${m.input_i}:measured_TP=${m.input_tp}`
                + `:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`;
            gainDb = s.lufs - Number(m.input_i);
        } else {
            // Peak mode, and the fallback for clips too short or quiet for a loudness measurement.
            const max = await this.maxVolume(bin, input, signal);
            if (max == null) return this.copyAsWav(bin, input, output, { silent: true }, signal);
            gainDb = s.peak - max;
            filter = `volume=${gainDb.toFixed(2)}dB`;
        }
        const part = output + '.part.wav';
        try {
            // loudnorm resamples to 192 kHz internally, so set the rate back explicitly.
            await this.run(bin, ['-hide_banner', '-y', '-i', input, '-vn', '-af', filter, '-ar', '48000', '-c:a', 'pcm_s24le', part], signal);
            fs.renameSync(part, output);
        } finally {
            fs.rmSync(part, { force: true });
        }
        return { gainDb };
    }

    // WebM/Ogg (Wikimedia Commons) -> MP4 (H.264 + AAC) or WAV, which Resolve opens.
    // `stem` is the output path without extension. Returns { path }.
    async convertForResolve(input, stem, kind, signal) {
        let bin;
        try {
            bin = await this.ffmpeg();
        } catch {
            throw new Error('This file is WebM/Ogg, which Resolve can\'t open, and converting it needs ffmpeg. Install it with: winget install ffmpeg');
        }
        const ext = kind === 'video' ? '.mp4' : '.wav';
        const out = `${stem}${ext}`;
        const part = `${stem}.part${ext}`;
        const args = kind === 'video'
                ? ['-hide_banner', '-y', '-i', input, '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', part]
                : ['-hide_banner', '-y', '-i', input, '-vn', '-ar', '48000', '-c:a', 'pcm_s24le', part];
        try {
            await this.run(bin, args, signal);
            fs.renameSync(part, out);
        } finally {
            fs.rmSync(part, { force: true });
        }
        return { path: out };
    }

    // Puts `cover` (a JPEG/PNG) into an MP3 (ID3 picture) or MP4/M4A (stored as metadata, not as an
    // extra video track) in place. Other formats, or no ffmpeg: left as they are. Returns true if done.
    async embedCover(file, cover) {
        const ext = path.extname(file).toLowerCase();
        if (!cover || !fs.existsSync(cover) || !['.mp3', '.mp4', '.m4a', '.mov'].includes(ext)) return false;
        let bin;
        try { bin = await this.ffmpeg(); } catch { return false; }
        const part = `${file}.cover${ext}`;
        const args = ['-hide_banner', '-y', '-i', file, '-i', cover];
        if (ext === '.mp3') {
            args.push('-map', '0:a', '-map', '1', '-c', 'copy', '-id3v2_version', '3', '-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)');
        } else {
            // The real video (0:V leaves out a cover that's already there), the audio, then the new cover.
            const coverIndex = ext === '.m4a' ? 0 : 1;
            args.push('-map', '0:V?', '-map', '0:a?', '-map', '1', '-c', 'copy', `-disposition:v:${coverIndex}`, 'attached_pic');
        }
        args.push(part);
        try {
            await this.run(bin, args, AbortSignal.timeout(30000));
            fs.renameSync(part, file);
            return true;
        } catch {
            return false;
        } finally {
            fs.rmSync(part, { force: true });
        }
    }

    async copyAsWav(bin, input, output, extra, signal) {
        await this.run(bin, ['-hide_banner', '-y', '-i', input, '-vn', '-ar', '48000', '-c:a', 'pcm_s24le', output], signal);
        return { gainDb: 0, ...extra };
    }
}

module.exports = { killAll, Normalizer, PEAK_TARGET, LUFS_TARGET, SOUND_DEFAULTS, soundSettings, modeKey };
