const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Library } = require('../plugin/core/library');
const { tempSettings, tempDir, fakeFetch } = require('./helpers');

test('a GIF goes into Resolve as the downloaded file, even when an older converted copy exists', async () => {
    const root = tempDir();
    const lib = new Library(tempSettings({ libraryDir: root }), fakeFetch({ 'https://example.test/a.gif': Buffer.from('gif') }));
    const asset = { key: 'giphy:video:1', source: 'giphy', id: '1', title: 'Cat', kind: 'video', gif: true,
        variants: [{ quality: 'alpha', url: 'https://example.test/a.gif', ext: 'gif' }] };
    const result = await lib.ensure(asset);
    await lib.ensureDerived(asset.key, result, 'compat', async (input, stem) => { fs.writeFileSync(`${stem}.mov`, 'mov'); return { path: `${stem}.mov` }; });
    assert.equal(lib.status([asset.key])[asset.key].usePath, result.path);
    assert.equal(path.extname(result.path), '.gif');
});

test('downloads are not converted when they are GIFs', () => {
    const main = fs.readFileSync(require.resolve('../plugin/main.js'), 'utf8');
    const compat = new RegExp(/const COMPAT_EXT = \/(.+?)\/i;/.exec(main)[1], 'i');
    assert.ok(!compat.test('cat.gif'));
    assert.ok(compat.test('clip.webm'));
});
