// Chunk 260: which yt-dlp runs get the Deno runtime and the user's site cookies, and what sign-in errors say.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { tempDir, tempSettings } = require('./helpers');

process.env.LOCALAPPDATA = tempDir('ytck-'); // the app's own folder (Deno, cookies.txt) lives under it
const { YtDlp, explain, cookiesFile } = require('../plugin/core/ytdlp');

const COOKIE = /--cookies/;

function make(cookies) {
    return new YtDlp(tempSettings({ ytdlpCookies: cookies }));
}

test('cookie flags only on signed-in runs, and only for the chosen source', () => {
    assert.deepEqual(make('').baseArgs({ auth: true }), []);
    assert.deepEqual(make('firefox').baseArgs({ auth: true }), ['--cookies-from-browser', 'firefox']);
    assert.deepEqual(make('firefox').baseArgs({ auth: false }), []);
    fs.rmSync(cookiesFile(), { force: true });
    assert.deepEqual(make('file').baseArgs({ auth: true }), [], 'no file yet: nothing added');
    fs.mkdirSync(path.dirname(cookiesFile()), { recursive: true });
    fs.writeFileSync(cookiesFile(), '# Netscape HTTP Cookie File\n');
    assert.deepEqual(make('file').baseArgs({ auth: true }), ['--cookies', cookiesFile()]);
    assert.deepEqual(make('file').baseArgs({ auth: false }), []);
});

test('the app\'s own Deno is named; one on PATH needs no flag', () => {
    const y = make('');
    y.runtime = 'C:/app/deno.exe';
    assert.deepEqual(y.baseArgs(), ['--js-runtimes', 'deno:C:/app/deno.exe']);
    y.runtime = 'path';
    assert.deepEqual(y.baseArgs(), []);
});

test('hover lookups never carry cookies; link info does', async () => {
    const y = make('firefox');
    y.find = async () => 'yt-dlp';
    const seen = {};
    y.run = async (bin, args, { what }) => { seen[what] = args; return [what === 'info' ? '{}' : '', '']; };
    await assert.rejects(y.streamUrl('aaaaaaaaaaa', 'audio', { urgent: true }));
    await y.info('https://vimeo.com/1');
    assert.ok(!seen.lookup.some(a => COOKIE.test(a)), seen.lookup.join(' '));
    assert.deepEqual(seen.info.slice(0, 2), ['--cookies-from-browser', 'firefox']);
});

test('sign-in errors point at Site cookies, or say the cookies did not work', () => {
    const wall = 'ERROR: [vimeo] 1: This video is only available for logged-in users. Use --cookies';
    const bot = 'ERROR: [youtube] abc: Sign in to confirm you’re not a bot.';
    for (const text of [wall, 'Sign in to confirm your age']) {
        assert.match(explain(text, { cookies: false }).message, /Turn on Site cookies in Settings > Downloads/);
        assert.match(explain(text, { cookies: true }).message, /cookies didn't work.*import fresh ones/);
        assert.doesNotMatch(explain(text).message, /cookies didn't work/);
    }
    assert.match(explain(bot).message, /bot/);
    assert.match(explain(bot, { cookies: false }).message, /Site cookies/);
    assert.doesNotMatch(explain(bot, { cookies: true }).message, /out of date|update yt-dlp/);
    assert.match(explain('ERROR: could not find firefox cookies database in "x"', { cookies: true }).message, /Couldn't read the site cookies/);
});

test('only a Netscape cookies.txt is imported', () => {
    const { saveCookies } = require('../plugin/core/ytdlp');
    fs.rmSync(cookiesFile(), { force: true });
    const from = path.join(tempDir('ytck-'), 'c.txt');
    fs.writeFileSync(from, '{"cookies":[]}');
    assert.throws(() => saveCookies(from), /Netscape/);
    assert.equal(fs.existsSync(cookiesFile()), false);
    fs.writeFileSync(from, '\uFEFF# HTTP Cookie File\n');
    saveCookies(from);
    assert.equal(fs.readFileSync(cookiesFile(), 'utf8'), '# HTTP Cookie File\n');
});
