// Waveform bars from a site's waveform picture (Freesound draws one for every sound), so the
// panel doesn't have to download and decode the audio just to draw a card. Reads plain 8-bit,
// non-interlaced PNGs with zlib only; anything else returns null and the audio is used instead.
const zlib = require('zlib');

const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 }; // grey, RGB, grey+alpha, RGBA

function decodePng(buf) {
    if (!buf || buf.length < 33 || buf.readUInt32BE(0) !== 0x89504e47) return null;
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    const depth = buf[24], type = buf[25], interlace = buf[28];
    const ch = CHANNELS[type];
    if (depth !== 8 || !ch || interlace || !w || !h) return null;
    const parts = [];
    for (let i = 8; i + 8 <= buf.length;) {
        const n = buf.readUInt32BE(i);
        const t = buf.toString('latin1', i + 4, i + 8);
        if (t === 'IDAT') parts.push(buf.subarray(i + 8, i + 8 + n));
        if (t === 'IEND') break;
        i += 12 + n;
    }
    const raw = zlib.inflateSync(Buffer.concat(parts));
    const stride = w * ch;
    if (raw.length < (stride + 1) * h) return null;
    const px = Buffer.alloc(stride * h);
    for (let y = 0; y < h; y++) {
        const f = raw[y * (stride + 1)];
        const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
        const o = y * stride;
        for (let x = 0; x < stride; x++) {
            const a = x >= ch ? px[o + x - ch] : 0;
            const b = y ? px[o - stride + x] : 0;
            const c = x >= ch && y ? px[o - stride + x - ch] : 0;
            let v = src[x];
            if (f === 1) v += a;
            else if (f === 2) v += b;
            else if (f === 3) v += (a + b) >> 1;
            else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
            px[o + x] = v & 255;
        }
    }
    return { w, h, ch, px };
}

// Height of the drawing in each column (pixels that differ from the background, measured from
// the middle line), resampled to `bars` bars scaled 0..255.
function peaksFromPng(buf, bars) {
    const img = decodePng(buf);
    if (!img) return null;
    const { w, h, ch, px } = img;
    const at = (x, y) => { const i = (y * w + x) * ch; return ch >= 3 ? [px[i], px[i + 1], px[i + 2], ch === 4 ? px[i + 3] : 255] : [px[i], px[i], px[i], ch === 2 ? px[i + 1] : 255]; };
    // Background: the most common colour along the top edge (a loud start can reach the corner).
    const seen = new Map();
    for (let x = 0; x < w; x++) { const k = at(x, 0).join(); seen.set(k, (seen.get(k) || 0) + 1); }
    const bg = [...seen.entries()].sort((p, q) => q[1] - p[1])[0][0].split(',').map(Number);
    const differs = p => Math.abs(p[3] - bg[3]) > 60 || (p[3] > 60 && Math.abs(p[0] + p[1] + p[2] - bg[0] - bg[1] - bg[2]) > 120);
    const mid = (h - 1) / 2;
    const cols = new Array(w).fill(0);
    for (let x = 0; x < w; x++) {
        let ext = 0;
        for (let y = 0; y < h; y++) if (differs(at(x, y))) ext = Math.max(ext, Math.abs(y - mid));
        cols[x] = ext / (mid || 1);
    }
    const out = [];
    let max = 0;
    for (let b = 0; b < bars; b++) {
        const from = Math.floor((b * w) / bars), to = Math.max(from + 1, Math.floor(((b + 1) * w) / bars));
        let v = 0;
        for (let x = from; x < to && x < w; x++) v = Math.max(v, cols[x]);
        out.push(v);
        max = Math.max(max, v);
    }
    // The middle line is drawn even in silence: count from it (a couple of pixels at most, so a sound
    // that never goes quiet, like rain, isn't flattened by taking its quietest part as the line).
    const min = Math.min(...out, 2 / (mid || 1));
    if (max - min <= 0) return null; // blank picture: let the audio decide
    return out.map(v => Math.round(((v - min) / (max - min)) * 255));
}

module.exports = { decodePng, peaksFromPng };
