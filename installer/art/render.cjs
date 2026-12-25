// Draws art.html into the installer's PNG files, at 2x so they stay sharp on scaled displays.
//   npx electron installer/art/render.cjs
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');
const SCALE = 2;
const SIZES = { back: [596, 464], unlit: [596, 464], remove: [440, 196], removed: [440, 196], warn: [44, 44], stop: [44, 44], on: [16, 16], off: [16, 16] };

app.whenReady().then(async () => {
    for (const [name, [w, h]] of Object.entries(SIZES)) {
        const win = new BrowserWindow({ show: false, frame: false, enableLargerThanScreen: true, useContentSize: true, width: 596 * SCALE, height: 464 * SCALE, webPreferences: { offscreen: true } });
        await win.loadFile(path.join(__dirname, 'art.html'), { hash: name });
        win.webContents.setZoomFactor(SCALE);
        await new Promise(r => setTimeout(r, 600));
        const img = await win.webContents.capturePage({ x: 0, y: 0, width: w * SCALE, height: h * SCALE });
        const { width, height } = img.getSize();
        if (width !== w * SCALE || height !== h * SCALE) throw new Error(`${name}: ${width}x${height}`);
        fs.writeFileSync(path.join(__dirname, `${name}.png`), img.toPNG());
        win.destroy();
    }
    app.quit();
}).catch(e => { console.error(e); app.exit(1); });
app.on('window-all-closed', () => {});
