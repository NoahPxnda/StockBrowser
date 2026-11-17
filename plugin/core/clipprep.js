// Trimmed / track-limited copies for drag and drop. An OS drag needs a finished file at drag start, so the
// marked range (or video-only / audio-only) is prepared with ffmpeg ahead of time into <library>/Converted.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// part: { start, end } seconds or null; media: 'av' | 'video' | 'audio'. null = nothing to prepare (drag the file as is).
function plan(input, part, media) {
    const range = part && part.end > part.start ? part : null;
    if (media === 'audio') return { ext: '.wav', args: [...(range ? ['-ss', String(range.start), '-i', input, '-t', String(range.end - range.start)] : ['-i', input]), '-vn', '-c:a', 'pcm_s16le'] };
    if (!range) return media === 'video' ? { ext: path.extname(input) || '.mov', args: ['-i', input, '-an', '-c:v', 'copy'] } : null;
    return { ext: '.mov', args: ['-ss', String(range.start), '-i', input, '-t', String(range.end - range.start), ...(media === 'video' ? ['-an'] : ['-c:a', 'pcm_s16le']), '-c:v', 'libx264', '-crf', '16', '-preset', 'veryfast', '-pix_fmt', 'yuv420p'] };
}

function prepArgs(input, output, part, media) {
    const p = plan(input, part, media);
    return p && ['-hide_banner', '-y', ...p.args, output];
}

function prepKey(file, mtime, part, media) {
    return crypto.createHash('sha1').update(JSON.stringify([file, mtime, part && [part.start, part.end], media])).digest('hex').slice(0, 12);
}

class ClipPrep {
    // dir: () => output folder; ffmpeg: () => Promise<bin>; run: (bin, args) => Promise
    constructor(dir, ffmpeg, run) {
        this.dir = dir; this.ffmpeg = ffmpeg; this.run = run; this.jobs = new Map();
    }

    target(file, part, media) {
        const p = plan(file, part, media);
        if (!p) return null;
        const key = prepKey(file, fs.statSync(file).mtimeMs, part, media);
        return { out: path.join(this.dir(), `drag_${key}${p.ext}`), key };
    }

    // The finished file, or null (not made yet).
    ready(file, part, media) {
        const t = this.target(file, part, media);
        return t && fs.existsSync(t.out) && !this.jobs.has(t.key) ? t.out : null;
    }

    // Starts the job when needed (once per file/range/media); resolves to the output, or null when nothing to prepare.
    prepare(file, part, media) {
        const t = this.target(file, part, media);
        if (!t) return Promise.resolve(null);
        if (this.ready(file, part, media)) return Promise.resolve(t.out);
        if (this.jobs.has(t.key)) return this.jobs.get(t.key);
        fs.mkdirSync(this.dir(), { recursive: true });
        const tmp = t.out.replace(/(\.[^.]+)$/, '.part$1');
        const job = this.ffmpeg().then(bin => this.run(bin, prepArgs(file, tmp, part, media))).then(() => { fs.renameSync(tmp, t.out); return t.out; })
            .catch(e => { fs.rmSync(tmp, { force: true }); throw e; })
            .finally(() => this.jobs.delete(t.key));
        this.jobs.set(t.key, job);
        return job;
    }
}

// What the drag handler should do: { file } to drag, or { pending: true } while the prepared copy is still being made.
function dragFile(prep, usePath, opts) {
    const part = opts && opts.part, media = (opts && opts.media) || 'av';
    if (!part && media === 'av') return { file: usePath };
    const file = prep.ready(usePath, part, media);
    if (file) return { file };
    prep.prepare(usePath, part, media).catch(() => {});
    return { pending: true };
}

module.exports = { prepArgs, prepKey, ClipPrep, dragFile };
