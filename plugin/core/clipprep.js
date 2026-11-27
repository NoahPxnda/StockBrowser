// Which downloaded file a drag takes. A drag always carries a file that is already on disk: marks become
// In/Out on the Media Pool clip (ResolveBridge.markClip), never a trimmed copy.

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
// stands in for a drag that wants more than it holds (the whole file is marked instead).
function dragPrefers(quality, part, media = 'av') {
    return !!part && dragSection(quality, part) === 'same' && (!/^(audio|video)-/.test(quality) || quality.startsWith(`${media}-`));
}

module.exports = { dragSection, dragPrefers };
