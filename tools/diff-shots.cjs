// Marks where two same-size screenshots differ: the panel shot dimmed, differing areas red. Usage: npx electron tools/diff-shots.cjs <dir> <state>...
const path = require('path'), fs = require('fs');
const { app, nativeImage } = require('electron');
const [dir, ...states] = process.argv.slice(2);
const load = f => { const i = nativeImage.createFromPath(path.join(dir, f)); return { ...i.getSize(), px: i.toBitmap() }; };
for (const s of states) {
    const a = load(s + '-panel.png'), b = load(s + '-proto.png');
    if (a.width !== b.width || a.height !== b.height) { console.log(s, 'size differs', a.width, a.height, b.width, b.height); continue; }
    const { width: w, height: h } = a, out = Buffer.from(a.px), mark = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) {
        const d = Math.abs(a.px[i * 4] - b.px[i * 4]) + Math.abs(a.px[i * 4 + 1] - b.px[i * 4 + 1]) + Math.abs(a.px[i * 4 + 2] - b.px[i * 4 + 2]);
        if (d > 40) mark[i] = 1;
    }
    // grow each differing pixel by 3 so text differences read as blocks
    const grown = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mark[y * w + x]) for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < w && Y < h) grown[Y * w + X] = 1; }
    let n = 0;
    for (let i = 0; i < w * h; i++) {
        if (grown[i]) { n++; out[i * 4] = out[i * 4] * 0.3; out[i * 4 + 1] = out[i * 4 + 1] * 0.3; out[i * 4 + 2] = Math.min(255, out[i * 4 + 2] * 0.4 + 150); }
        else for (let c = 0; c < 3; c++) out[i * 4 + c] = out[i * 4 + c] * 0.45;
    }
    fs.writeFileSync(path.join(dir, s + '-diff.png'), nativeImage.createFromBitmap(out, { width: w, height: h }).toPNG());
    console.log(s, Math.round(100 * n / (w * h)) + '% differs');
}
app.quit();
