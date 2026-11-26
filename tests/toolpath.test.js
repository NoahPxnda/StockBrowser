const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { toolPathOk } = require('../plugin/core/toolpath');

test('Chunk 128: tool path must be an existing ffmpeg/yt-dlp exe', () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'tp-'));
    const ff = path.join(d, 'ffmpeg.exe'), cmd = path.join(d, 'calc.exe');
    fs.writeFileSync(ff, ''); fs.writeFileSync(cmd, '');
    assert.ok(toolPathOk('ffmpegPath', ''));
    assert.ok(toolPathOk('ffmpegPath', ff));
    assert.ok(!toolPathOk('ffmpegPath', cmd));
    assert.ok(!toolPathOk('ytdlpPath', ff));
    assert.ok(!toolPathOk('ffmpegPath', 'ffmpeg.exe'));
    assert.ok(!toolPathOk('ffmpegPath', String.raw`\\host\share\ffmpeg.exe`));
});
