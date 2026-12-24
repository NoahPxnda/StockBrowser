// The player on the mock library (hidden, muted window): "Download as" survives the preview arriving,
// and a right-click on the picture changes no marks and no playhead (only a drag of 5 px or more does).
// Run: npx electron tools/check-player-gestures.cjs
const path = require('path');
const assert = require('assert/strict');
const { app, BrowserWindow } = require('electron');

app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1280, height: 800, useContentSize: true });
    const page = win.webContents;
    page.setAudioMuted(true);
    win.setMenu(null);
    const run = code => page.executeJavaScript(code);
    const sleep = ms => new Promise(done => setTimeout(done, ms));
    const until = async code => {
        const end = Date.now() + 8000;
        while (!(await run(code))) {
            if (Date.now() > end) assert.fail('timed out: ' + code);
            await sleep(50);
        }
    };
    page.debugger.attach();
    const mouse = (type, x, y) => page.debugger.sendCommand('Input.dispatchMouseEvent',
        { type, x, y, button: 'right', buttons: type === 'mouseReleased' ? 0 : 2, clickCount: 1 });
    // A right-button gesture from `from` (share of the picture's width) moving `dx` pixels.
    const gesture = async (from, dx) => {
        const r = await run(`(() => { const r = document.querySelector('#pStage').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width }; })()`);
        const x = Math.round(r.x + r.w * from), y = Math.round(r.y + 60);
        await mouse('mousePressed', x, y);
        if (dx) await mouse('mouseMoved', x + dx, y);
        await mouse('mouseReleased', x + dx, y);
        await sleep(300);
    };
    const STATE = `(() => ({
        marks: [...document.querySelectorAll('#pTransport .mk .acc')].map(e => e.textContent),
        time: document.querySelector('#pStage video').currentTime,
    }))()`;
    let failed = false;
    try {
        await win.loadFile(path.join(__dirname, '../plugin/index.html'), { query: { fixture: 'browse' } });
        await until(`!!document.querySelector('.card[data-key="coverr:video:fx0"]')`);

        await sleep(4000); // the fixture records its ~3 s video clip first
        // Right-click on the picture.
        await run(`document.querySelector('.card[data-key="coverr:video:fx0"] .media').click(); 0`);
        await until(`document.querySelector('#pStage video')?.readyState > 0`);
        await run(`const v = document.querySelector('#pStage video'); v.autoplay = false; v.pause(); v.currentTime = 1; 0`);
        await sleep(300);
        const plain = async what => {
            const before = await run(STATE);
            await gesture(0.6, what);
            assert.deepEqual(await run(STATE), before, `a ${what} px right-click changed the marks or the playhead`);
        };
        await plain(0); // no marks
        await run(`document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', code: 'KeyO', bubbles: true })); 0`);
        await run(`document.querySelector('#pStage video').currentTime = 0.5; 0`);
        await sleep(300);
        assert.notEqual((await run(STATE)).marks[1], '–', 'O set the Out point');
        await plain(0); // only Out set
        await plain(3);
        const before = await run(STATE);
        await gesture(0.2, 200);
        const after = await run(STATE);
        assert.notDeepEqual(after.marks, before.marks, 'a drag sets In and Out');
        assert.notEqual(after.marks[0], '–');
        assert.notEqual(after.time, before.time, 'a drag seeks to In');
        await plain(0); // both set
        await run(`document.querySelector('#pClose').click(); 0`);

        // "Download as" chosen while the YouTube preview loads.
        await run(`
            const search = window.stockAPI.search;
            window.stockAPI.search = async (...args) => {
                const r = await search(...args);
                for (const i of r.items || []) {
                    if (i.title === 'Rainy night drive POV') Object.defineProperties(i, { embed: { value: 'about:blank' }, preview: { value: '' }, ytdlp: { value: true } });
                }
                return r;
            };
            window.stockAPI.previewStream = () => new Promise(done => { window.streamDone = done; });
            document.querySelector('button[data-site="coverr"]').click(); 0`);
        const YT = `document.querySelector('.card[data-key="youtube:video:fx5"]')`;
        await until(`!!${YT}`);
        await sleep(1500); // the tab turns its page before the new cards take clicks
        const open = async () => {
            await run(`${YT}.querySelector('.media').click(); 0`);
            await until(`!document.querySelector('#player').hidden && /Loading the preview/.test(document.querySelector('#pStage').textContent)`);
        };
        await open();
        const MODE = `document.querySelector('#pYtMode').value`;
        assert.equal(await run(MODE), 'av');
        await run(`const s = document.querySelector('#pYtMode'); s.value = 'audio'; s.dispatchEvent(new Event('change')); window.streamDone(null); 0`);
        await sleep(300);
        await run(`window.streamDone(null); 0`); // the player asks twice before it gives up
        await until(`!!document.querySelector('#pStage iframe')`);
        assert.equal(await run(MODE), 'audio', 'the choice survives the preview failing');
        await run(`document.querySelector('#pClose').click(); document.querySelector('#q').blur(); 0`);
        await run(`${YT}.querySelector('.media').click(); 0`);
        assert.equal(await run(MODE), 'av', 'opening again starts from the default');
        console.log('Player gestures: all checks passed');
    } catch (e) { failed = true; console.error(e); }
    app.exit(failed ? 1 : 0);
});
