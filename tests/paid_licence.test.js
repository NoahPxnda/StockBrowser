const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const { Library } = require('../plugin/core/library');
const shutterstock = require('../plugin/core/sources/shutterstock');
const { tempSettings, fakeFetch } = require('./helpers');

const LIC_URL = 'https://download.example/paid.jpg';
const THUMB = 'https://cdn.example/paid_thumb.jpg';

function paidAsset() {
    return {
        key: 'shutterstock:image:7', source: 'shutterstock', id: '7', kind: 'image', title: 'paid photo',
        tags: '', author: 'Ana', thumb: THUMB, license: 'Shutterstock', credit: false, paid: true,
        variants: [{ quality: 'huge', width: 4000, height: 3000, ext: 'jpg', paid: true }],
    };
}

// fakeFetch serves 200/404 only: wrap it to answer the licensed URL with a chosen status.
function setup(status) {
    const inner = fakeFetch({ [LIC_URL]: Buffer.from('jpg-bytes'), [THUMB]: Buffer.from('t') });
    const mode = { status };
    const fetchFn = async (url, opts) => (url === LIC_URL && mode.status
        ? { ok: false, status: mode.status, headers: { get: () => null } } : inner(url, opts));
    let licensed = 0;
    const licenseDownload = async () => { licensed++; return { url: LIC_URL, ext: 'jpg' }; };
    return { lib: new Library(tempSettings(), fetchFn), mode, licenseDownload, count: () => licensed };
}

test('a failed download is retried without licensing again', async () => {
    const { lib, mode, licenseDownload, count } = setup(500);
    await assert.rejects(lib.ensure(paidAsset(), { licenseDownload }));
    assert.ok(lib.licence('shutterstock:image:7'));
    mode.status = 0;
    const r = await lib.ensure(paidAsset(), { licenseDownload });
    assert.equal(fs.readFileSync(r.path, 'utf8'), 'jpg-bytes');
    assert.equal(count(), 1);
});

test('an expired stored link says it is already paid and never licenses again', async () => {
    const { lib, licenseDownload, count } = setup(410);
    await assert.rejects(lib.ensure(paidAsset(), { licenseDownload }), /already paid/);
    await assert.rejects(lib.ensure(paidAsset(), { licenseDownload }), /already paid/);
    assert.equal(count(), 1);
});

test('a licence timeout does not claim nothing was charged', async () => {
    const fetchFn = async () => { throw Object.assign(new Error('timed out'), { name: 'TimeoutError' }); };
    await assert.rejects(
        shutterstock.license({ id: '7' }, { key: 'k', fetchFn, settings: { get: () => '' } }),
        e => /may have been bought/.test(e.message) && !/Nothing was charged/.test(e.message));
});

test('a licence that could not be stored is not bought again on the next try', async () => {
    const { lib, licenseDownload, count } = setup(0);
    const mutate = lib.mutate.bind(lib);
    let failed = false;
    lib.mutate = fn => { if (!failed) { failed = true; throw new Error('Library is busy. Try again.'); } return mutate(fn); };
    await assert.rejects(lib.ensure(paidAsset(), { licenseDownload }), /busy/);
    const r = await lib.ensure(paidAsset(), { licenseDownload });
    assert.equal(fs.readFileSync(r.path, 'utf8'), 'jpg-bytes');
    assert.equal(count(), 1);
});
