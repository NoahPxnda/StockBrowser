const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { Library } = require('../plugin/core/library');
const { usageText, sidecarPath } = require('../plugin/core/usage');
const Credits = require('../plugin/core/credits');
const { tempSettings, fakeFetch } = require('./helpers');

const FILE = 'https://cdn.example/rain.mp3';

function freesoundAsset(extra = {}) {
    return {
        key: 'freesound:audio:7', source: 'freesound', id: '7', kind: 'audio', category: 'sfx', title: 'Rain on roof',
        author: 'Lee', pageUrl: 'https://freesound.org/s/7/', license: 'CC BY 4.0', licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        credit: true, variants: [{ quality: 'hq-mp3', url: FILE, ext: 'mp3' }], ...extra,
    };
}

test('usage texts per site', () => {
    assert.equal(usageText({ source: 'pixabay', kind: 'video', author: 'Marta' }), 'Video by Marta from Pixabay');
    assert.equal(usageText({ source: 'pixabay', kind: 'image', author: 'Marta' }), 'Image by Marta from Pixabay');
    assert.equal(usageText({ source: 'pexels', kind: 'image', author: 'Ana' }), 'Photo by Ana from Pexels');
    assert.equal(usageText({ source: 'unsplash', kind: 'image', author: 'Jo' }), 'Photo by Jo on Unsplash');
    assert.equal(usageText(freesoundAsset()), 'Rain on roof by Lee -- https://freesound.org/s/7/ -- License: CC BY 4.0');
    assert.equal(usageText({ source: 'jamendo', title: 'Dawn', author: 'Kai', license: 'CC BY-SA 3.0', licenseUrl: 'https://cc/by-sa', pageUrl: 'https://jamendo/t/1', credit: true }),
        '"Dawn" by Kai, licensed under CC BY-SA 3.0 (https://cc/by-sa), via Jamendo – https://jamendo/t/1');
    assert.equal(usageText({ source: 'openverse', usage: '"X" by Y is licensed under CC BY 2.0.' }), '"X" by Y is licensed under CC BY 2.0.');
    // Nothing to say: CC0, unknown rights, CC0 on Freesound.
    assert.equal(usageText({ source: 'polyhaven', license: 'CC0', credit: false }), '');
    assert.equal(usageText({ source: 'link', license: 'Unknown', credit: true, rightsUnknown: true }), '');
    assert.equal(usageText(freesoundAsset({ license: 'CC0', credit: false })), '');
});

test('a download keeps its usage text in the library and in a .txt beside it', async () => {
    const lib = new Library(tempSettings(), fakeFetch({ [FILE]: Buffer.from('mp3') }));
    const r = await lib.ensure(freesoundAsset());
    const txt = fs.readFileSync(sidecarPath(r.path), 'utf8');
    assert.match(txt, /^Rain on roof by Lee -- https:\/\/freesound\.org\/s\/7\/ -- License: CC BY 4\.0\r\n/);
    assert.match(txt, /Credit needed: yes/);
    const [stored] = lib.assetsForPaths([r.path]);
    assert.equal(stored.usage, usageText(freesoundAsset()));
    // The Credits dialog copies the site's text.
    assert.equal(Credits.plainLine({ ...stored, site: 'Freesound', link: stored.pageUrl }), stored.usage);
});

test('an older download gets its text and .txt when used again', async () => {
    const lib = new Library(tempSettings(), fakeFetch({ [FILE]: Buffer.from('mp3') }));
    const r = await lib.ensure(freesoundAsset());
    fs.rmSync(sidecarPath(r.path));
    lib.mutate(idx => { delete idx.items['freesound:audio:7'].asset.usage; });
    const again = await lib.ensure(freesoundAsset());
    assert.equal(again.reused, true);
    assert.ok(fs.existsSync(sidecarPath(r.path)));
    assert.ok(lib.assetsForPaths([r.path])[0].usage);
});

test('the .txt moves with its file when the category is corrected', async () => {
    const lib = new Library(tempSettings(), fakeFetch({ [FILE]: Buffer.from('mp3') }));
    const r = await lib.ensure(freesoundAsset());
    const moved = lib.setCategory('freesound:audio:7', 'music');
    assert.equal(moved.moved, true);
    assert.ok(fs.existsSync(sidecarPath(moved.path)));
    assert.ok(!fs.existsSync(sidecarPath(r.path)));
});
