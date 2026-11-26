// Timing check for chunk 133: one Folders search over N synthetic files (no disk access).
// Usage: node tools/bench-folders-search.js [files=50000] [runs=5]
const os = require('os');
const path = require('path');
const folders = require('../plugin/core/sources/folders');
const { Settings } = require('../plugin/core/settings');

const N = Number(process.argv[2]) || 50000;
const RUNS = Number(process.argv[3]) || 5;
const settings = new Settings(path.join(os.tmpdir(), 'stockbrowser-bench-settings.json'));
settings.update({ localFolders: ['/nowhere'], libraryDir: path.join(os.tmpdir(), 'stockbrowser-bench-lib') });
const files = Array.from({ length: N }, (_, i) => ({ path: `/nowhere/d${i % 50}/clip ${i}.mp4`, name: `clip ${i}.mp4`, rel: `d${i % 50}/clip ${i}.mp4`, kind: 'video', size: 1, mtime: i, top: '/nowhere' }));
const idx = new folders.FolderIndex();
idx.get = async () => files;
folders.__setIndex(idx);

(async () => {
    const times = [];
    for (let r = 0; r < RUNS; r++) {
        const t = process.hrtime.bigint();
        await folders.search({ query: 'clip 49', kind: 'video', page: 1, perPage: 50 }, { settings, tagsOf: () => ['sky'] });
        times.push(Number(process.hrtime.bigint() - t) / 1e6);
    }
    console.log(`${N} files, search ms per run: ${times.map(t => t.toFixed(0)).join(' ')} (first = cold)`);
})();
