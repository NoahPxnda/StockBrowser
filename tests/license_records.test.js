const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Library } = require('../plugin/core/library');
const { tempSettings, fakeFetch, tempDir } = require('./helpers');

const FILE = 'https://cdn.example/rain.mp3';

const asset = (extra = {}) => ({
    key: 'freesound:audio:7', source: 'freesound', id: '7', kind: 'audio', category: 'sfx', title: 'Rain: on roof?',
    author: 'Lee', pageUrl: 'https://freesound.org/s/7/', license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
    credit: true, nc: false, variants: [{ quality: 'hq-mp3', url: FILE, ext: 'mp3' }], ...extra,
});

function setup(recordsDir = path.join(tempDir(), 'Stock Browser', 'Licenses')) {
    const settings = tempSettings();
    const lib = new Library(settings, fakeFetch({ [FILE]: Buffer.from('mp3') }));
    lib.recordsDir = () => recordsDir;
    const names = () => (fs.existsSync(recordsDir) ? fs.readdirSync(recordsDir).sort() : []);
    const read = name => fs.readFileSync(path.join(recordsDir, name), 'utf8');
    return { settings, lib, dir: recordsDir, names, read };
}

async function get(lib, a, opts) {
    const r = await lib.ensure(a, opts);
    await lib.flushRecords();
    return r;
}

test('a download leaves a dated record named after title and site, without folder paths', async () => {
    const { lib, names, read, settings } = setup();
    const r = await get(lib, asset());
    assert.deepEqual(names(), ['Rain on roof - Freesound.txt']);
    const text = read(names()[0]);
    for (const line of ['Title: Rain: on roof?', 'Author: Lee', 'Site: Freesound', 'Page: https://freesound.org/s/7/', 'License: CC BY 4.0',
        'License link: https://creativecommons.org/licenses/by/4.0/', 'Credit needed: yes',
        'Credit text: Rain: on roof? by Lee -- https://freesound.org/s/7/ -- License: CC BY 4.0', 'Commercial use: yes',
        `Media file: ${path.basename(r.path)}`]) assert.ok(text.includes(`${line}\r\n`), line);
    assert.match(text, /^Downloaded: \d{4}-\d\d-\d\d \d\d:\d\d/m);
    assert.ok(!text.includes(settings.get('libraryDir')));
    assert.ok(!/afterwards/.test(text));
});

test('each kind of site: no commercial use, unclear rights, CC0, own downloader', async () => {
    const { lib, names, read } = setup();
    await get(lib, asset({ key: 'jamendo:audio:1', source: 'jamendo', title: 'Dawn', license: 'CC BY-NC (no commercial use)', nc: true }));
    await get(lib, asset({ key: 'giphy:image:2', source: 'giphy', title: 'Cat', license: 'See GIPHY', rightsUnknown: true }));
    await get(lib, asset({ key: 'polyhaven:image:3', source: 'polyhaven', title: 'Rock', author: '', license: 'CC0', credit: false }));
    await get(lib, asset({ key: 'youtube:video:4', source: 'youtube', kind: 'video', title: 'Clip', license: 'Standard YouTube license (not free to reuse)', nc: true, variants: [{ quality: 'av-1080p', ext: 'mp4', downloader: true }] }),
        { externalDownload: async (v, stem) => { fs.writeFileSync(`${stem}.mp4`, 'v'); return `${stem}.mp4`; } });
    assert.deepEqual(names(), ['Cat - GIPHY.txt', 'Clip - YouTube.txt', 'Dawn - Jamendo.txt', 'Rock - Poly Haven.txt']);
    assert.match(read('Dawn - Jamendo.txt'), /^Commercial use: no\r$/m);
    assert.match(read('Cat - GIPHY.txt'), /^Commercial use: unclear\r$/m);
    assert.match(read('Cat - GIPHY.txt'), /rights are unclear/i);
    assert.match(read('Rock - Poly Haven.txt'), /^Credit needed: no\r$/m);
    assert.match(read('Rock - Poly Haven.txt'), /^Author: not given\r$/m);
    assert.match(read('Clip - YouTube.txt'), /^Commercial use: no\r$/m);
});

test('secrets in a pasted link are left out', async () => {
    const { lib, names, read } = setup();
    await get(lib, asset({ key: 'link:audio:9', source: 'link', title: 'Song', pageUrl: 'https://me:pw@files.example/a.mp3?v=2&token=SECRET&X-Amz-Credential=AKIA', licenseUrl: '', rightsUnknown: true }));
    const text = read(names()[0]);
    assert.ok(!/SECRET|AKIA|me:pw/.test(text), text);
    assert.match(text, /files\.example\/a\.mp3\?v=2/);
});

test('repeats and removals keep the record; other terms add a second one', async () => {
    const { lib, names, read } = setup();
    const r = await get(lib, asset());
    const first = read(names()[0]);
    await get(lib, asset());
    fs.rmSync(r.path);
    await get(lib, asset()); // downloaded again, same terms
    assert.equal(names().length, 1);
    lib.mutate(idx => { delete idx.items['freesound:audio:7']; });
    await lib.flushRecords();
    await get(lib, asset({ license: 'CC BY-NC 4.0', nc: true }));
    assert.equal(names().length, 2);
    assert.equal(read('Rain on roof - Freesound.txt'), first);
    const other = names().find(n => n !== 'Rain on roof - Freesound.txt');
    assert.match(other, /^Rain on roof - Freesound \(\d{4}-\d\d-\d\d\)\.txt$/);
    assert.match(read(other), /^Commercial use: no\r$/m);
});

test('a re-check of a file on disk records changed terms once', async () => {
    const { lib, names, read } = setup();
    await get(lib, asset());
    const changed = asset({ license: 'CC BY-NC 4.0', nc: true });
    assert.equal((await get(lib, changed)).reused, true);
    await get(lib, changed);
    assert.equal(names().length, 2);
    assert.match(read(names().find(n => n.includes('('))), /^Checked: /m);
});

test('a blocked folder does not fail the download; the record is written later, even after removal', async () => {
    const block = path.join(tempDir(), 'Documents');
    fs.writeFileSync(block, 'a file where the folder should be');
    const { lib, dir, names } = setup(path.join(block, 'Licenses'));
    const r = await get(lib, asset());
    assert.ok(fs.existsSync(r.path));
    lib.mutate(idx => { delete idx.items['freesound:audio:7']; });
    lib.recordsDir = () => { throw new Error('no Documents'); };
    await lib.flushRecords();
    fs.rmSync(block);
    lib.recordsDir = () => dir;
    await lib.flushRecords();
    assert.equal(names().length, 1);
});

test('earlier downloads get one record each, marked as made afterwards', async () => {
    const { lib, names, read } = setup();
    await lib.ensure(asset());
    lib.mutate(idx => { delete idx.records; idx.items['freesound:audio:7'].files['hq-mp3'].downloadedAt = '2025-03-04T10:00:00.000Z'; });
    await lib.flushRecords();
    assert.equal(names().length, 1);
    assert.match(read(names()[0]), /made afterwards/i);
    assert.match(read(names()[0]), /^Downloaded: 2025-03-0/m);
    fs.rmSync(path.join(lib.recordsDir(), names()[0]));
    await lib.flushRecords();
    assert.equal(names().length, 0); // only once
});

test('a converted download names the file that was kept', async () => {
    const { lib, names, read } = setup();
    const r = await lib.ensure(asset());
    await lib.ensureDerived('freesound:audio:7', r, 'compat', async (input, stem) => { const made = `${stem}.wav`; fs.writeFileSync(made, 'w'); return { path: made }; });
    const kept = lib.replaceWithDerived('freesound:audio:7', r, 'compat');
    await lib.flushRecords();
    assert.match(read(names()[0]), new RegExp(`^Media file: ${path.basename(kept).replace(/\./g, '\\.')}\\r$`, 'm'));
});
