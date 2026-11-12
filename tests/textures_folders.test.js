const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const polyhaven = require('../plugin/core/sources/polyhaven');
const ambientcg = require('../plugin/core/sources/ambientcg');
const folders = require('../plugin/core/sources/folders');
const { entries, extractMatching } = require('../plugin/core/unzip');
const { Library } = require('../plugin/core/library');
const { Searcher } = require('../plugin/core/search');
const { tempSettings, tempDir, fakeFetch } = require('./helpers');

// Builds a ZIP in memory: [{ name, data: Buffer, deflate: bool }]
function makeZip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const f of files) {
        const body = f.deflate ? zlib.deflateRawSync(f.data) : f.data;
        const name = Buffer.from(f.name);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(f.deflate ? 8 : 0, 8);
        local.writeUInt32LE(body.length, 18);
        local.writeUInt32LE(f.data.length, 22);
        local.writeUInt16LE(name.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(f.deflate ? 8 : 0, 10);
        central.writeUInt32LE(body.length, 20);
        central.writeUInt32LE(f.data.length, 24);
        central.writeUInt16LE(name.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, name, body);
        centrals.push(central, name);
        offset += 30 + name.length + body.length;
    }
    const cd = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(cd.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...locals, cd, end]);
}

const COLOR = Buffer.from('fake jpeg colour data '.repeat(50));
const ZIP = makeZip([
    { name: 'Wood096_2K-JPG_NormalGL.jpg', data: Buffer.from('normal'), deflate: true },
    { name: 'Wood096_2K-JPG_Color.jpg', data: COLOR, deflate: true },
    { name: 'Wood096.usdc', data: Buffer.from('x') },
]);

test('unzip finds and inflates the colour map', () => {
    const dir = tempDir();
    const zip = path.join(dir, 'a.zip');
    fs.writeFileSync(zip, ZIP);
    assert.equal(entries(ZIP).length, 3);
    extractMatching(zip, '_Color\\.(jpg|png)$', path.join(dir, 'c.jpg'));
    assert.deepEqual(fs.readFileSync(path.join(dir, 'c.jpg')), COLOR);
    assert.throws(() => extractMatching(zip, '_Nope\\.jpg$', path.join(dir, 'x.jpg')), /colour map/);
});

test('unzip refuses oversized archives, entry counts and expanded sizes', () => {
    const dir = tempDir();
    const zip = path.join(dir, 'oversized.zip');
    const handle = fs.openSync(zip, 'w');
    try { fs.ftruncateSync(handle, 256 * 1024 * 1024 + 1); }
    finally { fs.closeSync(handle); }
    assert.throws(() => extractMatching(zip, 'x', path.join(dir, 'x')), /compressed size limit/);
    fs.writeFileSync(zip, makeZip(Array.from({ length: 2001 }, (_, i) => ({ name: `${i}.jpg`, data: Buffer.from('x') }))));
    assert.throws(() => extractMatching(zip, 'x', path.join(dir, 'x')), /entry limit/);
    const inflated = makeZip([{ name: 'x.jpg', data: Buffer.from('x'), deflate: true }]);
    const central = inflated.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
    inflated.writeUInt32LE(512 * 1024 * 1024 + 1, central + 24);
    fs.writeFileSync(zip, inflated);
    assert.throws(() => extractMatching(zip, 'x', path.join(dir, 'x')), /expanded size limit/);
});

test('unzip accepts an empty deflated entry', () => {
    const dir = tempDir();
    const zip = path.join(dir, 'empty.zip');
    fs.writeFileSync(zip, makeZip([{ name: 'x.jpg', data: Buffer.alloc(0), deflate: true }]));
    extractMatching(zip, 'x.jpg', path.join(dir, 'x.jpg'));
    assert.equal(fs.statSync(path.join(dir, 'x.jpg')).size, 0);
});

const ACG = {
    assetId: 'Wood096', displayName: 'Wood 096', tags: ['wood', 'grain'], displayCategory: 'Wood', shortLink: 'https://ambientcg.com/a/Wood096',
    previewImage: { '256-PNG': 'https://x/256/Wood096.png', '1024-PNG': 'https://x/1024/Wood096.png' },
    downloadFolders: { default: { downloadFiletypeCategories: { zip: { downloads: [
        { attribute: '1K-JPG', downloadLink: 'https://ambientcg.com/get?file=Wood096_1K-JPG.zip', size: 5 },
        { attribute: '2K-JPG', downloadLink: 'https://ambientcg.com/get?file=Wood096_2K-JPG.zip', size: 20 },
        { attribute: '2K-PNG', downloadLink: 'https://ambientcg.com/get?file=Wood096_2K-PNG.zip', size: 50 },
    ] } } } },
};

test('ambientCG: JPG sizes only, downloads keep just the colour map', async () => {
    const a = ambientcg.asset(ACG);
    assert.equal(a.key, 'ambientcg:image:Wood096');
    assert.equal(a.texture, true);
    assert.deepEqual(a.variants.map(v => v.quality), ['1k', '2k']);
    const settings = tempSettings({ textureQuality: '2k' });
    const lib = new Library(settings, fakeFetch({ 'https://ambientcg.com/get?file=Wood096_2K-JPG.zip': ZIP, 'https://x/256/Wood096.png': Buffer.from('png') }));
    const r = await lib.ensure(a);
    assert.equal(r.quality, '2k');
    assert.match(r.path, /Textures[\\/]ambientcg[\\/].*_2k\.jpg$/);
    assert.deepEqual(fs.readFileSync(r.path), COLOR);
    assert.ok(!fs.readdirSync(path.dirname(r.path)).some(n => n.endsWith('.zip')), 'ZIP removed');
    assert.equal((await lib.ensure(a)).reused, true);
    assert.equal(lib.list({ kind: 'texture' }).length, 1);
    assert.equal(lib.list({ kind: 'image' }).length, 0, 'Image tab: plain images only');
});

test('Poly Haven: searches the whole list, files looked up later, size choice', async () => {
    polyhaven._reset();
    const list = {
        aerial_asphalt_01: { name: 'Aerial Asphalt 01', tags: ['road', 'cracked'], categories: ['asphalt'], download_count: 5, max_resolution: [8192, 8192], authors: { Rob: 'All' } },
        brick_wall_02: { name: 'Brick Wall 02', tags: ['red'], categories: ['brick', 'wall'], download_count: 50, max_resolution: [4096, 4096], authors: {} },
    };
    const files = { Diffuse: { '1k': { jpg: { url: 'https://dl/1k.jpg', size: 1 } }, '4k': { jpg: { url: 'https://dl/4k.jpg', size: 4 } } } };
    const seen = [];
    const f = async (url, opts) => { seen.push(opts.headers || {}); return { ok: true, status: 200, json: async () => (url.includes('/files/') ? files : list) }; };
    const r = await polyhaven.search({ query: 'wall', page: 1, perPage: 30 }, { fetchFn: f });
    assert.deepEqual(r.items.map(i => i.id), ['brick_wall_02']);
    const all = await polyhaven.search({ query: '', page: 1, perPage: 30 }, { fetchFn: f });
    assert.deepEqual(all.items.map(i => i.id), ['brick_wall_02', 'aerial_asphalt_01'], 'most downloaded first');
    assert.match(seen[0]['User-Agent'], /StockBrowser/, 'Poly Haven asks apps to name themselves');
    const full = await polyhaven.resolve(r.items[0], f);
    assert.deepEqual(full.variants.map(v => v.quality), ['1k', '4k']);
    assert.equal(full.previewLarge, 'https://dl/1k.jpg');
    const lib = new Library(tempSettings({ textureQuality: '2k' }), fakeFetch({}));
    assert.equal(lib.chooseVariant(full).quality, '1k', '2k wanted, not offered -> nearest smaller');
    const lib8 = new Library(tempSettings({ textureQuality: '8k' }), fakeFetch({}));
    assert.equal(lib8.chooseVariant(full).quality, '4k');
});

test('your folders: search by file and folder name, kinds, library skipped', async () => {
    const root = tempDir();
    const tex = path.join(root, 'Texturelabs', 'Grunge');
    fs.mkdirSync(tex, { recursive: true });
    fs.writeFileSync(path.join(tex, 'Texturelabs_Grunge_221M.jpg'), 'x');
    fs.writeFileSync(path.join(tex, 'dust_overlay.mp4'), 'x');
    fs.writeFileSync(path.join(root, 'Texturelabs', 'boom-hit.wav'), 'x');
    fs.writeFileSync(path.join(root, 'Texturelabs', 'notes.txt'), 'x');
    const lib = path.join(root, 'Texturelabs', 'StockLibrary');
    fs.mkdirSync(lib);
    fs.writeFileSync(path.join(lib, 'grunge_in_library.jpg'), 'x');

    const settings = tempSettings({ localFolders: [path.join(root, 'Texturelabs')], libraryDir: lib });
    const ctx = { settings };
    const tx = await folders.search({ query: 'grunge', kind: 'texture', page: 1, perPage: 30 }, ctx);
    assert.deepEqual(tx.items.map(i => i.title), ['Texturelabs Grunge 221M'], 'matched by folder name too; library left out');
    assert.equal(tx.items[0].kind, 'image');
    assert.equal(tx.items[0].localFile, path.join(tex, 'Texturelabs_Grunge_221M.jpg'));
    const vids = await folders.search({ query: 'grunge', kind: 'video', page: 1, perPage: 30 }, ctx);
    assert.deepEqual(vids.items.map(i => i.title), ['dust overlay']);
    const snd = await folders.search({ query: 'boom', kind: 'audio', page: 1, perPage: 30 }, ctx);
    assert.equal(snd.items.length, 1);
    const none = await folders.search({ query: '', kind: 'video', page: 1, perPage: 30 }, { settings: tempSettings() });
    assert.equal(none.noFolders, true);

    // Same file -> same key every time (so badges and Resolve reuse work).
    const again = await folders.search({ query: 'grunge', kind: 'image', page: 1, perPage: 30 }, ctx);
    assert.equal(again.items[0].key, tx.items[0].key);
});

test('Texture tab searches the texture sites and your folders only', async () => {
    const hosts = new Set();
    const f = async url => { hosts.add(new URL(url).hostname); return { ok: true, status: 200, json: async () => ({}) }; };
    polyhaven._reset();
    await new Searcher(tempSettings({ pexelsKey: 'P' }), f).search({ site: 'all', kind: 'texture', query: 'wood', page: 1 });
    assert.deepEqual([...hosts].sort(), ['ambientcg.com', 'api.matlib.gpuopen.com', 'api.polyhaven.com']); // 3DTexel has no key here, so it is not called
});
