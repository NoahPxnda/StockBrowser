// "Convert to…" when a clip goes to Resolve: a copy in a codec Resolve edits well. The original is never touched;
// the copy goes to <library>/Converted and is reused while it is newer than the original.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Opts = require('./convertopts');
const { safeName } = require('./playlist');

// id -> { kind it applies to, file extension, label }; the ffmpeg arguments come from buildArgs.
const PROFILES = {
    dnxhr: { kind: 'video', ext: '.mov', label: 'DNxHR HQ' },
    prores: { kind: 'video', ext: '.mov', label: 'ProRes 422' },
    mp4: { kind: 'video', ext: '.mp4', label: 'MP4 (H.264)' },
    wav: { kind: 'audio', ext: '.wav', label: 'WAV' },
};

// Picture size (never upscaled, always even dimensions: H.264 and the editing codecs refuse odd ones) then frame rate, as one -vf chain.
function videoFilter(id, o) {
    const f = [];
    if (o.res !== 'orig') f.push(`scale=w='trunc(iw*min(1,${o.res}/ih)/2)*2':h='trunc(ih*min(1,${o.res}/ih)/2)*2'`);
    else f.push('scale=trunc(iw/2)*2:trunc(ih/2)*2');
    if (o.fps) f.push(`fps=${o.fps}`);
    return f.length ? ['-vf', f.join(',')] : [];
}

// ffmpeg output arguments from validated settings (see convertopts.js); no caller text goes in.
function buildArgs(id, options) {
    const o = Opts.normalize(id, options);
    if (id === 'wav') return ['-vn', '-ar', String(o.rate), '-c:a', o.bits === 16 ? 'pcm_s16le' : 'pcm_s24le'];
    const vf = videoFilter(id, o);
    if (id === 'dnxhr') return ['-c:v', 'dnxhd', '-profile:v', 'dnxhr_hq', '-pix_fmt', 'yuv422p', '-c:a', 'pcm_s16le', ...vf];
    if (id === 'prores') return ['-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le', '-c:a', 'pcm_s16le', ...vf];
    return ['-c:v', 'libx264', '-preset', 'fast', '-crf', String(o.crf), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', ...vf];
}

const profileId = v => (Object.prototype.hasOwnProperty.call(PROFILES, v) ? v : '');

// The profile to use for a clip of this kind: the explicit choice (opts.convert; 'none' = never), else the
// Settings default for the kind. '' = no conversion. A choice for the wrong kind is ignored.
function chooseProfile(kind, choice, settings) {
    if (choice === 'none') return '';
    const id = profileId(choice) || profileId(kind === 'audio' ? settings.convertAudio : kind === 'video' ? settings.convertVideo : '');
    return id && PROFILES[id].kind === kind ? id : '';
}

class Converter {
    // normalizer: gives ffmpeg() and run(); libraryDir: () => the current library folder
    constructor(normalizer, libraryDir) {
        this.normalizer = normalizer;
        this.libraryDir = libraryDir;
        this.inflight = new Map();
    }

    // The name carries a short hash of the source path and the settings: same-named files from different folders,
    // or the same file with other settings, never share a copy.
    outputPath(input, id, options) {
        const p = PROFILES[id];
        const name = safeName(path.basename(input, path.extname(input)), 100);
        const identity = JSON.stringify([path.resolve(input).toLowerCase(), id, Opts.normalize(id, options)]);
        const tag = crypto.createHash('sha1').update(identity).digest('hex').slice(0, 8);
        return path.join(this.libraryDir(), 'Converted', `${name}_${id}_${tag}${p.ext}`);
    }

    // Returns the converted file's path ({ path, reused }); the input if it is already such a file.
    convert(input, id, options) {
        let args, out;
        try { args = buildArgs(id, options); out = this.outputPath(input, id, options); } catch (e) { return Promise.reject(e); } // unsupported settings: before any work
        if (this.inflight.has(out)) return this.inflight.get(out);
        const job = this._convert(input, id, out, args).finally(() => this.inflight.delete(out));
        this.inflight.set(out, job);
        return job;
    }

    async _convert(input, id, out, args) {
        if (path.resolve(input).toLowerCase() === path.resolve(out).toLowerCase()) return { path: input, reused: true };
        if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(input).mtimeMs) return { path: out, reused: true };
        let bin;
        try {
            bin = await this.normalizer.ffmpeg();
        } catch {
            throw new Error(`Converting to ${PROFILES[id].label} needs ffmpeg. Install it with: winget install ffmpeg`);
        }
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const part = `${out}.part${PROFILES[id].ext}`;
        try {
            await this.normalizer.run(bin, ['-hide_banner', '-y', '-i', input, ...args, part]);
            fs.renameSync(part, out);
        } finally {
            fs.rmSync(part, { force: true });
        }
        return { path: out, reused: false };
    }
}

module.exports = { Converter, PROFILES, chooseProfile, buildArgs };
