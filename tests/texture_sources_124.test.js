// Chunk 124: 3DTexel (key for downloads, AI assets kept out) and GPUOpen MatLib (keyless). Fixtures follow the real API answers.
const test = require('node:test');
const assert = require('node:assert');
const { Searcher, resolveAsset, sourceInfo } = require('../plugin/core/search');
const { testKey } = require('../plugin/core/keytest');
const texel = require('../plugin/core/sources/texel3d');
const { tempSettings, fakeFetch } = require('./helpers');

const on = (patch = {}) => tempSettings({ disabledSources: [], knownSources: ['texel3d', 'matlib'], ...patch });
const S = 'https://3dtexel.com/wp-json/3dtexel/v1/public/search';
const item = (id, o = {}) => ({ id, title: `Brick ${id} – PBR Material`, type: 'pbr', source: 'handmade', url: `https://3dtexel.com/product/b${id}/`, thumbnail: `https://3dtexel.com/t${id}.webp`, license: 'CC0 1.0 (public domain)', price: { free: true }, resolutions: ['1k', '2k', '4k'], ...o });

test('3DTexel: one call per type with source=handmade; AI and paid items never shown; variants wait for a signed link', async () => {
    const f = fakeFetch({
        [`${S}?q=brick&type=pbr&source=handmade&page=1&per_page=10`]: { total: 2, items: [item(1), item(2, { source: 'ai', type: 'ai-pbr' })] },
        [`${S}?q=brick&type=hdri&source=handmade&page=1&per_page=10`]: { total: 1, items: [item(3, { type: 'hdri', title: 'Sky – HDRI', resolutions: ['4k', '8k'] })] },
        [`${S}?q=brick&type=decal&source=handmade&page=1&per_page=10`]: { total: 1, items: [item(4, { price: { free: false } })] },
    });
    const r = await new Searcher(on({ texel3dKey: 'k' }), f).search({ site: 'texel3d', kind: 'texture', query: 'brick', page: 1, perPage: 30 });
    assert.deepEqual(r.items.map(a => a.id), ['1', '3']);
    const a = r.items[0];
    assert.equal(a.key, 'texel3d:image:1');
    assert.equal(a.texture, true);
    assert.equal(a.license, 'CC0');
    assert.equal(a.title, 'Brick 1');
    assert.deepEqual(a.variants.map(v => [v.quality, v.signed]), [['1k', true], ['2k', true], ['4k', true]]);
    assert.equal(r.totals.texel3d, 4);
});

test('3DTexel without a key asks for one', async () => {
    const r = await new Searcher(on(), fakeFetch({})).search({ site: 'texel3d', kind: 'texture', query: 'x', page: 1 });
    assert.equal(r.items.length, 0);
    assert.ok((r.errors && r.errors.length) || (r.missingKeys && r.missingKeys.length) || r.needsKey, JSON.stringify(r));
});

test('3DTexel download: Bearer key, resolution asked, colour map picked from the signed files', async () => {
    const url = 'https://3dtexel.com/wp-json/3dtexel-api/v1/assets/1/download';
    const f = fakeFetch({ [url]: { files: { maps: { normal: 'https://s/n.jpg', albedo: 'https://s/a.jpg?sig=1', roughness: 'https://s/r.jpg' } } } });
    const lic = await texel.license({ id: '1' }, { key: 'k', fetchFn: f }, { quality: '2k' });
    assert.equal(lic.url, 'https://s/a.jpg?sig=1');
    assert.equal(lic.ext, 'jpg');
    const c = f.calls[0];
    assert.equal(c.opts.method, 'POST');
    assert.equal(c.opts.headers.Authorization, 'Bearer k');
    assert.equal(JSON.parse(c.opts.body).resolution, '2k');
    const zipped = fakeFetch({ [url]: { files: { zip: 'https://s/all.zip' } } });
    const z = await texel.license({ id: '1' }, { key: 'k', fetchFn: zipped }, { quality: '1k' });
    assert.equal(z.ext, 'jpg');
    assert.match('brick_Albedo.png', new RegExp(z.extract, 'i'));
    assert.doesNotMatch('brick_Normal.png', new RegExp(z.extract, 'i'));
    const none = fakeFetch({ [url]: { files: { maps: { normal: 'https://s/n.jpg' } } } });
    await assert.rejects(texel.license({ id: '1' }, { key: 'k', fetchFn: none }, { quality: '1k' }), /colour map/);
});

const M = 'https://api.matlib.gpuopen.com/api';
const MAT = { id: 'm1', title: 'Indigo Palm Wallpaper', license: 'MIT Public Domain', author: 'AMD', renders_order: ['r1', 'r2'], packages: ['p1', 'p2', 'p3'], description: null };

test('MatLib: keyless search, render thumbnail, 8-bit packages become colour-map variants on lookup', async () => {
    const f = fakeFetch({
        [`${M}/materials/?limit=30&offset=0&search=palm`]: { count: 1, next: null, results: [MAT] },
        [`${M}/packages/p1/`]: { id: 'p1', label: '1k 8b', size: '6.2 MB', file_url: `${M}/packages/p1/download/` },
        [`${M}/packages/p2/`]: { id: 'p2', label: '1k 16b', size: '14.53 MB', file_url: `${M}/packages/p2/download/` },
        [`${M}/packages/p3/`]: { id: 'p3', label: '2k 8b', size: '24.95 MB', file_url: `${M}/packages/p3/download/` },
    });
    const r = await new Searcher(on(), f).search({ site: 'matlib', kind: 'texture', query: 'palm', page: 1 });
    const a = r.items[0];
    assert.equal(a.key, 'matlib:image:m1');
    assert.equal(a.thumb, `${M}/renders/r1/download_thumbnail/`);
    assert.equal(a.license, 'MIT Public Domain');
    assert.equal(a.lazy, true);
    const full = await resolveAsset(a, f);
    assert.deepEqual(full.variants.map(v => [v.quality, v.url, Math.round(v.bytes / 1e6)]), [['1k', `${M}/packages/p1/download/`, 6], ['2k', `${M}/packages/p3/download/`, 25]]);
    assert.match('textures/Indigo_Palm_Wallpaper_basecolor.png', new RegExp(full.variants[0].extract, 'i'));
    assert.equal(full.variants[0].ext, 'png');
});

test('new sites are listed; 3DTexel needs a key, MatLib does not; key test sends the Bearer header', async () => {
    const info = Object.fromEntries(sourceInfo().map(x => [x.name, x]));
    assert.equal(info.texel3d.keySetting, 'texel3dKey');
    assert.equal(info.matlib.needsKey, false);
    assert.deepEqual(info.texel3d.kinds, ['texture']);
    const f = fakeFetch({ 'https://3dtexel.com/wp-json/3dtexel-api/v1/me': {} });
    assert.equal((await testKey('texel3d', 'k', f)).ok, true);
    assert.equal(f.calls[0].opts.headers.Authorization, 'Bearer k');
});
