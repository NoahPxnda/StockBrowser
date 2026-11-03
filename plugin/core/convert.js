// "Convert to…" when a clip goes to Resolve: a copy in a codec Resolve edits well. The original is never touched;
// the copy goes to <library>/Converted and is reused while it is newer than the original.
const fs = require('fs');
const path = require('path');

// id -> { kind it applies to, file extension, ffmpeg output args, label }
const PROFILES = {
    dnxhr: { kind: 'video', ext: '.mov', label: 'DNxHR HQ', args: ['-c:v', 'dnxhd', '-profile:v', 'dnxhr_hq', '-pix_fmt', 'yuv422p', '-c:a', 'pcm_s16le', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2'] },
    prores: { kind: 'video', ext: '.mov', label: 'ProRes 422', args: ['-c:v', 'prores_ks', '-profile:v', '3', '-pix_fmt', 'yuv422p10le', '-c:a', 'pcm_s16le', '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2'] },
    mp4: { kind: 'video', ext: '.mp4', label: 'MP4 (H.264)', args: ['-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k'] },
    wav: { kind: 'audio', ext: '.wav', label: 'WAV', args: ['-vn', '-ar', '48000', '-c:a', 'pcm_s24le'] },
};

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

    outputPath(input, id) {
        const p = PROFILES[id];
        const name = path.basename(input, path.extname(input)).replace(/[<>:"/\\|?*]+/g, '_');
        return path.join(this.libraryDir(), 'Converted', `${name}_${id}${p.ext}`);
    }

    // Returns the converted file's path ({ path, reused }); the input if it is already such a file.
    convert(input, id) {
        const out = this.outputPath(input, id);
        if (this.inflight.has(out)) return this.inflight.get(out);
        const job = this._convert(input, id, out).finally(() => this.inflight.delete(out));
        this.inflight.set(out, job);
        return job;
    }

    async _convert(input, id, out) {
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
            await this.normalizer.run(bin, ['-hide_banner', '-y', '-i', input, ...PROFILES[id].args, part]);
            fs.renameSync(part, out);
        } finally {
            fs.rmSync(part, { force: true });
        }
        return { path: out, reused: false };
    }
}

module.exports = { Converter, PROFILES, chooseProfile };
