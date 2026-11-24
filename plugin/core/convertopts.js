// The settings "Convert to…" offers, shared by the dialog (window.StockConvertOpts) and the converter (require).
// Only these enums reach ffmpeg: no free text, no filter expressions.
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.StockConvertOpts = factory();
})(typeof self !== 'undefined' ? self : this, () => {
    const FORMATS = [['dnxhr', 'DNxHR HQ (.mov)', 'video'], ['prores', 'ProRes 422 (.mov)', 'video'], ['mp4', 'MP4 H.264', 'video'], ['wav', 'WAV', 'audio']];
    // field -> { label, default, choices: [value, label] }; DNxHR / ProRes keep their fixed encoding quality
    const FIELDS = {
        res: { label: 'Size', def: 'orig', choices: [['orig', 'Original'], ['1080', '1080p (no upscaling)'], ['720', '720p (no upscaling)']] },
        fps: { label: 'Frame rate', def: 0, choices: [[0, 'Original'], [24, '24'], [25, '25'], [30, '30'], [50, '50'], [60, '60']] },
        crf: { label: 'Quality', def: 18, choices: [[16, 'High (CRF 16)'], [18, 'Standard (CRF 18)'], [23, 'Small file (CRF 23)']] },
        rate: { label: 'Sample rate', def: 48000, choices: [[44100, '44.1 kHz'], [48000, '48 kHz'], [96000, '96 kHz']] },
        bits: { label: 'Bit depth', def: 24, choices: [[16, '16-bit'], [24, '24-bit']] },
    };
    const USES = { dnxhr: ['res', 'fps'], prores: ['res', 'fps'], mp4: ['res', 'fps', 'crf'], wav: ['rate', 'bits'] };

    const fieldsFor = id => (USES[id] || []).slice();
    const formatsFor = kind => FORMATS.filter(f => f[2] === kind);

    // The canonical settings for a profile: defaults for what is missing. Throws on anything unsupported,
    // so a bad value never reaches ffmpeg. No settings at all = the profile's defaults (old behaviour).
    function normalize(id, opts) {
        if (!USES[id]) throw new Error(`Unknown conversion profile "${id}".`);
        if (opts == null) opts = {};
        if (typeof opts !== 'object' || Array.isArray(opts)) throw new Error('Conversion settings must be an object.');
        for (const k of Object.keys(opts)) if (!USES[id].includes(k)) throw new Error(`Conversion setting "${k}" does not apply to ${id}.`);
        const out = {};
        for (const k of USES[id]) {
            const v = opts[k] === undefined ? FIELDS[k].def : opts[k];
            if (!FIELDS[k].choices.some(c => c[0] === v)) throw new Error(`Unsupported conversion setting ${k}: ${String(v)}.`);
            out[k] = v;
        }
        return out;
    }

    // Dialog helpers: a short label for a segment, and the line that says where the copy will land.
    const shortLabel = label => String(label).replace(/\s*\(.*\)$/, '');
    const EXT = { mp4: 'mp4', wav: 'wav' };
    function outputLine({ saveTo, title, format, folder }) {
        const name = `${title}.${EXT[format] || 'mov'}`;
        return `${saveTo === 'beside' ? folder || 'Next to the original' : 'Converted'} / ${name}`;
    }

    return { FORMATS, FIELDS, fieldsFor, formatsFor, normalize, shortLabel, outputLine };
});
