const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('node:vm');
const { Library } = require('../plugin/core/library');
const { tempSettings, tempDir, fakeFetch } = require('./helpers');

const main = fs.readFileSync(require.resolve('../plugin/main.js'), 'utf8').replace(/\r\n/g, '\n');
const start = main.indexOf('async function ensureFile(');
const source = `${/^const COMPAT_EXT = .*$/m.exec(main)[0]}\n${main.slice(start, main.indexOf('\n}\n', start) + 2)}\nglobalThis.run = ensureFile;`;

for (const normalizeSounds of ['off', 'peak']) {
    test(`a converted download leaves one file (normalizing ${normalizeSounds})`, async () => {
        const root = tempDir();
        const settings = tempSettings({ libraryDir: root, normalizeSounds });
        const library = new Library(settings, fakeFetch({ 'https://example.test/a.ogg': Buffer.from('ogg') }));
        const asset = { key: 'wikimedia:audio:1', source: 'wikimedia', id: '1', title: 'Bell', kind: 'audio',
            variants: [{ quality: 'original', url: 'https://example.test/a.ogg', ext: 'ogg' }] };
        const context = { library, settings, SOURCES: {}, fullAsset: async () => asset, withCategory: a => a,
            progressSender: () => () => {}, throwIfCancelled() {}, modeKey: mode => mode, mainWindow: null,
            normalizer: {
                convertForResolve: async (_input, stem) => { fs.writeFileSync(`${stem}.wav`, 'wav'); return { path: `${stem}.wav` }; },
                normalize: async (_input, output) => { fs.writeFileSync(output, 'norm'); },
            } };
        vm.createContext(context);
        vm.runInContext(source, context);
        const first = await context.run(asset.key);
        assert.deepEqual(fs.readdirSync(path.dirname(first.path)).filter(f => /\.(ogg|wav)$/.test(f)), [path.basename(first.path)]);
        const again = await context.run(asset.key);
        assert.equal(again.reused, true);
        assert.equal(again.path, first.path);
        assert.equal(library.status([asset.key], { normalize: normalizeSounds })[asset.key].usePath, first.path);
    });
}
