// A tool path from the renderer is only accepted when it is empty ("auto") or a real local ffmpeg / yt-dlp exe.
const fs = require('fs');
const path = require('path');

const NAME = { ffmpegPath: /^ffmpeg/, ytdlpPath: /^yt[-_]dlp/ };

function toolPathOk(name, value) {
    if (value === '') return true;
    if (typeof value !== 'string' || !NAME[name]) return false;
    return path.isAbsolute(value) && !value.startsWith('\\') && /\.exe$/i.test(value)
        && NAME[name].test(path.basename(value).toLowerCase()) && fs.existsSync(value);
}

module.exports = { toolPathOk };
