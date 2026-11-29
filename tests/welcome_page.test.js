const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const { Settings } = require('../plugin/core/settings');

const read = f => fs.readFileSync(path.join(__dirname, '../plugin', f), 'utf8');

test('Chunk 258: a fresh install shows the welcome page once, an upgraded one never', () => {
    const file = path.join(tempDir(), 'settings.json');
    assert.equal(new Settings(file).get('welcomeDone'), false);
    fs.writeFileSync(file, JSON.stringify({ uiScale: 'auto' }));
    assert.equal(new Settings(file).get('welcomeDone'), true);
    fs.writeFileSync(file, JSON.stringify({ welcomeDone: false }));
    const s = new Settings(file);
    assert.equal(s.get('welcomeDone'), false, 'closed before finishing: shown again');
    s.update({ welcomeDone: true });
    assert.equal(new Settings(file).get('welcomeDone'), true);
});

test('Chunk 258: the readiness line states facts about sites and tools', () => {
    const { readyLine } = require('../plugin/js/welcomepage');
    const line = (ytdlp, ffmpeg, offline = false) => readyLine({ sites: 9, tools: { ytdlp, ffmpeg }, offline });
    assert.equal(line('looking', 'looking').text, 'Checking your computer');
    assert.deepEqual(line('ok', 'missing'), { cls: 'warn', text: 'Ready · 9 sites · ffmpeg missing', start: 'Start searching' });
    assert.equal(line('failed', 'missing').text, 'Ready · 9 sites · yt-dlp and ffmpeg missing');
    assert.equal(line('ok', 'installing').text, 'Ready · 9 sites · installing');
    assert.equal(line('ok', 'ok').text, 'Ready · 9 sites');
    assert.deepEqual(line('ok', 'ok', true), { cls: 'warn', text: 'Offline', start: 'Open my Library' });
});

test('Chunk 258: the page reuses the Settings controls and carries no prototype parts', () => {
    const html = read('index.html'), page = read('js/welcomepage.js'), settings = read('js/settings.js');
    assert.match(html, /<dialog id="welcomePage"/);
    assert.doesNotMatch(html, /class="proto"|id="scenario"|wl-landing/);
    assert.doesNotMatch(page, /api\.testKey/);
    assert.match(page, /credentialRow\(/);
    assert.match(page, /keyGuide\(/);
    assert.match(settings.slice(settings.indexOf('function paintKeys')), /credentialRow\(src\)/);
});
