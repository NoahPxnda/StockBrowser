const test = require('node:test');
const assert = require('node:assert');
const { Library } = require('../plugin/core/library');
const { tempSettings, fakeFetch } = require('./helpers');

const URL_A = 'https://cdn.example/a.mp4';
const asset = quality => ({
    key: 'pexels:video:7', source: 'pexels', id: '7', kind: 'video', title: 'waves', tags: '', author: 'x', duration: 30,
    license: 'L', credit: false, variants: [{ quality, width: 1280, height: 720, url: URL_A, ext: 'mp4' }],
});

test('a marked In / Out part is listed in the library only once it was added', async () => {
    const lib = new Library(tempSettings(), fakeFetch({ [URL_A]: Buffer.from('bytes') }));
    await lib.ensure(asset('720p@10-20'));
    assert.equal(lib.list({}).length, 0);
    lib.markUsed('pexels:video:7');
    assert.equal(lib.list({}).length, 1);
});

test('the whole file stays listed next to an unadded part', async () => {
    const lib = new Library(tempSettings(), fakeFetch({ [URL_A]: Buffer.from('bytes') }));
    await lib.ensure(asset('720p'));
    await lib.ensure(asset('720p@10-20'));
    const [it] = lib.list({});
    assert.equal(it.localQuality, '720p');
});
