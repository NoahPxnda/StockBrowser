const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { LocalMedia, killAll } = require('../plugin/core/localmedia');
const { within } = require('../plugin/core/diskview');
const { tempSettings, tempDir } = require('./helpers');

// A fake ffmpeg: `run(child, out)` decides how it ends; by default it hangs until killed.
function fixture() {
    const file = path.join(tempDir(), 'track.mp3');
    fs.writeFileSync(file, 'fixture media bytes');
    const media = new LocalMedia(tempSettings(), async () => 'ffmpeg', null);
    const children = [];
    const spawnFn = (bin, args) => {
        const child = new EventEmitter();
        child.stdout = new PassThrough(); child.stderr = new PassThrough();
        child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
        child.out = args[args.length - 1];
        children.push(child);
        return child;
    };
    return { file, media, children, spawnFn };
}
const tick = () => new Promise(resolve => setImmediate(resolve));
const leftovers = media => fs.readdirSync(media.cacheDir());

test('a hung cover read is killed at its deadline and leaves no picture and no "no cover" marker', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture();
    const pending = f.media.embeddedCover(f.file, { spawnFn: f.spawnFn });
    for (let i = 0; i < 5 && !f.children.length; i++) await tick();
    fs.writeFileSync(f.children[0].out, 'half a jpeg');
    t.mock.timers.tick(20000);
    assert.equal(await pending, null);
    assert.ok(f.children[0].killed);
    assert.deepEqual(leftovers(f.media), []);
});

test('a cover read stopped on quit (killAll) leaves no marker; a normal "no picture" exit does', async () => {
    const f = fixture();
    const pending = f.media.embeddedCover(f.file, { spawnFn: f.spawnFn });
    for (let i = 0; i < 5 && !f.children.length; i++) await tick();
    killAll();
    assert.equal(await pending, null);
    assert.deepEqual(leftovers(f.media), []);

    const again = f.media.embeddedCover(f.file, { spawnFn: f.spawnFn });
    for (let i = 0; i < 5 && f.children.length < 2; i++) await tick();
    f.children[1].emit('close', 1); // e.g. no video stream in the file
    assert.equal(await again, null);
    assert.equal(leftovers(f.media).filter(n => n.endsWith('.none')).length, 1);
});

test('a finished cover is renamed into place from its temporary file', async () => {
    const f = fixture();
    const pending = f.media.embeddedCover(f.file, { spawnFn: f.spawnFn });
    for (let i = 0; i < 5 && !f.children.length; i++) await tick();
    assert.match(f.children[0].out, /\.part\.jpg$/);
    fs.writeFileSync(f.children[0].out, 'jpeg bytes');
    f.children[0].emit('close', 0);
    const out = await pending;
    assert.ok(out.endsWith('.cover.jpg') && fs.readFileSync(out, 'utf8') === 'jpeg bytes');
    assert.deepEqual(leftovers(f.media), [path.basename(out)]);
});

test('a hung thumbnail is killed, frees its slot, and caches nothing', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const f = fixture();
    const pending = f.media.thumb(f.file, 'video', { spawnFn: f.spawnFn });
    for (let i = 0; i < 5 && !f.children.length; i++) await tick();
    t.mock.timers.tick(20000);
    assert.equal(await pending, null);
    assert.equal(f.media.pools.thumb.running, 0);
    assert.deepEqual(leftovers(f.media), []);
});

test('folder containment works under a drive root', () => {
    assert.ok(within('d:\\music\\x', 'd:\\'));
    assert.ok(within('d:\\music\\x', 'd:\\music'));
    assert.ok(!within('d:\\musicx', 'd:\\music'));
    assert.ok(!within('e:\\music', 'd:\\'));
});
