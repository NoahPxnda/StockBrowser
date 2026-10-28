// Writes plugin/img/drag.png, the drag icon used when a clip has no thumbnail.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const W = 64, H = 40;
const px = Buffer.alloc((W * 4 + 1) * H);
for (let y = 0; y < H; y++) {
    px[y * (W * 4 + 1)] = 0;
    for (let x = 0; x < W; x++) {
        const o = y * (W * 4 + 1) + 1 + x * 4;
        const edge = x < 2 || y < 2 || x >= W - 2 || y >= H - 2;
        const tri = x >= 27 && x <= 39 && Math.abs(y - H / 2) <= (39 - x) * 0.62;
        const [r, g, b, a] = edge ? [224, 112, 60, 255] : tri ? [230, 230, 232, 255] : [33, 33, 36, 235];
        px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = a;
    }
}
const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});
const crc = buf => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const png = Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(px)), chunk('IEND', Buffer.alloc(0)),
]);
const out = path.join(__dirname, '..', 'plugin', 'img', 'drag.png');
fs.writeFileSync(out, png);
console.log('wrote', out, png.length, 'bytes');
