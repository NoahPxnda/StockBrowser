const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { tempDir } = require('./helpers');
const { Settings } = require('../plugin/core/settings');
const { ReleaseNotes } = require('../plugin/core/releasenotes');
const { blocks, summary } = require('../plugin/js/updatelog');

const FEED = 'https://github.com/me/app/releases/latest/download/latest.json';
const RAW = 'https://raw.githubusercontent.com/me/app/v1.5.0/docs/media/v1.5.0/a.png';
const release = (tag_name, body = `notes ${tag_name}`, more = {}) => ({ tag_name, body, published_at: '2027-01-02T10:00:00Z', draft: false, prerelease: false, ...more });

function setup({ current = '1.4.0', last, welcomeDone = true, feed = FEED, online = [], files = ['1.2.0', '1.3.0', '1.4.0'] } = {}) {
    const dir = tempDir();
    for (const v of files) fs.writeFileSync(path.join(dir, `v${v}.md`), `<!-- 2026-12-01 -->\nbundled ${v}\n`);
    const settings = new Settings(path.join(tempDir(), 'settings.json'));
    settings.update({ welcomeDone, ...(last ? { lastVersion: last } : {}) });
    const asked = [];
    const fetchFn = async url => { asked.push(url); if (online instanceof Error) throw online; return { ok: true, status: 200, json: async () => online }; };
    return { dir, settings, asked, notes: new ReleaseNotes(settings, { current, feed, dir, mediaDirs: [path.join(dir, 'media')], fetchFn }) };
}
const versions = list => list.map(r => r.version);

test('the update log lists newer versions from GitHub first and marks them as not installed', async () => {
    const { notes, asked } = setup({ online: [release('v1.4.0'), release('v1.10.0'), release('v1.5.0'), release('v1.6.0', 'x', { draft: true }), release('v1.7.0', 'x', { prerelease: true }), release('nightly')] });
    const log = await notes.list();
    assert.deepEqual(versions(log.releases), ['1.10.0', '1.5.0', '1.4.0', '1.3.0', '1.2.0']);
    assert.deepEqual(log.releases.map(r => r.installed), [false, false, true, true, true]);
    assert.equal(log.releases[2].body, 'bundled 1.4.0', 'installed versions use the notes that came with the app');
    assert.equal(log.releases[2].date, '2026-12-01');
    assert.equal(log.offline, false);
    assert.match(asked[0], /^https:\/\/api\.github\.com\/repos\/me\/app\/releases/);
    await notes.list();
    assert.equal(asked.length, 1, 'opening the window again does not ask GitHub again');
});

test('without internet or without a feed the log shows the installed versions', async () => {
    const down = await setup({ online: new Error('offline') }).notes.list();
    assert.deepEqual([down.offline, versions(down.releases)], [true, ['1.4.0', '1.3.0', '1.2.0']]);
    const { notes, asked } = setup({ feed: '' });
    assert.deepEqual([(await notes.list()).offline, asked.length], [false, 0]);
});

test('pictures come from the app folder, else only from this project on GitHub', async () => {
    const other = 'https://example.com/b.png';
    const { notes, dir } = setup({ online: [release('v1.5.0', `![a](${RAW})\n\n![b](${other})`)] });
    assert.deepEqual((await notes.list()).releases[0].images, { [RAW]: RAW });
    fs.mkdirSync(path.join(dir, 'media/v1.5.0'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'media/v1.5.0/a.png'), 'x');
    assert.match((await notes.list()).releases[0].images[RAW], /^file:.*media\/v1\.5\.0\/a\.png$/);
});

test('What is new shows once after an update, with every version in between', () => {
    const { notes, settings } = setup({ last: '1.2.0' });
    assert.deepEqual(versions(notes.news()), ['1.4.0', '1.3.0']);
    assert.equal(settings.get('lastVersion'), '1.4.0');
    assert.deepEqual(notes.news(), []);
});

test('What is new: an older install without a remembered version sees the current notes, a fresh one nothing', () => {
    assert.deepEqual(versions(setup().notes.news()), ['1.4.0']);
    const fresh = setup({ welcomeDone: false });
    assert.deepEqual(fresh.notes.news(), []);
    assert.equal(fresh.settings.get('lastVersion'), '1.4.0');
    assert.deepEqual(setup({ last: '1.5.0' }).notes.news(), [], 'going back to an older version shows nothing');
});

test('release text becomes blocks, without the intro and the install part', () => {
    const body = "Intro\n\n## What's new since 1.3.0\n\n### Clip **colors**\n\nPick one.\n\n![Alt [x]](https://e.com/a.png)\n\n### Also new\n\n- One **bold** `code`\n- Two\n\n## Fixed\n\nText\n- a\n- b\n\n## Install on Windows\n\nDownload it.";
    const list = blocks(body);
    assert.deepEqual(list.map(b => b.type), ['h4', 'p', 'img', 'h4', 'ul', 'h3', 'p', 'ul']);
    assert.deepEqual(list[2], { type: 'img', src: 'https://e.com/a.png', alt: 'Alt [x]' });
    assert.deepEqual(list[4].items[0], [{ text: 'One ' }, { b: 'bold' }, { text: ' ' }, { code: 'code' }]);
    assert.equal(summary(body), 'Clip colors');
    assert.equal(summary('## New\n\n- The app is **new**.\n- b'), 'The app is new.');
});

test('the installed version ships its own release notes', () => {
    const { version } = require('../plugin/package.json');
    assert.ok(fs.existsSync(path.join(__dirname, `../plugin/updates/v${version}.md`)), `write plugin/updates/v${version}.md`);
});
