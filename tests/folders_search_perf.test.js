const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const folders = require('../plugin/core/sources/folders');
const { FolderIndex, fileKey } = folders;
const { tempSettings } = require('./helpers');

// Chunk 133: a search hashes each file path once, not 3-5 times; saves are debounced.
test('searching 1000 files hashes each path at most once', async () => {
    const settings = tempSettings({ localFolders: ['/nowhere'] });
    const files = Array.from({ length: 1000 }, (_, i) => ({ path: `/nowhere/clip${i}.mp4`, name: `clip${i}.mp4`, rel: `clip${i}.mp4`, kind: 'video', size: 1, mtime: i, top: '/nowhere' }));
    const idx = new FolderIndex();
    idx.get = async () => files;
    folders.__setIndex(idx);
    const real = crypto.createHash; let n = 0;
    crypto.createHash = (...a) => { n++; return real(...a); };
    try {
        await folders.search({ query: 'clip 5', kind: 'video', page: 1, perPage: 50 }, { settings, tagsOf: () => [] });
        await folders.search({ query: 'clip 5', kind: 'video', page: 1, perPage: 50 }, { settings, tagsOf: () => [] });
    } finally { crypto.createHash = real; }
    assert.ok(n <= 1000, `hashed ${n} times`);
    assert.equal(fileKey(files[0]), fileKey(files[0]));
});

test('two dirty saves within 2 s write the cache once', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const idx = new FolderIndex();
    idx.setCacheFile(require('path').join(tempSettings().get('libraryDir'), 'idx.json'));
    idx.sig = 's'; let writes = 0;
    idx.writeNow = () => { writes++; };
    idx.save(); idx.save();
    assert.equal(writes, 0);
    t.mock.timers.tick(2000);
    assert.equal(writes, 1);
    idx.save(); idx.flush();
    assert.equal(writes, 2);
});
