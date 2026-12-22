// Runs every tools/check-*.cjs (hidden, muted windows on mock data), four at a time, and exits with 1 when any fails.
// Run: npm run test:ui [-- <part of a name>]   e.g. npm run test:ui -- drag
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { app } = require('electron');

const AT_ONCE = 4, LIMIT = 5 * 60000; // the longest check takes about 2 minutes
const only = process.argv.slice(2).find(a => !a.startsWith('-')) || '';
const names = fs.readdirSync(__dirname).filter(f => /^check-.*\.cjs$/.test(f) && f.includes(only));
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'stockbrowser-ui-checks-'));

// Each check gets its own profile. Its output goes to a file: a pipe can lose the last lines when Electron exits.
function run(name) {
    return new Promise(done => {
        const began = Date.now(), log = path.join(temp, name + '.log'), out = fs.openSync(log, 'w');
        const child = spawn(process.execPath, ['--mute-audio', `--user-data-dir=${path.join(temp, name)}`, path.join(__dirname, name)], { stdio: ['ignore', out, out], timeout: LIMIT });
        let ended = false;
        const end = why => {
            if (ended) return;
            ended = true;
            fs.closeSync(out);
            console.log(`${why ? 'FAIL' : 'ok  '} ${name} (${Math.round((Date.now() - began) / 1000)}s)${why ? ` ${why}\n${fs.readFileSync(log, 'utf8').trim()}\n` : ''}`);
            done(!why);
        };
        child.on('error', e => end(e.message));
        child.on('exit', (code, signal) => end(code === 0 ? '' : signal ? 'stopped: took too long' : `exit code ${code}`));
    });
}

app.whenReady().then(async () => {
    const queue = [...names];
    let failed = 0;
    await Promise.all(Array.from({ length: AT_ONCE }, async () => {
        while (queue.length) if (!await run(queue.shift())) failed++;
    }));
    try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.error(`temp not removed: ${temp}: ${e.message}`); }
    console.log(names.length ? `UI checks: ${names.length - failed} of ${names.length} passed` : `No UI check matches "${only}"`);
    app.exit(failed || !names.length ? 1 : 0);
});
