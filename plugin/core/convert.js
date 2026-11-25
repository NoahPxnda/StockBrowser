// "Convert to…" when a clip goes to Resolve: a copy in a codec Resolve edits well. The original is never touched;
// the copy goes to <library>/Converted (or beside the original, Settings → Downloads) and is reused while it is newer
// than the original. It is named <original>_converted.<ext>; a name taken by another conversion gets the profile, then
// a number. conversions.json says which copy came from what, so nothing is ever overwritten by a different conversion.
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

// Can a file be made in this folder? (read-only folder, drive gone, network error: no)
function writable(dir) {
    const probe = path.join(dir, `.stockbrowser-${crypto.randomUUID()}.tmp`);
    try { fs.writeFileSync(probe, ''); fs.rmSync(probe); return true; } catch { return false; }
}

class Converter {
    // normalizer: gives ffmpeg() and run(); libraryDir: () => the current library folder;
    // conversions: the Conversions store; saveTo: () => 'library' | 'beside' (Settings → Downloads)
    constructor(normalizer, libraryDir, { conversions, saveTo = () => 'library' } = {}) {
        if (!conversions) throw new Error('Converter needs a Conversions store.');
        this.normalizer = normalizer;
        this.libraryDir = libraryDir;
        this.conversions = conversions;
        this.saveTo = saveTo;
        this.inflight = new Map(); // output path -> { job, identity }
    }

    // Where the copy goes and what it is called: the copy this conversion already made there, else the first free name.
    // fellBack: the original's folder that could not be written, so the copy went to <library>/Converted instead.
    plan(input, id, options) {
        const ext = PROFILES[id].ext;
        const identity = JSON.stringify([path.resolve(input).toLowerCase(), id, Opts.normalize(id, options)]);
        let dir = path.join(this.libraryDir(), 'Converted'), beside = false, fellBack = null;
        if (this.saveTo() === 'beside') {
            const here = path.dirname(path.resolve(input));
            if (writable(here)) { dir = here; beside = true; } else fellBack = here;
        }
        const known = this.conversions.find(input, id, options, dir);
        if (known) return { out: known, beside, fellBack };
        const name = safeName(path.basename(input, path.extname(input)), 100);
        const records = this.conversions.read().files;
        const names = function* () {
            yield `${name}_converted${ext}`;
            yield `${name}_converted_${id}${ext}`;
            for (let n = 2; ; n++) yield `${name}_converted_${id}_${n}${ext}`;
        };
        for (const file of names()) {
            const out = path.join(dir, file);
            const running = this.inflight.get(out);
            if (running) { if (running.identity === identity) return { out, beside, fellBack }; continue; }
            if (!fs.existsSync(out) && !records[out]) return { out, beside, fellBack };
        }
    }

    // Returns the converted file's path ({ path, reused, beside, fellBack }); the input if it is already such a file.
    // signal: cancels the ffmpeg run (the first caller's signal serves callers that share the job).
    convert(input, id, options, signal) {
        let args, plan;
        try { args = buildArgs(id, options); plan = this.plan(input, id, options); } catch (e) { return Promise.reject(e); } // unsupported settings: before any work
        const running = this.inflight.get(plan.out);
        if (running) return running.job;
        const job = this._convert(input, id, options, plan, args, signal).finally(() => this.inflight.delete(plan.out));
        this.inflight.set(plan.out, { job, identity: JSON.stringify([path.resolve(input).toLowerCase(), id, Opts.normalize(id, options)]) });
        return job;
    }

    async _convert(input, id, options, { out, beside, fellBack }, args, signal) {
        const result = reused => ({ path: out, reused, beside, fellBack });
        if (path.resolve(input).toLowerCase() === path.resolve(out).toLowerCase()) return { path: input, reused: true };
        if (fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(input).mtimeMs) return result(true);
        let bin;
        try {
            bin = await this.normalizer.ffmpeg();
        } catch {
            throw new Error(`Converting to ${PROFILES[id].label} needs ffmpeg. Install it with: winget install ffmpeg`);
        }
        fs.mkdirSync(path.dirname(out), { recursive: true });
        const part = `${out}.part${PROFILES[id].ext}`;
        try {
            await this.normalizer.run(bin, ['-hide_banner', '-y', '-i', input, ...args, part], signal);
            fs.renameSync(part, out);
        } finally {
            fs.rmSync(part, { force: true });
        }
        this.conversions.claim(out, { source: input, profile: id, options: options && Opts.normalize(id, options), beside });
        return result(false);
    }
}

module.exports = { Converter, PROFILES, chooseProfile, buildArgs };
