// Trimmed / track-limited copies for drag and drop. An OS drag needs a finished file at drag start, so the
// marked range (or video-only / audio-only) is prepared with ffmpeg ahead of time into <library>/Converted.
// Files are named <original>_clip_<start>-<end>.<ext>, <original>_audio.wav or <original>_video.<ext> (a taken name
// gets _2, _3...). clips.json (in the library's data folder) maps each job's key to its file, so it is found again.
// Older drag_<key> files are still used where they exist and never renamed.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { safeName } = require('./playlist');
const { readJson, replaceFileSync } = require('./jsonfile');

// part: { start, end } seconds or null; media: 'av' | 'video' | 'audio'. null = nothing to prepare (drag the file as is).
function plan(input, part, media) {
    const range = part && part.end > part.start ? part : null;
    if (media === 'audio') return { ext: '.wav', args: [...(range ? ['-ss', String(range.start), '-i', input, '-t', String(range.end - range.start)] : ['-i', input]), '-vn', '-c:a', 'pcm_s16le'] };
    if (!range) return media === 'video' ? { ext: path.extname(input) || '.mov', args: ['-i', input, '-an', '-c:v', 'copy'] } : null;
    return { ext: '.mov', args: ['-ss', String(range.start), '-i', input, '-t', String(range.end - range.start), ...(media === 'video' ? ['-an'] : ['-c:a', 'pcm_s16le']), '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-crf', '16', '-preset', 'veryfast', '-pix_fmt', 'yuv420p'] };
}

function prepArgs(input, output, part, media) {
    const p = plan(input, part, media);
    return p && ['-hide_banner', '-y', ...p.args, output];
}

function prepKey(file, mtime, part, media) {
    return crypto.createHash('sha1').update(JSON.stringify([file, mtime, part && [part.start, part.end], media])).digest('hex').slice(0, 12);
}

const seconds = n => String(Math.round(n * 100) / 100);

class ClipPrep {
    // dir: () => output folder; ffmpeg: () => Promise<bin>; run: (bin, args) => Promise;
    // clipsFile: () => the clips.json path (default: in the output folder)
    constructor(dir, ffmpeg, run, clipsFile = () => path.join(this.dir(), 'clips.json')) {
        this.dir = dir; this.ffmpeg = ffmpeg; this.run = run; this.clipsFile = clipsFile; this.jobs = new Map();
    }

    // key -> file, for every clip named so far.
    // Parsed once per file change (a drag asks several times); entries whose file is gone are dropped on load.
    clips() {
        const file = this.clipsFile();
        let stamp = '';
        try { const st = fs.statSync(file); stamp = `${st.mtimeMs}:${st.size}`; } catch { /* no file yet */ }
        if (this.parsed && this.parsed.file === file && this.parsed.stamp === stamp) return this.parsed.data;
        const d = readJson(file, null);
        const data = d && d.files ? d : { version: 1, files: {} };
        for (const [k, out] of Object.entries(data.files)) if (!this.jobs.has(k) && !fs.existsSync(out)) delete data.files[k];
        this.parsed = { file, stamp, data };
        return data;
    }

    // The readable name of this job's file: remembered in clips.json the first time, so the same job always gets it.
    name(file, part, media, ext, key) {
        const d = this.clips();
        if (d.files[key]) return d.files[key];
        const legacy = path.join(this.dir(), `drag_${key}${ext}`);
        if (fs.existsSync(legacy)) return legacy;
        const range = part && part.end > part.start ? `_clip_${seconds(part.start)}-${seconds(part.end)}` : '';
        const base = safeName(path.basename(file, path.extname(file)), 100) + range + (media === 'av' ? '' : `_${media}`);
        const taken = new Set(Object.values(d.files).map(f => f.toLowerCase()));
        let out = path.join(this.dir(), base + ext);
        for (let n = 2; fs.existsSync(out) || taken.has(out.toLowerCase()); n++) out = path.join(this.dir(), `${base}_${n}${ext}`);
        d.files[key] = out;
        const clips = this.clipsFile();
        fs.mkdirSync(path.dirname(clips), { recursive: true });
        const tmp = `${clips}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(d));
        replaceFileSync(tmp, clips);
        this.parsed = null;
        return out;
    }

    target(file, part, media) {
        const p = plan(file, part, media);
        if (!p) return null;
        const key = prepKey(file, fs.statSync(file).mtimeMs, part, media);
        return { out: this.name(file, part, media, p.ext, key), key };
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

// A download that is only a part of the clip ("av-1080p@10-20"). 'same': the marks are that part (or
// there are none), so the file is dragged as it is. 'other': the marks point elsewhere in the full
// clip, which this file doesn't hold. null: a whole file.
function dragSection(quality, part) {
    const m = /@([\d.]+)-([\d.]+)$/.exec(quality || '');
    if (!m) return null;
    const hundredths = n => String(Math.round(n * 100) / 100);
    return !part || (hundredths(part.start) === m[1] && hundredths(part.end) === m[2]) ? 'same' : 'other';
}

// Whether a download is the part to drag for these marks and tracks: an audio-only or silent part never
// stands in for a drag that wants more than it holds (the whole file is cut instead).
function dragPrefers(quality, part, media = 'av') {
    return !!part && dragSection(quality, part) === 'same' && (!/^(audio|video)-/.test(quality) || quality.startsWith(`${media}-`));
}

module.exports = { prepArgs, prepKey, ClipPrep, dragFile, dragSection, dragPrefers };
