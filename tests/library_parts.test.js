const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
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

test('a downloaded part never answers for the whole clip, nor for another part', async () => {
    const lib = new Library(tempSettings({ reuseAnyQuality: true }), fakeFetch({ [URL_A]: Buffer.from('bytes') }));
    await lib.ensure(asset('720p@10-20'));
    const want = (quality, reuseGroup) => lib.findExisting(asset(quality), { quality, reuseGroup });
    assert.equal(want('720p', ''), null);
    assert.equal(want('720p@10-2', '720p@10-2'), null);
    assert.ok(want('720p@10-20', '720p@10-20'));
    await lib.ensure(asset('720p'));
    assert.equal(lib.status(['pexels:video:7'])['pexels:video:7'].quality, '720p', 'the whole file is the one shown and dragged');
});

test('two cuts of one clip: asking at once downloads each, and a drag finds the marked one', async () => {
    const lib = new Library(tempSettings(), fakeFetch(() => { throw new Error('no network'); }));
    const asset = q => ({ key: 'pexels:video:9', source: 'pexels', id: '9', kind: 'video', title: 'v', variants: [{ quality: q, downloader: 'ytdlp', ext: 'mp4', reuseGroup: q.includes('@') ? q : '' }] }); // as ytdlpVariant in main.js
    const externalDownload = async (v, stem) => { const f = `${stem}_${v.quality.replace(/[^\w-]/g, '-')}.mp4`; fs.writeFileSync(f, v.quality); return f; };
    const [whole, cut] = await Promise.all(['720p', '720p@10-20'].map(q => lib.ensure(asset(q), { externalDownload })));
    assert.equal(whole.quality, '720p');
    assert.equal(cut.quality, '720p@10-20');
    await lib.ensure(asset('720p@30-40'), { externalDownload });
    const picked = q => lib.status(['pexels:video:9'], { prefer: x => x === q })['pexels:video:9'].quality;
    assert.equal(picked('720p@30-40'), '720p@30-40');
    assert.equal(picked('720p@50-60'), '720p');
});

test('the Library never plays a downloaded part as the clip', async () => {
    const lib = new Library(tempSettings(), fakeFetch({ [URL_A]: Buffer.from('bytes') }));
    await lib.ensure(asset('720p@10-20'));
    lib.markUsed('pexels:video:7', { id: 'p', name: 'P' });
    assert.equal(lib.list({})[0].localFile, null);
    await lib.ensure(asset('720p'));
    const [item] = lib.list({});
    assert.equal(item.localQuality, '720p');
    assert.ok(item.localFile);
});
