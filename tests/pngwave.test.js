const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const { peaksFromPng } = require('../plugin/core/pngwave');
const { LocalMedia } = require('../plugin/core/localmedia');
const { tempSettings } = require('./helpers');

function crc32(buf) {
    let c, crc = 0xffffffff;
    for (const b of buf) { c = (crc ^ b) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; }
    return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
}
// RGBA picture of a sound that starts loud and fades out: dark bars on white, around the middle.
// halfAt(x): half the bar's height in pixels (default: a fade-out).
function fadePng(w, h, halfAt = x => Math.round(((w - x) / w) * (h / 2 - 1))) {
    const rows = [];
    for (let y = 0; y < h; y++) {
        const row = Buffer.alloc(1 + w * 4, 255);
        row[0] = y % 2 ? 2 : 1; // mix filter types (Up / Sub) like real encoders
        rows.push(row);
    }
    const px = Array.from({ length: h }, () => Buffer.alloc(w * 4, 255));
    for (let x = 0; x < w; x++) {
        const half = halfAt(x);
        for (let y = Math.floor(h / 2) - half; y <= Math.floor(h / 2) + half; y++) px[y].fill(0, x * 4, x * 4 + 3);
    }
    for (let y = 0; y < h; y++) {
        for (let i = 0; i < w * 4; i++) {
            const left = i >= 4 ? px[y][i - 4] : 0, up = y ? px[y - 1][i] : 0;
            rows[y][1 + i] = (px[y][i] - (rows[y][0] === 1 ? left : up)) & 255;
        }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

test("a site's waveform picture becomes bars without touching the audio", async () => {
    const png = fadePng(195, 101);
    const p = peaksFromPng(png, 160);
    assert.equal(p.length, 160);
    assert.ok(p[0] > 200 && p[159] < 40, `loud start, quiet end (${p[0]} .. ${p[159]})`);
    assert.equal(peaksFromPng(Buffer.from('not a png'), 160), null);

    const lm = new LocalMedia(tempSettings(), async () => { throw new Error('no ffmpeg needed'); }, null);
    let fetches = 0;
    const w = await lm.imageWave('freesound:audio:9', async () => { fetches++; return png; });
    assert.deepEqual(w.peaks, p);
    assert.equal(w.gainDb, null, 'loudness is measured later, from the audio');
    await lm.imageWave('freesound:audio:9', async () => { fetches++; return png; });
    assert.equal(fetches, 1, 'cached');
});

test('a steady sound (rain) keeps its height: only the thin middle line is taken off', () => {
    // Bars between 70% and 90% high all the way: the quietest part is not the middle line.
    const peaks = peaksFromPng(fadePng(320, 80, x => Math.round((0.7 + 0.2 * ((x * 7) % 10) / 10) * 39)), 160);
    const mean = peaks.reduce((a, b) => a + b, 0) / peaks.length;
    assert.ok(mean > 150, `mean ${mean}`);
    assert.ok(Math.min(...peaks) > 120);
});
